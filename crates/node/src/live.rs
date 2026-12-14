//! Browser side of the Chiado gateway. Replay successful atomic gateway posts from the real
//! receipt logs and compare the result to the registry before building any new witness.
//! Unexpected direct posts (or missing pages of logs) stop this client. The native follower
//! handles both paths and can diagnose a disagreement.
use super::*;
use crate::{
    gateway::Plan,
    l1::{as_bytes, as_u64, to_l1, to_l2},
};
use anyhow::ensure;
use mini_stf::State;
use std::cell::RefCell;

struct Session {
    d: Deployment,
    state: State,
    signer: Option<Signer>,
}

thread_local! {
    static CURRENT: RefCell<Option<Session>> = const { RefCell::new(None) };
}

pub fn request(req: Value) -> Result<Value> {
    CURRENT.with_borrow_mut(|current| {
        if req["action"] == "live" {
            *current = None;
            let d = Deployment::parse(&req["deployment"].to_string())?;
            ensure!(d.chain_id == 10200 && root_of(&d.genesis()) == d.initial_root, "invalid Chiado deployment");
            let signer = if req["seed"].is_null() {
                None
            } else {
                let seed: [u8; 32] =
                    as_bytes(&req["seed"])?.try_into().map_err(|_| anyhow::anyhow!("invalid local account"))?;
                Some(Signer::from_seed(&seed))
            };
            let mut session = Session { state: d.genesis(), d, signer };
            let data = session.sync(&req["snapshot"])?;
            *current = Some(session);
            return Ok(data);
        }
        let session = current.as_ref().context("refresh the wallet first")?;
        if req["action"] == "discoverFunction" {
            return crate::function::discover(&session.d, &session.state, &req);
        }
        if req["action"] == "codeHash" {
            return Ok(json!(mini_codec::keccak256(as_bytes(&req["code"])?)));
        }
        if req["action"] == "checkKey" {
            let signer = session.signer.as_ref().context("Connect a wallet to check the L2 key.")?;
            ensure!(signer.check_key(), "The local ML-DSA key failed verification.");
            return Ok(json!({"address":to_l1(signer.address()).to_checksum(None)}));
        }
        if req["action"] == "walletAccount" {
            let owner = gateway::checked_address(&req["owner"])?;
            let d = &session.d;
            ensure!(
                !d.json.as_object().context("missing deployment")?.values().any(|v| as_addr(v).ok() == Some(owner)),
                "Enter a wallet, not a deployment address."
            );
            return Ok(json!({"owner":owner.to_checksum(None),"to":d.recipient_account(owner)?.to_checksum(None)}));
        }
        let plan = Plan::from_snapshot(&session.d, &req["snapshot"], &req["intent"], &session.state)?;
        match req["action"].as_str() {
            Some("reviewTransfer") => {
                let signer = session.signer.as_ref().context("connect wallet")?;
                plan.review_transfer(signer)
            }
            Some("reviewProgram") => {
                let data = mini_core::encode_inputs(&plan.inputs(&session.d, None)?);
                let out = mini_core::execute_batch(&session.state, &session.d.domain(), &data)?;
                plan.program.as_ref().context("expected program")?.report(&out)
            }
            Some("reviewNative") => session.review_native(&plan),
            Some("build") => {
                if let Some(hash) = req.get("reviewHash") {
                    ensure!(
                        session.review_native(&plan)?["digest"] == *hash,
                        "The signed operations changed. Review the transaction again."
                    );
                }
                session.build(&plan)
            }
            Some("finish") => session.finish(&plan, &req),
            _ => bail!("unknown action"),
        }
    })
}

impl Session {
    fn sync(&mut self, snapshot: &Value) -> Result<Value> {
        let d = &self.d;
        let mut batches: Vec<Value> = vec![];
        let mut previous = None;
        for log in snapshot["logs"].as_array().context("gateway events missing")? {
            let block = as_u64(&log["blockNumber"])?;
            let hash = as_b256(&log["blockHash"])?;
            let position = as_u64(&log["logIndex"])?;
            let post = as_b256(&log["transactionHash"])?;
            let gateway = as_addr(&log["address"])?;
            ensure!(
                block >= d.registration_block
                    && block <= snapshot["l1Block"].as_u64().context("invalid head")?
                    && d.is_gateway(gateway)
                    && log["removed"] != true,
                "invalid gateway log"
            );
            let mut last_index = None;
            let mut previous_gateway = None;
            if let Some((height, index, block_hash, tx)) = previous {
                ensure!(
                    block > height || (block == height && hash == block_hash && position > index),
                    "invalid gateway log order or block hash"
                );
                if block == height {
                    last_index = Some(index);
                    if post == tx {
                        previous_gateway = Some(index);
                        batches.last_mut().expect("previous batch")["moreInTransaction"] = json!(true);
                    }
                }
            }
            previous = Some((block, position, hash, post));
            let topics = log["topics"]
                .as_array()
                .context("gateway topics missing")?
                .iter()
                .map(as_b256)
                .collect::<Result<Vec<_>>>()?;
            let event_data = as_bytes(&log["data"])?;
            let event = mini_codec::decode_browser_batch(&topics, &event_data)
                .map_err(|e| anyhow::anyhow!("gateway event: {e}"))?;
            let b = mini_codec::decode_post_and_verify_batch(&event.post)
                .map_err(|e| anyhow::anyhow!("gateway post: {e}"))?;
            let out = mini_core::execute_batch(&self.state, &d.domain(), &b.callData)?;
            let expected = mini_codec::spec_batch(
                d.rollup_id,
                out.entries,
                d.proof_system,
                b.callData.clone(),
                b.proofs.first().context("missing proof")?.clone(),
            );
            ensure!(b == expected && event.settledRoot == root_of(&out.post_state), "invalid gateway state transition");
            // A proposed entry in calldata alone is not evidence that L1 used its result.
            // Require every deferred call to have been consumed in order by this transaction.
            let deferred = &b.entries[out.immediate_count..];
            let consumed = log["consumed"].as_array().context("missing EEZ consumption events")?;
            ensure!(consumed.len() == deferred.len(), "incomplete EEZ consumption events");
            for (i, (entry, event)) in deferred.iter().zip(consumed).enumerate() {
                let topics = event["topics"]
                    .as_array()
                    .context("missing EEZ topics")?
                    .iter()
                    .map(as_b256)
                    .collect::<Result<Vec<_>>>()?;
                let call = mini_codec::decode_execution_consumed(&topics, &as_bytes(&event["data"])?)
                    .map_err(|e| anyhow::anyhow!("EEZ consumption event: {e}"))?;
                let index = as_u64(&event["logIndex"])?;
                ensure!(
                    as_addr(&event["address"])? == d.eez
                        && as_b256(&event["transactionHash"])? == post
                        && event["blockHash"] == log["blockHash"]
                        && as_u64(&event["blockNumber"])? == block
                        && event["removed"] != true
                        && last_index.is_none_or(|last| last < index)
                        && index < position
                        && call.rollupId == d.rollup_id
                        && usize::try_from(call.entryQueueIndex)? == i
                        && call.crossChainCallHash == entry.proxyEntryHash,
                    "EEZ consumption does not match deferred call {}",
                    i + 1
                );
                last_index = Some(index);
            }
            let consumers = vec![Some(post); deferred.len()];
            let (mut trace, _) =
                explain::posted(&self.state, d, gateway, &b, &vec![true; b.entries.len()], &consumers)?;
            for (i, event) in consumed.iter().enumerate() {
                trace["entries"][out.immediate_count + i]["consumptionLog"] = json!(as_u64(&event["logIndex"])?);
            }
            if crate::program::factory(d, gateway) {
                let emitted = as_u64(&log["program"]["logIndex"])?;
                ensure!(last_index.is_none_or(|i| i < emitted), "factory event out of order");
                crate::program::annotate(d, log, &log["program"], event.wallet, &b.callData, &mut trace)?;
                trace["programLog"] = json!(emitted);
                trace["programNonce"] = json!(as_b256(&log["program"]["topics"][3])?);
                trace["programDataHash"] = json!(mini_codec::keccak256(as_bytes(&log["program"]["data"])?));
            }
            trace["wallet"] = json!(event.wallet);
            if !d.json["payments"].is_null() {
                trace["walletProxy"] = json!(d.wallet_account(event.wallet)?);
            }
            if !d.json["accounts"].is_null() {
                trace["builderAccount"] = json!(d.persistent_account(event.wallet)?);
            }
            trace["post"] = json!(post);
            trace["block"] = json!(block);
            trace["blockHash"] = json!(hash);
            trace["gatewayLog"] = json!(position);
            if let Some(index) = previous_gateway {
                trace["previousGatewayLog"] = json!(index);
            }
            trace["gatewayDataHash"] = json!(mini_codec::keccak256(&event_data));
            // Equality with spec_batch above establishes one rollup, no blobs
            // and blockNumber = 0 (empty custom data). BatchPosted carries this
            // shared input, distinct from the final attester digest.
            trace["sharedPublicInput"] = json!(mini_codec::batch_shared_public_input(&b, &[], &[&[]], gateway));
            trace["settledRoot"] = json!(event.settledRoot);
            trace["supply"] = explain::supply_changes(d, &self.state, &out.post_state)?;
            trace["balances"] = explain::account_balances(&b.callData, &self.state, &out.post_state)?;
            batches.push(trace);
            self.state = out.post_state;
        }
        let root = root_of(&self.state);
        ensure!(
            root == as_b256(&snapshot["root"])?,
            "Gateway history differs from the EEZ root. Refresh or inspect direct posts with mini-node history."
        );
        let (a, b) = (as_addr(&d.json["tokenA"])?, as_addr(&d.json["tokenB"])?);
        let account = |owner: Address| -> Result<Value> {
            let balance = |token| {
                self.state
                    .balance(to_l2(token), to_l2(owner))
                    .map(|n| n.to_string())
                    .map_err(|_| anyhow::anyhow!("missing balance"))
            };
            Ok(json!({"address":owner.to_checksum(None),"a":balance(a)?,"b":balance(b)?}))
        };
        let mut inventory = vec![];
        for (symbol, token) in [("A", a), ("B", b)] {
            let held = U256::from_str_radix(snapshot["held"][symbol].as_str().context("missing inventory")?, 10)?;
            let supply = self.state.supply(to_l2(token)).map_err(|_| anyhow::anyhow!("missing supply"))?;
            ensure!(held >= supply, "vault inventory below supply");
            inventory.push(json!({"token":token,"symbol":symbol,"vault":held.to_string(),"supply":supply.to_string(),
                "equal":held==supply,"covered":true}));
        }
        let user = self.signer.as_ref().map(|s| account(to_l1(s.address()))).transpose()?;
        let demo = snapshot.get("demo").filter(|v| !v.is_null()).map(|v| account(as_addr(v)?)).transpose()?;
        let proxy = if d.json.get("payments").is_some() && !snapshot["wallet"].is_null() {
            let address = d.wallet_account(as_addr(&snapshot["wallet"])?)?;
            ensure!(address == as_addr(&snapshot["proxy"])?, "wallet proxy mismatch");
            Some(account(address)?)
        } else {
            None
        };
        let builder = if d.json.get("accounts").is_some()
            && !snapshot["wallet"].is_null()
            && snapshot["l1Block"].as_u64().context("invalid head")? >= d.json["accountsBlock"].as_u64().unwrap_or(0)
        {
            let address = d.persistent_account(as_addr(&snapshot["wallet"])?)?;
            ensure!(address == as_addr(&snapshot["account"])?, "Builder account mismatch");
            Some(account(address)?)
        } else {
            None
        };
        Ok(json!({"source":"Chiado gateway","live":true,"registry":d.eez,"chainId":d.chain_id,"rollupId":d.rollup_id,
            "root":root,"initialRoot":d.initial_root,"l1Block":snapshot["l1Block"],"blockHash":snapshot["blockHash"],
            "l1Proxy":self.signer.as_ref().map(|s|d.proxy_of(s.address()).to_checksum(None)),"vault":d.vault,"inventory":inventory,"pool":snapshot["pool"],"user":user,"demo":demo,"proxy":proxy,"account":builder,"batches":batches}))
    }

    // Generate the exact unsigned transaction body in the same code path used
    // at signing. Reviewing never creates a signature or shares a witness.
    fn review_native(&self, plan: &Plan) -> Result<Value> {
        let signer = self.signer.as_ref().context("connect wallet")?;
        let nonce = self.state.nonce(signer.address()).map_err(|_| anyhow::anyhow!("missing nonce"))?;
        let body = plan.body(&self.d, signer, nonce)?;
        let digest = mini_stf::crypto::signing_hash(&self.d.domain(), to_l2(self.d.vault), &body);
        Ok(json!({
            "nonce":nonce.to_string(),
            "digest":hex::encode_prefixed(digest),
            "operations":body.ops.iter().map(explain::operation).collect::<Vec<_>>(),
        }))
    }

    fn build(&self, p: &Plan) -> Result<Value> {
        let signer = self.signer.as_ref().context("connect wallet")?;
        let d = &self.d;
        let nonce = self.state.nonce(signer.address()).map_err(|_| anyhow::anyhow!("missing nonce"))?;
        let tx = p.signed(d, signer, nonce)?;
        let data = mini_core::encode_inputs(&p.inputs(d, tx)?);
        let mut start = self.state.clone();
        start.touched = Some(Default::default());
        let output = mini_core::execute_batch(&start, &d.domain(), &data)?;
        ensure!(output.entries.iter().all(|e| e.success), "insufficient balance or invalid call");
        let bytes =
            node::batch_witness(&mut self.state.clone(), &output, &d.domain(), d.vkey.0, to_l2(p.gateway), &data);
        Ok(json!({"witness":hex::encode_prefixed(bytes)}))
    }

    fn finish(&self, p: &Plan, req: &Value) -> Result<Value> {
        let d = &self.d;
        let bytes = as_bytes(&req["witness"])?;
        let witness = gateway::decode(&bytes)?;
        let out = p.validate(d, &witness)?;
        let consumers = vec![None; out.entries.len() - out.immediate_count];
        let b = mini_codec::spec_batch(
            d.rollup_id,
            out.entries,
            d.proof_system,
            witness.call_data.to_vec().into(),
            as_bytes(&req["proof"])?.into(),
        );
        // Recover the configured attester over our own digest before asking the wallet to post.
        let (report, _) = explain::posted(&self.state, d, p.gateway, &b, &vec![false; b.entries.len()], &consumers)?;
        ensure!(report["publicInputsHash"] == req["digest"], "attestation mismatch");
        Ok(
            json!({"to":p.gateway,"data":hex::encode_prefixed(p.encode(b,&req["creation"])?),"root":root_of(&out.post_state)}),
        )
    }
}
