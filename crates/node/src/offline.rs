//! Socket-free integration harness. Forge deploys the real contracts. Only the block producer,
//! RPC transport and builder relay are test doubles. All contract calls execute in revm.
use super::*;
use alloy_consensus::{Transaction, TxEip1559, TxEnvelope, transaction::SignerRecoverable};
use alloy_eips::eip2718::Decodable2718;
use alloy_primitives::{Bytes, keccak256};
use k256::ecdsa::SigningKey;
use l1::{Head, as_bytes, as_u64, qty, to_l1, to_l2};
use revm::bytecode::Bytecode;
use revm::database::InMemoryDB;
use revm::state::AccountInfo;
use revm::{DatabaseRef, ExecuteCommitEvm, MainBuilder};
use std::collections::HashMap;

fn key(id: u8) -> SigningKey {
    SigningKey::from_slice(&U256::from(id).to_be_bytes::<32>()).unwrap()
}

#[cfg(test)]
fn deployments() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../contracts/deployments")
}

#[derive(Clone)]
struct Chain {
    head: Head,
    db: InMemoryDB,
    history: HashMap<B256, InMemoryDB>,
    blocks: HashMap<u64, B256>,
    txs: HashMap<B256, Value>,
    receipts: HashMap<B256, Value>,
    logs: Vec<Value>,
    bundles: Vec<usize>,
    omit_last_user: bool,
    move_price: Option<Vec<u8>>,
    fail_receipt: Option<B256>,
    omit_logs: bool,
}

impl Chain {
    fn from_dump(dump: &[u8]) -> Result<Self> {
        let state: Value = serde_json::from_slice(dump)?;
        let mut db = InMemoryDB::default();
        for (addr, account) in state.as_object().unwrap() {
            let addr = addr.parse()?;
            let code = Bytecode::new_raw(as_bytes(&account["code"])?.into());
            db.insert_account_info(
                addr,
                AccountInfo {
                    nonce: as_u64(&account["nonce"])?,
                    balance: as_u256(&account["balance"])?,
                    code_hash: code.hash_slow(),
                    code: Some(code),
                    ..Default::default()
                },
            );
            for (k, v) in account["storage"].as_object().into_iter().flatten() {
                db.insert_account_storage(addr, k.parse()?, as_u256(v)?)?;
            }
        }
        let hash = keccak256("eez-mini offline deployment");
        let head = Head {
            number: 1,
            hash,
            gas_limit: 30_000_000,
            timestamp: 5,
            base_fee: 0,
            miner: Address::ZERO,
            mix_hash: B256::ZERO,
        };
        Ok(Self {
            head,
            history: HashMap::from([(hash, db.clone())]),
            db,
            blocks: HashMap::from([(1, hash)]),
            txs: HashMap::new(),
            receipts: HashMap::new(),
            logs: vec![],
            bundles: vec![],
            omit_last_user: false,
            move_price: None,
            fail_receipt: None,
            omit_logs: false,
        })
    }

    fn mine(&mut self, raws: &[Vec<u8>]) -> Result<()> {
        let n = self.head.number + 1;
        let mut seed = self.head.hash.to_vec();
        for raw in raws {
            seed.extend(keccak256(raw));
        }
        let bh = keccak256(seed);
        let mut evm = sim::ctx(&mut self.db, &self.head, 10200).build_mainnet();
        // Ethereum numbers receipt logs across every transaction in the block.
        let mut next_log = 0u64;
        for raw in raws {
            let hash = keccak256(raw);
            let tx = TxEnvelope::decode_2718_exact(raw)?;
            let from = tx.recover_signer()?;
            let result = evm.transact_commit(sim::tx_env(&tx, from)?)?;
            let logs: Vec<_> = result
                .logs()
                .iter()
                .map(|l| {
                    let position = next_log;
                    next_log += 1;
                    json!({"address":l.address,
                "topics":l.topics(),"data":l.data.data,"transactionHash":hash,"blockHash":bh,
                "blockNumber":qty(n),"logIndex":qty(position)})
                })
                .collect();
            self.logs.extend(logs.iter().cloned());
            self.txs.insert(hash, json!({"to":tx.to(),"from":from,"input":tx.input(),"blockHash":bh}));
            self.receipts.insert(
                hash,
                json!({"status":if result.is_success() {"0x1"} else {"0x0"},
                "blockNumber":qty(n),"blockHash":bh,"logs":logs,"gasUsed":qty(result.tx_gas_used())}),
            );
        }
        drop(evm);
        self.head.number = n;
        self.head.hash = bh;
        self.head.timestamp += 5;
        self.blocks.insert(n, bh);
        // The tab only inspects the just-mined block and the immediately preceding attempt.
        #[cfg(target_os = "wasi")]
        if n > 3 {
            self.history.remove(&self.blocks[&(n - 3)]);
        }
        self.history.insert(bh, self.db.clone());
        Ok(())
    }

    fn request(&mut self, req: &Value) -> Result<Value> {
        if let Some(reqs) = req.as_array() {
            return Ok(Value::Array(reqs.iter().rev().map(|r| self.request(r)).collect::<Result<_>>()?));
        }
        let p = &req["params"];
        let addr = || as_addr(&p[0]);
        let result = match req["method"].as_str().unwrap() {
            "eth_chainId" => json!(qty(10200)),
            "eth_blockNumber" => json!(qty(self.head.number)),
            "eth_getBlockByNumber" => {
                let n = if p[0] == "latest" { self.head.number } else { as_u64(&p[0])? };
                json!({"hash":self.blocks[&n],"number":qty(n),"timestamp":qty(n*5),"gasLimit":qty(self.head.gas_limit)})
            }
            "eth_getTransactionByHash" => self.txs[&as_b256(&p[0])?].clone(),
            "eth_getTransactionReceipt" => {
                let hash = as_b256(&p[0])?;
                if self.fail_receipt == Some(hash) {
                    bail!("temporary receipt failure")
                }
                self.receipts.get(&hash).cloned().unwrap_or(Value::Null)
            }
            "eth_getLogs" => {
                let filter = &p[0];
                let range = if filter.get("blockHash").is_some() {
                    assert_eq!(as_b256(&filter["blockHash"])?, self.head.hash);
                    self.head.number..=self.head.number
                } else {
                    as_u64(&filter["fromBlock"])?..=as_u64(&filter["toBlock"])?
                };
                json!(
                    self.logs
                        .iter()
                        .filter(|l| !self.omit_logs
                            && range.contains(&as_u64(&l["blockNumber"]).unwrap())
                            && l["address"] == filter["address"]
                            && filter["topics"][0].as_array().unwrap().contains(&l["topics"][0]))
                        .collect::<Vec<_>>()
                )
            }
            "eth_call" => {
                let db = if p[1] == "latest" { &self.db } else { &self.history[&as_b256(&p[1]["blockHash"])?] };
                let r = sim::l1_call(
                    &mut db.clone(),
                    &self.head,
                    10200,
                    Address::ZERO,
                    as_addr(&p[0]["to"])?,
                    &as_bytes(&p[0]["data"])?,
                )?;
                anyhow::ensure!(r.success, "eth_call reverted");
                json!(hex::encode_prefixed(r.return_data))
            }
            "eth_getBalance" => json!(self.db.basic_ref(addr()?)?.unwrap_or_default().balance),
            "eth_getTransactionCount" => json!(qty(self.db.basic_ref(addr()?)?.unwrap_or_default().nonce)),
            "eth_getCode" => {
                let a = self.db.basic_ref(addr()?)?.unwrap_or_default();
                json!(self.db.code_by_hash_ref(a.code_hash)?.original_bytes())
            }
            "eth_getStorageAt" => json!(self.db.storage_ref(addr()?, as_u256(&p[1])?)?),
            "eth_maxPriorityFeePerGas" => json!("0x1"),
            "eth_sendRawTransaction" => {
                let raw = as_bytes(&p[0])?;
                if let Some(swap) = self.move_price.take() {
                    self.mine(&[swap])?;
                }
                let h = keccak256(&raw);
                self.mine(&[raw])?;
                json!(h)
            }
            "eth_sendBundle" => {
                let mut raws = p[0]["txs"].as_array().unwrap().iter().map(as_bytes).collect::<Result<Vec<_>>>()?;
                assert!((2..=4).contains(&raws.len()));
                assert_eq!(p[0]["revertingTxHashes"], json!(raws[1..].iter().map(keccak256).collect::<Vec<_>>()));
                assert_eq!(as_u64(&p[0]["blockNumber"])?, self.head.number + 2);
                self.bundles.push(raws.len() - 1);
                if std::mem::take(&mut self.omit_last_user) {
                    raws.pop();
                }
                let prior: Vec<_> = self.move_price.take().into_iter().collect();
                self.mine(&prior)?;
                self.mine(&raws)?;
                assert_eq!(self.receipts[&keccak256(&raws[0])]["status"], "0x1");
                Value::Null
            }
            m => bail!("unhandled RPC {m}"),
        };
        Ok(json!({"jsonrpc":"2.0","id":req["id"],"result":result}))
    }
}

struct Demo {
    chain: Arc<Mutex<Chain>>,
    server: server::Server,
    follower: follower::Follower,
    composer: node::Composer,
    reports: Option<explain::Reports>,
}

impl Demo {
    #[cfg(test)]
    fn new() -> Result<Self> {
        let dir = deployments();
        Self::from_dump(
            &std::fs::read_to_string(dir.join("offline.json"))?,
            &std::fs::read(dir.join("offline-state.json"))?,
        )
    }

    fn from_dump(config: &str, dump: &[u8]) -> Result<Self> {
        let d = Arc::new(Deployment::parse(config)?);
        let chain = Arc::new(Mutex::new(Chain::from_dump(dump)?));
        let transport = chain.clone();
        let transport: Arc<l1::TestTransport> = Arc::new(move |r| transport.lock().unwrap().request(r));
        #[cfg(target_os = "wasi")]
        let rpc = Rpc { transport: Some(transport) };
        #[cfg(not(target_os = "wasi"))]
        let rpc = {
            let mut rpc = Rpc::new("offline");
            rpc.transport = Some(transport);
            rpc
        };
        let server = server::Server { rpc: rpc.clone(), d: d.clone(), sh: Default::default(), sequencer: true };
        let follower = follower::Follower::new(rpc.clone(), d.clone())?;
        let mut composer =
            node::Composer::new(rpc.clone(), d, key(1), Box::new(node::EcdsaProver(key(2))), node::Submit::Relay(rpc));
        composer.slot = Duration::ZERO;
        Ok(Self { chain, server, follower, composer, reports: None })
    }

    fn tick(&mut self) -> Result<()> {
        let update = self.follower.derive(self.reports.as_mut())?;
        self.server.sh.lock().unwrap().publish(&self.follower, update);
        self.composer.tick(&self.follower, &self.server.sh)
    }

    fn raw(&self, to: Address, data: Vec<u8>, offset: u64) -> Result<Vec<u8>> {
        let user = key(3);
        let nonce =
            as_u64(&self.server.rpc.call("eth_getTransactionCount", json!([l1::address_of(&user), "latest"]))?)?;
        l1::sign_tx(
            &user,
            TxEip1559 {
                chain_id: 10200,
                nonce: nonce + offset,
                gas_limit: 3_000_000,
                max_fee_per_gas: 2,
                max_priority_fee_per_gas: 1,
                to: to.into(),
                input: Bytes::from(data),
                ..Default::default()
            },
        )
    }

    fn send(&self, method: &str, raw: &[u8]) -> Result<B256> {
        let r = self.server.handle(
            &json!({"jsonrpc":"2.0","id":1,
            "method":method,"params":[hex::encode_prefixed(raw)]})
            .to_string(),
        );
        as_b256(&r["result"]).with_context(|| r.to_string())
    }

    fn wait(&mut self, h: B256) -> Result<Value> {
        for _ in 0..8 {
            self.tick()?;
            let r = self.server.sh.lock().unwrap().receipts[&h].clone();
            if r["status"] != "pending" {
                anyhow::ensure!(r["status"] == "included", "transaction did not settle: {r}");
                return Ok(r);
            }
        }
        bail!("not settled: {h}")
    }
}

#[test]
#[ignore = "requires a Forge state dump, run e2e/offline.sh"]
fn full_demo() -> Result<()> {
    let mut demo = Demo::new()?;
    let d = demo.server.d.clone();
    let rpc = demo.server.rpc.clone();
    let (a, b, amm, app) = (
        as_addr(&d.json["tokenA"])?,
        as_addr(&d.json["tokenB"])?,
        as_addr(&d.json["amm"])?,
        as_addr(&d.json["l1Demo"])?,
    );
    let owner = l1::address_of(&key(3));
    assert_eq!(check::registry(&rpc, d.eez)?["proxyInitCodeHash"], json!(d.init_code_hash));
    assert!(check::registry(&rpc, owner).unwrap_err().to_string().contains("no registry code"));
    let mut wrong = Deployment::load(deployments().join("offline.json").to_str().unwrap())?;
    wrong.json["amm"] = json!(a);
    assert!(check::deployment(&rpc, &wrong).unwrap_err().to_string().contains("mismatch for amm()"));
    let signer = Signer::from_seed(&[0x11; 32]);
    let user = to_l1(signer.address());
    let wei = |n: u64| U256::from(n) * U256::from(10u64.pow(18));
    let amount = |n| word_u256(wei(n));
    let deposit = |n| call_words("deposit(address,uint256,address)", &[word_addr(a), amount(n), word_addr(user)]);
    for (sig, to) in [
        ("mint(address,uint256)", owner),
        ("approve(address,uint256)", d.vault),
        ("approve(address,uint256)", app),
        ("approve(address,uint256)", amm),
    ] {
        rpc.send_raw(&demo.raw(a, call_words(sig, &[word_addr(to), amount(5000)]), 0)?)?;
    }
    let h = demo.send("eth_sendRawTransaction", &demo.raw(d.vault, deposit(500), 0)?)?;
    // The L1 logs prove the user succeeded. Neither a missing user receipt nor one from
    // a replaced block should cause a duplicate submission or spend a retry.
    demo.tick()?;
    let receipt = demo.chain.lock().unwrap().receipts.remove(&h).unwrap();
    assert!(demo.tick().unwrap_err().to_string().contains("receipt matching consumption"));
    let mut stale = receipt.clone();
    stale["blockHash"] = json!(B256::ZERO);
    demo.chain.lock().unwrap().receipts.insert(h, stale);
    assert!(demo.tick().unwrap_err().to_string().contains("receipt matching consumption"));
    {
        let s = demo.server.sh.lock().unwrap();
        assert!(s.inflight.is_some() && s.l1.is_empty());
        assert_eq!(s.receipts[&h]["status"], "pending");
    }
    demo.chain.lock().unwrap().receipts.insert(h, receipt);
    let r = demo.wait(h)?;
    assert!(r.get("failedAttempts").is_none());
    assert_eq!(demo.chain.lock().unwrap().bundles, vec![1]);
    assert_eq!(r["calls"][0]["consumed"], true);
    let balance = |s: &mini_stf::State, t, who| s.balance(to_l2(t), to_l2(who)).unwrap();
    assert_eq!(balance(&demo.follower.state, a, user), wei(500));

    let trip = |nonce, n| -> Result<Vec<u8>> {
        let ops = round_trip_ops(&rpc, &d.json, signer.address(), wei(n), 1000)?;
        Ok(signer.sign(&d.domain(), to_l2(d.vault), TxBody { nonce, ops }).encode())
    };
    let h = demo.send("mini_sendTransaction", &trip(0, 100)?)?;
    let r = demo.wait(h)?;
    assert_eq!(r["results"].as_array().unwrap().len(), 5);
    assert_eq!(balance(&demo.follower.state, a, user), wei(400));
    assert_eq!(balance(&demo.follower.state, b, user), as_u256(&r["results"][2]["returnData"])?);
    let fund = call_words("fund(address,uint256)", &[word_addr(a), amount(300)]);
    let h = demo.send("eth_sendRawTransaction", &demo.raw(app, fund, 0)?)?;
    demo.wait(h)?;
    let rt =
        call_words("roundTrip(address,address,uint256,uint256)", &[word_addr(a), word_addr(b), amount(100), amount(0)]);
    let h = demo.send("eth_sendRawTransaction", &demo.raw(app, rt, 0)?)?;
    let r = demo.wait(h)?;
    let calls = r["calls"].as_array().unwrap();
    assert_eq!(calls.len(), 4);
    assert!(calls.iter().all(|c| c["consumed"] == true));
    assert_eq!(balance(&demo.follower.state, a, app), wei(200));
    assert_eq!(balance(&demo.follower.state, b, app), as_u256(&calls[3]["returnData"])?);

    // A mixed post, then four queued deposits (three fit the first bundle).
    let transfer = signer.sign(
        &d.domain(),
        to_l2(d.vault),
        TxBody { nonce: 1, ops: vec![Op::Transfer { token: to_l2(a), to: to_l2(owner), amount: V::Literal(wei(1)) }] },
    );
    let mixed = demo.send("mini_sendTransaction", &transfer.encode())?;
    let deposit_tx = demo.send("eth_sendRawTransaction", &demo.raw(d.vault, deposit(10), 0)?)?;
    let r = demo.wait(mixed)?;
    assert_eq!(r["l1Tx"], demo.server.sh.lock().unwrap().receipts[&deposit_tx]["post"]);
    assert_eq!(balance(&demo.follower.state, a, user), wei(409));

    let mut pending = Vec::new();
    for i in 0..4 {
        pending.push(demo.send("eth_sendRawTransaction", &demo.raw(d.vault, deposit(1), i)?)?);
    }
    demo.wait(pending[3])?;
    assert!(demo.chain.lock().unwrap().bundles.ends_with(&[3, 1]));
    assert!(pending.iter().all(|h| demo.server.sh.lock().unwrap().included(h)));

    // A proposal alone changes no deferred state. The missing user is retried once.
    demo.chain.lock().unwrap().omit_last_user = true;
    let h = demo.send("eth_sendRawTransaction", &demo.raw(d.vault, deposit(2), 0)?)?;
    let r = demo.wait(h)?;
    assert_eq!(r["failedAttempts"].as_array().unwrap().len(), 1);
    assert_eq!(balance(&demo.follower.state, a, user), wei(415));

    // Move the AMM after the real post simulation. Execution must revert without debiting
    // the sender, then settle the very same signed L2 bytes at a fresh quote.
    let before = demo.chain.lock().unwrap().clone();
    let swap = call_words(
        "swapExactIn(address,uint256,uint256,address)",
        &[word_addr(a), amount(2000), amount(0), word_addr(owner)],
    );
    let price_move = demo.raw(amm, swap, 0)?;
    demo.chain.lock().unwrap().move_price = Some(price_move);
    let signed = trip(2, 50)?;
    let h = demo.send("mini_sendTransaction", &signed)?;
    let old_root = root_of(&demo.follower.state);
    let r = demo.wait(h)?;
    let failed = &r["failedAttempts"][0];
    assert_eq!(rpc.receipt(as_b256(&failed["l1Tx"])?)?.unwrap()["status"], "0x0");
    let failed_block = failed["l1Block"].as_u64().unwrap();
    let bh = demo.chain.lock().unwrap().blocks[&failed_block];
    assert_eq!(follower::l1_root_at(&rpc, &d, json!({"blockHash":bh}))?, old_root);
    assert_eq!(balance(&demo.follower.state, a, user), wei(365));
    // One relay user reverts after the post. A successful deposit in the same bundle
    // remains consumed, while all four calls inside the reverted tx roll back.
    let mover = key(4);
    let trader = l1::address_of(&mover);
    let other = |to: Address, data: Vec<u8>, nonce| {
        l1::sign_tx(
            &mover,
            TxEip1559 {
                chain_id: 10200,
                nonce,
                gas_limit: 1_000_000,
                max_fee_per_gas: 2,
                max_priority_fee_per_gas: 1,
                to: to.into(),
                input: Bytes::from(data),
                ..Default::default()
            },
        )
    };
    rpc.send_raw(&other(a, call_words("mint(address,uint256)", &[word_addr(trader), amount(1000)]), 0)?)?;
    rpc.send_raw(&other(a, call_words("approve(address,uint256)", &[word_addr(amm), amount(1000)]), 1)?)?;
    let quote =
        rpc.eth_call(amm, &call_words("getAmountOut(address,uint256)", &[word_addr(a), amount(20)]), "latest")?;
    let strict = call_words(
        "roundTrip(address,address,uint256,uint256)",
        &[word_addr(a), word_addr(b), amount(20), quote.try_into().unwrap()],
    );
    let swap = call_words(
        "swapExactIn(address,uint256,uint256,address)",
        &[word_addr(a), amount(1000), amount(0), word_addr(trader)],
    );
    demo.chain.lock().unwrap().move_price = Some(other(amm, swap, 2)?);
    let good = demo.send("eth_sendRawTransaction", &demo.raw(d.vault, deposit(7), 0)?)?;
    let bad = demo.send("eth_sendRawTransaction", &demo.raw(app, strict, 1)?)?;
    let good_r = demo.wait(good)?;
    let bad_r = demo.server.sh.lock().unwrap().receipts[&bad].clone();
    assert_eq!(bad_r["post"], good_r["post"]);
    assert_eq!(bad_r["status"], "dropped");
    assert_eq!(bad_r["calls"].as_array().unwrap().len(), 4);
    assert!(bad_r["calls"].as_array().unwrap().iter().all(|c| c["consumed"] == false));
    assert_eq!(good_r["calls"][0]["consumer"], json!(good));
    assert_eq!(balance(&demo.follower.state, a, user), wei(372));
    assert_eq!(balance(&demo.follower.state, a, app), wei(200));

    let mut inventory = Vec::new();
    for (symbol, token) in [("A", a), ("B", b)] {
        let data = call_words("balanceOf(address)", &[word_addr(d.vault)]);
        let held = U256::from_be_slice(&rpc.eth_call(token, &data, "latest")?);
        let supply = demo.follower.state.supply(to_l2(token)).unwrap();
        assert_eq!(held, supply);
        inventory.push(json!({"symbol":symbol,"token":token,"vault":held.to_string(),"supply":supply.to_string()}));
    }

    // Verify from scratch. Exercise a late RPC error and a missing log range first.
    let mut fresh = follower::Follower::new(rpc.clone(), d.clone())?;
    demo.chain.lock().unwrap().fail_receipt = Some(as_b256(&r["l1Tx"])?);
    assert!(fresh.sync().is_err());
    assert_eq!(fresh.height, 0);
    assert!(fresh.outcomes.is_empty());
    demo.chain.lock().unwrap().fail_receipt = None;
    demo.chain.lock().unwrap().omit_logs = true;
    assert!(fresh.sync().err().unwrap().is::<follower::Fatal>());
    demo.chain.lock().unwrap().omit_logs = false;
    let update = fresh.sync()?;
    assert_eq!(update.receipts.len(), 3);
    assert_eq!(fresh.state, demo.follower.state);

    let export = std::env::var_os("MINI_DEMO_WITNESSES").map(std::path::PathBuf::from);
    let mut report = explain::history(rpc.clone(), d.clone(), export.as_deref())?;
    if let Some(dir) = export {
        for (i, batch) in report["batches"].as_array().unwrap().iter().enumerate() {
            let file = dir.join(format!("batch-{:03}.bin", i + 1));
            let check = explain::file(file.to_str().unwrap())?;
            assert_eq!(check["batches"][0]["publicInputsHash"], batch["publicInputsHash"]);
        }
    }
    assert_eq!(report["root"], json!(root_of(&fresh.state)));
    assert_eq!(report["batches"][7]["entries"][0]["effective"], false);
    assert_eq!(report["batches"][7]["settledRoot"], report["batches"][7]["preRoot"]);
    report["source"] = json!("Offline EVM replay");
    for (i, item) in inventory.iter().enumerate() {
        assert_eq!(report["inventory"][i]["supply"], item["supply"]);
        assert_eq!(report["inventory"][i]["equal"], true);
    }
    report["retry"] =
        json!({"failedPost":failed["l1Tx"],"block":failed_block,"root":old_root,"includedPost":r["l1Tx"]});
    report["partial"] = json!({"post":good_r["post"],"included":good,"reverted":bad});
    report["actors"] = json!({"user":user,"demo":app,"amm":amm,"owner":owner});

    // Shorten the chain, check both receipt and state, then resubmit identical L2 bytes.
    *demo.chain.lock().unwrap() = before;
    demo.tick()?;
    assert_eq!(root_of(&demo.follower.state), old_root);
    assert_eq!(demo.server.sh.lock().unwrap().receipts[&h]["status"], "reorged");
    assert!(demo.server.sh.lock().unwrap().included(&mixed));
    assert_eq!(demo.send("mini_sendTransaction", &signed)?, h);
    demo.wait(h)?;
    // Replace a block at the same height and invalidate an L1-front receipt too.
    let snapshot = demo.chain.lock().unwrap().clone();
    let raw = demo.raw(d.vault, deposit(3), 0)?;
    let dep = demo.send("eth_sendRawTransaction", &raw)?;
    demo.wait(dep)?;
    let mut replacement = snapshot;
    replacement.mine(&[])?;
    replacement.mine(&[])?;
    *demo.chain.lock().unwrap() = replacement;
    demo.tick()?;
    assert_eq!(demo.server.sh.lock().unwrap().receipts[&dep]["status"], "reorged");
    assert_eq!(demo.send("eth_sendRawTransaction", &raw)?, dep);
    demo.wait(dep)?;
    // A user limit which fits alone after its post might not fit behind another user.
    // Probe a small synthetic block and verify that the split does not count as a miss.
    demo.chain.lock().unwrap().head.gas_limit = 3_180_000;
    let first = demo.send("eth_sendRawTransaction", &demo.raw(d.vault, deposit(4), 0)?)?;
    let second = demo.send("eth_sendRawTransaction", &demo.raw(d.vault, deposit(5), 1)?)?;
    let r = demo.wait(second)?;
    assert!(r.get("failedAttempts").is_none());
    assert_ne!(demo.server.sh.lock().unwrap().receipts[&first]["post"], r["post"]);
    assert!(demo.chain.lock().unwrap().bundles.ends_with(&[1, 1]));

    // Balances sampled by the traffic generator may change before execution. Both of
    // these spends exceed the original balance and are funded earlier in this same post.
    demo.chain.lock().unwrap().head.gas_limit = 30_000_000;
    let other = Signer::from_seed(&[0x22; 32]);
    let to = to_l1(other.address());
    let sampled = balance(&demo.follower.state, a, owner);
    assert_eq!(balance(&demo.follower.state, a, to), U256::ZERO);
    let credit = |recipient| Op::Transfer { token: to_l2(a), to: recipient, amount: V::Literal(wei(1)) };
    let self_send = other.sign(&d.domain(), to_l2(d.vault), TxBody { nonce: 0, ops: vec![credit(other.address())] });
    assert!(matches!(
        mini_stf::apply_tx(&demo.follower.state, &d.domain(), &self_send, &[]).unwrap(),
        mini_stf::TxOutcome::Invalid(mini_stf::Reason::InsufficientBalance { .. })
    ));
    let funds = signer.sign(
        &d.domain(),
        to_l2(d.vault),
        TxBody {
            nonce: demo.follower.state.nonce(signer.address()).unwrap(),
            ops: vec![credit(other.address()), credit(to_l2(owner))],
        },
    );
    let withdraw = call_words(
        "withdraw(address,uint256,address)",
        &[word_addr(a), word_u256(sampled + U256::ONE), word_addr(owner)],
    );
    let funding_hash = demo.send("mini_sendTransaction", &funds.encode())?;
    let spending_hash = demo.send("mini_sendTransaction", &self_send.encode())?;
    let withdrawal_hash = demo.send("eth_sendRawTransaction", &demo.raw(d.vault, withdraw, 0)?)?;
    let withdrawal = demo.wait(withdrawal_hash)?;
    assert_eq!(withdrawal["calls"][0]["consumed"], true);
    for tx in [funding_hash, spending_hash] {
        let s = demo.server.sh.lock().unwrap();
        assert!(s.included(&tx));
        assert_eq!(s.receipts[&tx]["l1Tx"], withdrawal["post"]);
    }
    assert_eq!(balance(&demo.follower.state, a, to), wei(1));
    assert_eq!(balance(&demo.follower.state, a, owner), wei(1) - U256::ONE);
    if let Some(path) = std::env::var_os("MINI_DEMO_REPORT") {
        std::fs::write(path, serde_json::to_vec_pretty(&report)?)?;
    }
    Ok(())
}
