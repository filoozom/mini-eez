//! The node: shared state, the follow/compose loop, attestation and submission.

use crate::follower::{Follower, SyncResult};
use crate::l1::{self, Deployment, Head, Rpc, as_u64, to_l1};
use crate::sim::{self, CheckFail, Disc, Discovered};
use alloy_primitives::{B256, hex, keccak256};
use anyhow::{Result, ensure};
use k256::ecdsa::SigningKey;
use mini_core::BatchBuilder;
use mini_stf::{Reason, State, Tx, TxOutcome};
use revm::context::TxEnv;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// rollup0 aims bundles at `latest + 2` (`NEXT_BLOCK_SLACK`).
pub const BUNDLE_SLACK: u64 = 2;
/// Conservative Chiado builder limit, excluding the mandatory post.
const RELAY_USERS: usize = 3;
/// Byte budget of the L2 txs (encoding + L1 results) in one batch. The post carries them in
/// calldata (≈ 40 gas/byte under the EIP-7623 floor, more once mirrored in the entries), so this
/// keeps a full batch well under the 2^24 per-tx gas cap. The rest waits for the next batch.
pub const MAX_BATCH_TX_BYTES: usize = 128 << 10;

#[derive(Clone)]
pub struct PendingL2 {
    pub hash: B256,
    pub tx: Tx,
    pub attempts: u32,
}

#[derive(Clone)]
pub struct PendingL1 {
    pub hash: B256,
    pub raw: Vec<u8>,
    pub env: TxEnv,
    pub attempts: u32,
}

/// Everything the RPC server reads or appends to.
#[derive(Default)]
pub struct Shared {
    pub state: State,
    pub height: u64,
    pub block_hash: Option<B256>,
    pub inflight: Option<B256>,
    pub l2: Vec<PendingL2>,
    pub l1: Vec<PendingL1>,
    pub receipts: HashMap<B256, Value>,
}

impl Shared {
    pub fn publish(&mut self, f: &Follower, update: SyncResult) {
        if update.reorg {
            let canonical: std::collections::HashSet<_> = f.outcomes.values().map(|o| o.block_hash).collect();
            for r in self.receipts.values_mut() {
                if r["status"] == "included" && !l1::as_b256(&r["blockHash"]).is_ok_and(|b| canonical.contains(&b)) {
                    *r = json!({"status":"reorged", "reason":"previous inclusion left the canonical chain",
                                "previousL1Tx":r["l1Tx"], "previousBlockHash":r["blockHash"]});
                }
            }
        }
        self.state = f.state.clone();
        self.height = f.height;
        self.block_hash = f.block_hash().ok();
        for (h, r) in update.receipts {
            self.note(h, r);
        }
    }

    /// Replay identical bytes only if their previous inclusion left the canonical chain.
    pub fn accepts(&mut self, hash: &B256) -> bool {
        if self.receipts.get(hash).is_some_and(|r| r["status"] == "reorged") {
            self.receipts.remove(hash);
        }
        !self.receipts.contains_key(hash)
    }

    /// True once the follower (or a user receipt on L1) has seen the tx take effect. The composer
    /// must not retry or drop it after that: e.g. a slow post that lands after its retry was sent.
    pub fn included(&self, hash: &B256) -> bool {
        self.receipts.get(hash).is_some_and(|r| r["status"] == "included")
    }

    /// Merges `patch` into the receipt of `hash`.
    pub fn note(&mut self, hash: B256, patch: Value) {
        let r = self.receipts.entry(hash).or_insert_with(|| json!({}));
        for (k, v) in patch.as_object().into_iter().flatten() {
            r[k] = v.clone();
        }
        // a new status without a reason clears a stale one
        if patch.get("status").is_some() && patch.get("reason").is_none() {
            r.as_object_mut().unwrap().remove("reason");
        }
    }
}

// ------------------------------------------------------------------ attestation

/// Produces the proof bytes for one batch. The Zisk prover plugs in here.
pub trait Prover: Send {
    /// `witness` = `mini_core::encode_witness(..)` (the guest input), `public_inputs_hash` = what
    /// `EEZ._verifyProofSystemBatch` will check the proof against.
    fn prove(&self, witness: &[u8], public_inputs_hash: B256) -> Result<Vec<u8>>;
}

/// `ECDSAProofSystem`: signature `r ‖ s ‖ v` (v ∈ {27, 28}) over the raw 32-byte hash. Before
/// signing it re-runs the guest program (`mini_core::prove`) itself — the "prover" in ECDSA mode.
pub struct EcdsaProver(pub SigningKey);

impl Prover for EcdsaProver {
    fn prove(&self, witness: &[u8], pih: B256) -> Result<Vec<u8>> {
        let h = mini_core::prove(witness).map_err(|e| anyhow::anyhow!("guest program: {e}"))?;
        ensure!(B256::from(h) == pih, "guest program hash {} != composer hash {pih}", B256::from(h));
        l1::sign_proof(&self.0, pih)
    }
}

/// The guest input for a batch built from the full state `pre` with the recorder on: the witness
/// trie holds only the paths of the keys the batch touched (`out.post_state.touched`).
pub fn batch_witness(
    pre: &mut State,
    out: &mini_core::BatchOutput,
    domain: &mini_stf::Domain,
    vkey: [u8; 32],
    poster: mini_stf::Address,
    call_data: &[u8],
) -> Vec<u8> {
    let keys: Vec<_> = out.post_state.touched.iter().flatten().copied().collect();
    mini_core::encode_witness(domain, vkey, poster, &pre.witness(&keys), call_data)
}

// TODO(zisk): `struct ZiskProver` implementing `Prover`: run the Zisk guest (`guest/`) on
// `witness`, check its public output equals `public_inputs_hash`, return the proof bytes the
// registered Zisk proof system verifies. Select it in `main.rs` (e.g. `MINI_PROVER=zisk`).

// ------------------------------------------------------------------ submission

pub enum Submit {
    /// Local Anvil: automine off, send post + user txs, `evm_mine`, automine on (run Anvil with
    /// `--order fifo` so the block keeps submission order).
    Anvil,
    /// Builder relay speaking `eth_sendBundle` (e.g. rbuilder on Chiado). UNTESTED LIVE.
    Relay(Rpc),
}

/// The post must succeed. A user revert rolls back that transaction's own consumptions.
/// The follower will still derive every other entry that actually took effect.
pub fn bundle_request(raws: &[Vec<u8>], target: u64) -> Value {
    let txs: Vec<String> = raws.iter().map(hex::encode_prefixed).collect();
    let reverting: Vec<_> = raws.iter().skip(1).map(keccak256).collect();
    json!({"jsonrpc": "2.0", "id": 1, "method": "eth_sendBundle",
           "params": [{"txs": txs, "blockNumber": l1::qty(target), "revertingTxHashes": reverting}]})
}

/// Every tx Anvil accepts is mined in one block, like a builder that drops the invalid ones.
fn anvil_bundle(rpc: &Rpc, raws: &[Vec<u8>]) -> Result<()> {
    // insist on every Anvil call: a bundle never sent leaves the batch in flight until a block
    // past its deadline, which an idle automining Anvil never produces; txs left in the pool
    // (re-enabling automine does not mine them) or automine left off would halt the chain
    let insist = |m: &str, p: Value| {
        let mut r = rpc.call(m, p.clone());
        for _ in 0..20 {
            if r.is_ok() {
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
            r = rpc.call(m, p.clone());
        }
        r.map(|_| ())
    };
    insist("evm_setAutomine", json!([false]))?;
    for (i, r) in raws.iter().enumerate() {
        if let Err(e) = rpc.send_raw(r) {
            eprintln!("[composer] bundle tx {i} refused by Anvil: {e:#}");
        }
    }
    let mined = insist("evm_mine", json!([]));
    insist("evm_setAutomine", json!([true]))?;
    mined
}

// ------------------------------------------------------------------ composer

struct InFlight {
    post: B256,
    l2: Vec<PendingL2>,
    l1: Vec<(PendingL1, Vec<Discovered>)>,
    deadline: u64,
}

/// Anvil has no block time: an automining Anvil makes a block only per tx. A batch whose post never
/// reached it (failed send, bundle not sent) would then wait forever for its deadline block, and a
/// post left in the pool with automine off would never land. So while a batch is in flight and L1
/// has made no block for this long, the composer turns automine back on and mines the blocks
/// up to the deadline: the post lands if it is in the pool, else the batch is retried.
pub const ANVIL_IDLE: Duration = Duration::from_secs(10);

/// True when an Anvil-submitted in-flight batch must make L1 advance itself (see [`ANVIL_IDLE`]).
fn anvil_stalled(submit: &Submit, head: u64, deadline: u64, head_since: Instant) -> bool {
    matches!(submit, Submit::Anvil) && head <= deadline && head_since.elapsed() >= ANVIL_IDLE
}

pub struct Composer {
    pub rpc: Rpc,
    pub d: Arc<Deployment>,
    pub poster: SigningKey,
    pub prover: Box<dyn Prover>,
    pub submit: Submit,
    pub slot: Duration,
    /// Test hooks: skip composing while this file exists; run this shell command between the
    /// final check and submission.
    pub hold_file: Option<PathBuf>,
    pub pre_submit_hook: Option<String>,
    last: Option<Instant>,
    inflight: Option<InFlight>,
    /// Rebuild with a shorter user prefix after a simulated block runs out of space.
    next_limit: Option<usize>,
    /// The follower height last seen by `settle`, and since when.
    head_seen: (u64, Instant),
}

impl Composer {
    pub fn new(rpc: Rpc, d: Arc<Deployment>, poster: SigningKey, prover: Box<dyn Prover>, submit: Submit) -> Self {
        Composer {
            rpc,
            d,
            poster,
            prover,
            submit,
            slot: Duration::from_millis(5000),
            hold_file: None,
            pre_submit_hook: None,
            last: None,
            inflight: None,
            next_limit: None,
            head_seen: (0, Instant::now()),
        }
    }

    /// Called after every follower sync: settle the in-flight batch, or compose a new one once
    /// per slot if there is pending work.
    pub fn tick(&mut self, f: &Follower, sh: &Mutex<Shared>) -> Result<()> {
        if self.inflight.is_some() {
            return self.settle(f, sh);
        }
        if self.hold_file.as_ref().is_some_and(|p| p.exists()) || self.last.is_some_and(|t| t.elapsed() < self.slot) {
            return Ok(());
        }
        let head = self.rpc.block("latest")?;
        if !f.at_head(&head) {
            return Ok(()); // the follower catches up first
        }
        let (l2, u1) = {
            let mut s = sh.lock().unwrap();
            (std::mem::take(&mut s.l2), std::mem::take(&mut s.l1))
        };
        if l2.is_empty() && u1.is_empty() {
            return Ok(());
        }
        self.last = Some(Instant::now());
        if let Err(e) = self.compose(f, &head, l2.clone(), u1.clone(), sh) {
            eprintln!("[composer] compose failed, requeueing: {e:#}");
            // items already decided (dropped / rejected / forwarded) before the failure stay decided
            let open = |h: &B256| sh.lock().unwrap().receipts.get(h).is_none_or(|r| r["status"] == "pending");
            let l2 = l2.into_iter().filter(|p| open(&p.hash)).collect();
            let u1 = u1.into_iter().filter(|u| open(&u.hash)).collect();
            requeue(sh, l2, u1);
        }
        Ok(())
    }

    fn compose(
        &mut self,
        f: &Follower,
        head: &Head,
        l2s: Vec<PendingL2>,
        u1s: Vec<PendingL1>,
        sh: &Mutex<Shared>,
    ) -> Result<()> {
        let (d, rpc) = (self.d.clone(), self.rpc.clone());
        let (rid, cid) = (d.rollup_id, d.chain_id);
        let mut pre = f.state.clone();
        let mut db = sim::fork(&rpc, head);
        // recorder on: the post-state lists every key the batch touches (the witness paths)
        let mut start = pre.clone();
        start.touched = Some(Default::default());
        let mut b = BatchBuilder::new(start, d.domain());
        let (mut l2_in, mut keep) = (Vec::new(), Vec::new());
        let mut bytes = 0;

        // L2 txs: resolve every L1 call on the batch's fork (earlier calls included).
        for p in l2s {
            let snap = db.clone();
            let mut results = Vec::new();
            let verdict: Result<(), Option<String>> = loop {
                match b.try_tx(&p.tx, &results).map_err(|_| anyhow::anyhow!("full L2 state lacks a trie node"))? {
                    TxOutcome::NeedL1Result(c) => {
                        let r = sim::l1_call(&mut db, head, cid, d.proxy_of(c.source), to_l1(c.target), &c.data)?;
                        results.push(r);
                    }
                    TxOutcome::Done { .. } => break Ok(()),
                    TxOutcome::Invalid(Reason::BadNonce { expected, got }) if got > expected => break Err(None),
                    TxOutcome::Invalid(r @ Reason::L1CallFailed { .. }) => {
                        let why = sim::revert_text(&results.last().map(|x| x.return_data.clone()).unwrap_or_default());
                        break Err(Some(format!("{r:?}: L1 call reverted: {why}")));
                    }
                    TxOutcome::Invalid(r) => break Err(Some(format!("{r:?}"))),
                }
            };
            let size = p.tx.encode().len() + results.iter().map(|r| 5 + r.return_data.len()).sum::<usize>();
            match verdict {
                Ok(()) if size > MAX_BATCH_TX_BYTES => {
                    db = snap;
                    drop_l2(sh, &p, &format!("too large for a batch: {size} bytes > {MAX_BATCH_TX_BYTES}"));
                }
                Ok(()) if bytes + size > MAX_BATCH_TX_BYTES => {
                    db = snap; // batch full: next one
                    keep.push(p);
                }
                Ok(()) => {
                    bytes += size;
                    b.push_tx(p.tx.clone(), results.clone()).map_err(|e| anyhow::anyhow!("{e}"))?;
                    l2_in.push(p);
                }
                Err(None) => {
                    db = snap;
                    keep.push(p);
                }
                Err(Some(why)) => {
                    db = snap;
                    drop_l2(sh, &p, &why);
                }
            }
        }

        // L1 → L2 user txs: discover their module calls after the L2 txs.
        let proxies = [(d.bridge_proxy, mini_stf::BRIDGE), (d.ledger_proxy, mini_stf::LEDGER)];
        let mut u1_in = Vec::new();
        let mut later = Vec::new();
        let limit = self.next_limit.take().unwrap_or(match self.submit {
            Submit::Relay(_) => RELAY_USERS,
            Submit::Anvil => usize::MAX,
        });
        for u in u1s {
            if u1_in.len() >= limit {
                later.push(u);
                continue;
            }
            // the simulation runs with base fee 0; a tx that cannot pay the L1 base fee never lands
            if u.env.gas_price < head.base_fee as u128 {
                let why = format!("max fee per gas {} below the L1 base fee {}", u.env.gas_price, head.base_fee);
                sh.lock().unwrap().note(u.hash, json!({"status": "rejected", "reason": why}));
                continue;
            }
            let (snap_db, snap_b) = (db.clone(), b.clone());
            let mut disc = Disc { builder: b, proxies, calls: Vec::new(), error: None };
            let r = sim::discover(&mut db, head, cid, u.env.clone(), &mut disc);
            b = disc.builder;
            match r {
                Ok(()) if disc.calls.is_empty() => {
                    (db, b) = (snap_db, snap_b);
                    let fwd = rpc.send_raw(&u.raw);
                    eprintln!("[composer] L1 tx {} makes no L2 call: forwarded to L1 ({fwd:?})", u.hash);
                    // a failed send may still have reached L1 (lost reply): report it, do not guess
                    let why = fwd.err().map(|e| format!("forwarding to L1 failed: {e:#}"));
                    sh.lock().unwrap().note(u.hash, json!({"status": "forwarded", "reason": why}));
                }
                Ok(()) => u1_in.push((u, disc.calls)),
                Err(e) if e.is::<sim::Transient>() => return Err(e),
                Err(e) => {
                    (db, b) = (snap_db, snap_b);
                    sh.lock().unwrap().note(u.hash, json!({"status": "rejected", "reason": format!("{e:#}")}));
                }
            }
        }
        // Do not requeue overflow until compose has passed its last fallible operation.
        // On an RPC error tick() puts the original pending items back exactly once.
        if l2_in.is_empty() && u1_in.is_empty() {
            requeue(sh, keep, later);
            return Ok(());
        }

        // Attest. The witness carries only the trie paths the batch touched; the prover re-runs
        // the guest program on it, so an insufficient witness fails here, before signing.
        let (cd, out) = b.finish();
        let poster = l1::address_of(&self.poster);
        let pih = mini_core::public_inputs_hash(rid, &out.entries, &cd, d.vkey, l1::to_l2(poster));
        let witness = batch_witness(&mut pre, &out, &d.domain(), d.vkey.0, l1::to_l2(poster), &cd);
        let proof = self.prover.prove(&witness, pih)?;
        let batch = mini_codec::spec_batch(rid, out.entries, d.proof_system, cd.into(), proof.into());
        let data = mini_codec::encode_post_and_verify_batch(&batch);

        // Final check: the real post (from the bound poster), then the users' txs, on a fresh fork.
        let envs: Vec<TxEnv> = u1_in.iter().map(|(u, _)| u.env.clone()).collect();
        let gas = match sim::final_check(&rpc, head, cid, d.eez, poster, &data, &envs)? {
            Ok(g) => g,
            Err(fail) => {
                eprintln!("[composer] final check failed: {fail:?}");
                let (mut l2_back, mut u1_back): (Vec<PendingL2>, Vec<PendingL1>) = (Vec::new(), Vec::new());
                match fail {
                    CheckFail::BlockGas(k) => {
                        l2_back = l2_in;
                        u1_back = u1_in.into_iter().map(|x| x.0).collect();
                        if k == 0 && l2_back.is_empty() && u1_back.len() == 1 {
                            let user = u1_back.remove(0);
                            sh.lock().unwrap().note(
                                user.hash,
                                json!({"status":"rejected",
                                "reason":"signed gas limit cannot fit after its post in one block"}),
                            );
                        } else {
                            // Even the first user might fit with a smaller post or without L2 txs.
                            self.next_limit = Some(if k == 0 && l2_back.is_empty() { 1 } else { k });
                        }
                    }
                    CheckFail::Skipped(k) => {
                        for (i, p) in l2_in.into_iter().enumerate() {
                            if i == k {
                                drop_l2(sh, &p, "would be skipped on L1 (L2TxSkipped in simulation)")
                            } else {
                                l2_back.push(p)
                            }
                        }
                        u1_back = u1_in.into_iter().map(|x| x.0).collect();
                    }
                    CheckFail::User(k, why) => {
                        for (i, (u, _)) in u1_in.into_iter().enumerate() {
                            if i == k {
                                sh.lock().unwrap().note(
                                    u.hash,
                                    json!({"status": "rejected", "reason": format!("reverts after the post: {why}")}),
                                );
                            } else {
                                u1_back.push(u)
                            }
                        }
                        l2_back = l2_in;
                    }
                    CheckFail::Post(why) => {
                        let why = format!("post reverts in simulation: {why}");
                        for p in l2_in {
                            retry_or_drop_l2(sh, p, &why, None)
                        }
                        for (u, _) in u1_in {
                            retry_or_drop_l1(sh, u, &why, None)
                        }
                    }
                }
                l2_back.extend(keep);
                u1_back.extend(later);
                requeue(sh, l2_back, u1_back);
                return Ok(());
            }
        };

        if let Some(hook) = &self.pre_submit_hook {
            let st = std::process::Command::new("sh").arg("-c").arg(hook).status();
            eprintln!("[composer] pre-submit hook: {st:?}");
        }

        // Submit.
        let gas_limit = (gas * 13 / 10 + 100_000).min(head.gas_limit.min(sim::TX_GAS_CAP));
        let raw = l1::post_tx(&rpc, &self.poster, &d, head, data, gas_limit)?;
        let send_head = if !u1_in.is_empty() && matches!(self.submit, Submit::Relay(_)) {
            rpc.block_number()?
        } else {
            head.number
        };
        requeue(sh, keep, later);
        let post = keccak256(&raw);
        // From here on the batch is in flight whatever the submission calls answer (a lost reply
        // does not mean the post did not land): `settle` decides from L1 only.
        let deadline = if u1_in.is_empty() {
            if let Err(e) = rpc.send_raw(&raw) {
                eprintln!("[composer] sending post {post}: {e:#} (settling from L1)");
            }
            head.number + 20
        } else {
            let mut raws = vec![raw];
            raws.extend(u1_in.iter().map(|(u, _)| u.raw.clone()));
            match &self.submit {
                Submit::Anvil => {
                    if let Err(e) = anvil_bundle(&rpc, &raws) {
                        eprintln!("[composer] anvil bundle {post}: {e:#} (settling from L1)");
                    }
                    head.number + 3
                }
                Submit::Relay(relay) => {
                    let target = send_head + BUNDLE_SLACK;
                    // Like rollup0: whatever the relay answers, L1 decides (by `target`).
                    match relay.raw(&bundle_request(&raws, target)) {
                        Ok(r) if r.get("error").is_some() => {
                            eprintln!("[composer] relay rejected target {target}: {}", r["error"])
                        }
                        Ok(r) => eprintln!("[composer] eth_sendBundle(target {target}) -> {r}"),
                        Err(e) => eprintln!("[composer] eth_sendBundle(target {target}) failed: {e:#}"),
                    }
                    target + 1
                }
            }
        };
        eprintln!(
            "[composer] posted {post}: {} L2 txs, {} L1 txs ({} entries), sim gas {gas}",
            l2_in.len(),
            u1_in.len(),
            batch.entries.len()
        );
        {
            let mut s = sh.lock().unwrap();
            s.inflight = Some(post);
            for p in &l2_in {
                s.note(p.hash, json!({"status": "pending", "l1Tx": post}));
            }
            for (u, _) in &u1_in {
                s.note(u.hash, json!({"status": "pending", "post": post}));
            }
        }
        self.inflight = Some(InFlight { post, l2: l2_in, l1: u1_in, deadline });
        Ok(())
    }

    /// Decides the in-flight batch from L1 only.
    fn settle(&mut self, f: &Follower, sh: &Mutex<Shared>) -> Result<()> {
        if self.head_seen.0 != f.height {
            self.head_seen = (f.height, Instant::now());
        }
        let fl = self.inflight.as_ref().unwrap();
        if anvil_stalled(&self.submit, f.height, fl.deadline, self.head_seen.1) {
            let n = fl.deadline + 1 - f.height;
            eprintln!(
                "[composer] Anvil made no block for {ANVIL_IDLE:?} with post {} in flight: automine on, mining {n} blocks",
                fl.post
            );
            let _ = self.rpc.call("evm_setAutomine", json!([true]));
            let _ = self.rpc.call("anvil_mine", json!([format!("0x{n:x}")]));
            self.head_seen.1 = Instant::now(); // an RPC failure here: try again after another idle period
        }
        let receipt = self.rpc.receipt(fl.post)?;
        let block = receipt.as_ref().and_then(|r| as_u64(&r["blockNumber"]).ok());
        let verdict = match (f.outcomes.get(&fl.post), &receipt) {
            (Some(o), Some(r)) if l1::as_b256(&r["blockHash"])? == o.block_hash => Ok(o),
            (Some(_), _) => return Ok(()), // a reorg during settlement: sync again first
            (None, Some(r)) if r["status"] == "0x0" => Err(format!("post {} reverted on L1", fl.post)),
            (None, Some(_)) => return Ok(()), // landed; the follower will see it
            (None, None) if f.height > fl.deadline => {
                Err(format!("post {} not included by L1 block {}", fl.post, fl.deadline))
            }
            (None, None) => return Ok(()),
        };
        // every L1 read before `take()`: an RPC error here retries the whole settle next tick
        let user_receipts = fl.l1.iter().map(|(u, _)| self.rpc.receipt(u.hash)).collect::<Result<Vec<_>>>()?;
        if let Ok(outcome) = &verdict {
            for ((user, _), receipt) in fl.l1.iter().zip(&user_receipts) {
                if outcome.consumers.contains(&Some(user.hash)) {
                    // A surviving ExecutionConsumed proves this user succeeded in the post's
                    // block. A lagging RPC may still return null, or a stale receipt after a
                    // reorg. Keep the whole bundle in flight until the views agree.
                    ensure!(
                        receipt.as_ref().is_some_and(|r| {
                            r["status"] == "0x1"
                                && l1::as_b256(&r["blockHash"]).ok() == Some(outcome.block_hash)
                                && as_u64(&r["blockNumber"]).ok() == block
                        }),
                        "waiting for L1 receipt matching consumption by {}",
                        user.hash
                    );
                }
            }
        }
        let fl = self.inflight.take().unwrap();
        sh.lock().unwrap().inflight = None;
        let post = fl.post;
        match verdict {
            Ok(outcome) => {
                let mut consumers = outcome.consumers.iter().copied();
                for (i, p) in fl.l2.into_iter().enumerate() {
                    if !outcome.effective[i] {
                        retry_or_drop_l2(sh, p, "entry did not take effect on L1", Some((post, block)));
                    }
                }
                for ((u, calls), r) in fl.l1.into_iter().zip(user_receipts) {
                    let actual: Vec<_> = consumers.by_ref().take(calls.len()).collect();
                    settle_user(sh, u, calls, post, r, None, &actual);
                }
            }
            Err(why) => {
                eprintln!("[composer] {why}");
                for p in fl.l2 {
                    retry_or_drop_l2(sh, p, &why, Some((post, block)));
                }
                for ((u, calls), r) in fl.l1.into_iter().zip(user_receipts) {
                    settle_user(sh, u, calls, post, r, Some(why.clone()), &[]);
                }
            }
        }
        Ok(())
    }
}

fn settle_user(
    sh: &Mutex<Shared>,
    u: PendingL1,
    calls: Vec<Discovered>,
    post: B256,
    receipt: Option<Value>,
    why: Option<String>,
    consumers: &[Option<B256>],
) {
    let calls: Vec<Value> = calls
        .iter()
        .enumerate()
        .map(|(i,c)| json!({"consumed": consumers.get(i) == Some(&Some(u.hash)),
                         "consumer": consumers.get(i).copied().flatten(), "source": c.source, "target": to_l1(c.target), "data": hex::encode_prefixed(&c.data),
                         "success": c.success, "returnData": hex::encode_prefixed(&c.return_data)}))
        .collect();
    match receipt {
        Some(r) => {
            let ok = r["status"] == "0x1";
            sh.lock().unwrap().note(
                u.hash,
                json!({"status": if ok { "included" } else { "dropped" }, "l1Tx": u.hash, "l1Block": r["blockNumber"],
                       "blockHash": r["blockHash"], "post": post, "calls": calls, "reason": if ok { Value::Null } else { "reverted on L1".into() }}),
            );
        }
        None => retry_or_drop_l1(sh, u, why.as_deref().unwrap_or("not included on L1"), Some((post, None))),
    }
}

fn requeue(sh: &Mutex<Shared>, l2: Vec<PendingL2>, l1: Vec<PendingL1>) {
    let mut s = sh.lock().unwrap();
    let rest = std::mem::take(&mut s.l2);
    s.l2 = l2.into_iter().chain(rest).collect();
    let rest = std::mem::take(&mut s.l1);
    s.l1 = l1.into_iter().chain(rest).collect();
}

fn drop_l2(sh: &Mutex<Shared>, p: &PendingL2, why: &str) {
    let mut s = sh.lock().unwrap();
    if s.included(&p.hash) {
        return;
    }
    eprintln!("[composer] dropping L2 tx {}: {why}", p.hash);
    s.note(p.hash, json!({"status": "dropped", "reason": why}));
}

fn attempt(sh: &mut Shared, hash: B256, why: &str, at: Option<(B256, Option<u64>)>) {
    let r = sh.receipts.entry(hash).or_insert_with(|| json!({}));
    let (tx, block) = at.map_or((Value::Null, Value::Null), |(t, b)| (json!(t), json!(b)));
    let item = json!({"l1Tx": tx, "l1Block": block, "reason": why});
    match r.get_mut("failedAttempts").and_then(Value::as_array_mut) {
        Some(a) => a.push(item),
        None => r["failedAttempts"] = json!([item]),
    }
}

/// One retry with a fresh simulation, then dropped.
fn retry_or_drop_l2(sh: &Mutex<Shared>, mut p: PendingL2, why: &str, at: Option<(B256, Option<u64>)>) {
    let mut s = sh.lock().unwrap();
    if s.included(&p.hash) {
        return;
    }
    attempt(&mut s, p.hash, why, at);
    p.attempts += 1;
    if p.attempts < 2 {
        s.note(p.hash, json!({"status": "pending", "reason": format!("retrying: {why}")}));
        let at = s.l2.iter().take_while(|x| x.attempts > 0).count();
        s.l2.insert(at, p);
    } else {
        s.note(p.hash, json!({"status": "dropped", "reason": why}));
    }
}

fn retry_or_drop_l1(sh: &Mutex<Shared>, mut u: PendingL1, why: &str, at: Option<(B256, Option<u64>)>) {
    let mut s = sh.lock().unwrap();
    if s.included(&u.hash) {
        return;
    }
    attempt(&mut s, u.hash, why, at);
    u.attempts += 1;
    if u.attempts < 2 {
        s.note(u.hash, json!({"status": "pending", "reason": format!("retrying: {why}")}));
        let at = s.l1.iter().take_while(|x| x.attempts > 0).count();
        s.l1.insert(at, u);
    } else {
        s.note(u.hash, json!({"status": "dropped", "reason": why}));
    }
}

// ------------------------------------------------------------------ main loop

/// Follows L1 forever; with a composer, also sequences. Exits on a derivation mismatch.
pub fn run(rpc: Rpc, d: Arc<Deployment>, sh: Arc<Mutex<Shared>>, mut composer: Option<Composer>) -> Result<()> {
    let mut f = Follower::new(rpc, d)?;
    loop {
        match f.sync() {
            Ok(update) => sh.lock().unwrap().publish(&f, update),
            Err(e) if e.downcast_ref::<crate::follower::Fatal>().is_some() => {
                return Err(e.context("derivation failed"));
            }
            Err(e) => {
                eprintln!("[follower] L1 RPC error (retrying): {e:#}");
                std::thread::sleep(Duration::from_millis(400));
                continue;
            }
        }
        if let Some(c) = composer.as_mut()
            && let Err(e) = c.tick(&f, &sh)
        {
            eprintln!("[composer] {e:#}");
        }
        std::thread::sleep(Duration::from_millis(400));
    }
}

/// `keccak256(tx.encode())`, the L2 tx hash.
pub fn l2_hash(tx: &Tx) -> B256 {
    keccak256(tx.encode())
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloy_primitives::Address;

    #[test]
    fn retries_keep_arrival_order_ahead_of_fresh_items() {
        let signer = mini_stf::crypto::signing::Signer::from_seed(&[1; 32]);
        let p = |n: u64| {
            let tx = signer.sign(&Default::default(), Default::default(), mini_stf::TxBody { nonce: n, ops: vec![] });
            PendingL2 { hash: l2_hash(&tx), tx, attempts: 0 }
        };
        let sh = Mutex::new(Shared::default());
        sh.lock().unwrap().l2.push(p(9)); // a fresh, never-attempted tx
        for n in [0, 1, 2] {
            retry_or_drop_l2(&sh, p(n), "post reverted", None);
        }
        let order: Vec<u64> = sh.lock().unwrap().l2.iter().map(|x| x.tx.body.nonce).collect();
        assert_eq!(order, vec![0, 1, 2, 9]);
        // the second failure drops
        let again = sh.lock().unwrap().l2.remove(0);
        retry_or_drop_l2(&sh, again, "post reverted", None);
        let s = sh.lock().unwrap();
        assert_eq!(s.receipts[&p(0).hash]["status"], "dropped");
        assert_eq!(s.receipts[&p(0).hash]["failedAttempts"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn a_follower_confirmed_tx_is_never_retried_or_dropped() {
        let signer = mini_stf::crypto::signing::Signer::from_seed(&[1; 32]);
        let tx = signer.sign(&Default::default(), Default::default(), mini_stf::TxBody { nonce: 0, ops: vec![] });
        let p = PendingL2 { hash: l2_hash(&tx), tx, attempts: 0 };
        let sh = Mutex::new(Shared::default());
        sh.lock().unwrap().note(p.hash, json!({"status": "included", "l1Block": 7}));
        retry_or_drop_l2(&sh, p.clone(), "a later post reverted", None);
        drop_l2(&sh, &p, "BadNonce");
        let s = sh.lock().unwrap();
        assert_eq!(s.receipts[&p.hash]["status"], "included");
        assert!(s.receipts[&p.hash].get("failedAttempts").is_none() && s.l2.is_empty());
    }

    /// The recorder's witness always suffices: random batches (L2 txs with L1 results, mints,
    /// burns, transfers, reads, failing calls) on a state with many unrelated keys prove through
    /// the ECDSA prover's own guest re-run; dropping any one touched key's path makes it fail.
    #[test]
    fn recorded_witness_suffices_for_the_prover() {
        use mini_stf::{
            Address as L2, BRIDGE, LEDGER, Op, TxBody, U256 as U, Value as V, abi::call_addr_addr_u256 as c3,
        };
        let dom = mini_stf::Domain { chain_id: 10200, registry: L2([3; 20]), rollup_id: 5 };
        let (vault, tok) = (L2([0x7a; 20]), L2([0xaa; 20]));
        let signers: Vec<_> = (1u8..=3).map(|i| mini_stf::crypto::signing::Signer::from_seed(&[i; 32])).collect();
        let mut full = mini_stf::State::new(mini_stf::Config { vault_l1: vault });
        for i in 0..500u32 {
            let mut a = [0x10u8; 20];
            a[16..].copy_from_slice(&i.to_be_bytes());
            assert!(full.mint(tok, L2(a), U::from(i)).unwrap());
        }
        for s in &signers {
            assert!(full.mint(tok, s.address(), U::from(1000)).unwrap());
        }
        let key = SigningKey::from_slice(&[7u8; 32]).unwrap();
        let poster = L2([0x50; 20]);
        let mut rng = 0x1234_5678_9abc_def0u64;
        let mut next = |n: u64| {
            rng ^= rng << 13;
            rng ^= rng >> 7;
            rng ^= rng << 17;
            rng % n
        };
        for round in 0..20 {
            let mut start = full.clone();
            start.touched = Some(Default::default());
            let mut b = BatchBuilder::new(start, dom);
            for (i, s) in signers.iter().enumerate().take(next(4) as usize) {
                let nonce = b.state().nonce(s.address()).unwrap();
                let to = L2([next(250) as u8; 20]);
                let ops = match next(3) {
                    0 => vec![Op::Transfer { token: tok, to, amount: V::Literal(U::from(next(5))) }],
                    1 => vec![Op::BridgeOut {
                        token: tok,
                        amount: V::Literal(U::from(1)),
                        dest: mini_stf::Dest::OwnProxy,
                    }],
                    _ => vec![Op::BridgeIn { token: tok, amount: V::Literal(U::from(2)) }],
                };
                let tx = s.sign(&dom, vault, TxBody { nonce, ops });
                let ok = |r: &[u8]| mini_stf::L1CallResult { success: true, return_data: r.to_vec() };
                let results = match b.try_tx(&tx, &[]).unwrap() {
                    TxOutcome::NeedL1Result(c) => vec![ok(&c.data[68..100])],
                    _ => vec![],
                };
                b.push_tx(tx, results).unwrap_or_else(|e| panic!("round {round} tx {i}: {e}"));
            }
            for _ in 0..next(6) {
                let who = L2([next(250) as u8; 20]);
                let (src, target, data) = match next(5) {
                    0 => (vault, BRIDGE, c3("mint(address,address,uint256)", tok, who, U::from(3))),
                    1 => (vault, BRIDGE, c3("burn(address,address,uint256)", tok, who, U::from(1))),
                    2 => (who, LEDGER, c3("transfer(address,address,uint256)", tok, signers[0].address(), U::from(1))),
                    3 => (who, BRIDGE, c3("mint(address,address,uint256)", tok, who, U::from(1))), // unauthorized
                    _ => {
                        let mut d = mini_stf::abi::selector("balanceOf(address,address)").to_vec();
                        d.extend(mini_stf::abi::word_address(tok));
                        d.extend(mini_stf::abi::word_address(who));
                        (who, LEDGER, d)
                    }
                };
                b.push_l1_call(src, target, data);
            }
            let (cd, out) = b.finish();
            let pih = mini_core::public_inputs_hash(5, &out.entries, &cd, B256::from([9; 32]), poster);
            let w = batch_witness(&mut full, &out, &dom, [9; 32], poster, &cd);
            assert!(EcdsaProver(key.clone()).prove(&w, pih).is_ok(), "round {round}");
            let keys: Vec<_> = out.post_state.touched.iter().flatten().copied().collect();
            assert!(full.witness(&keys).trie.encode().len() < full.trie.encode().len() / 2, "witness is partial");
            // drop one touched key: the prover's guest re-run must refuse to sign
            if let Some((&k, rest)) = keys.split_first() {
                let partial = full.witness(rest);
                if partial.trie.get(k).is_err() {
                    let w = mini_core::encode_witness(&dom, [9; 32], poster, &partial, &cd);
                    let e = EcdsaProver(key.clone()).prove(&w, pih).unwrap_err();
                    assert!(format!("{e}").contains("MissingWitness"), "{e}");
                }
            }
            full = out.post_state;
            full.touched = None;
        }
    }

    /// adversarial.sh 11/21: a post that never reached an automining Anvil must not wait forever for
    /// a deadline block nobody mines.
    #[test]
    fn anvil_stall_detection() {
        let old = Instant::now() - ANVIL_IDLE;
        assert!(anvil_stalled(&Submit::Anvil, 100, 120, old));
        assert!(anvil_stalled(&Submit::Anvil, 120, 120, old)); // the deadline block itself is not past it
        assert!(!anvil_stalled(&Submit::Anvil, 121, 120, old)); // past the deadline: settle decides
        assert!(!anvil_stalled(&Submit::Anvil, 100, 120, Instant::now())); // L1 just moved
        assert!(!anvil_stalled(&Submit::Relay(Rpc::new("x")), 100, 120, old)); // a live chain makes its own blocks
    }

    #[test]
    fn bundle_request_format() {
        let r = bundle_request(&[vec![0xaa, 0x00], vec![0xbb, 0x11]], 0x1745e4a);
        assert_eq!(
            r,
            json!({"id":1, "jsonrpc":"2.0", "method":"eth_sendBundle","params":[{
                "blockNumber":"0x1745e4a", "txs":["0xaa00","0xbb11"],
                "revertingTxHashes":[keccak256([0xbb,0x11])]
            }]})
        );
    }

    #[test]
    fn ecdsa_proof_layout_and_recovery() {
        let key = SigningKey::from_slice(&[7u8; 32]).unwrap();
        let st = l1::genesis(Address::repeat_byte(1));
        let cd = mini_core::encode_inputs(&[]);
        let dom = mini_stf::Domain { chain_id: 10200, registry: mini_stf::Address([3; 20]), rollup_id: 5 };
        let w = mini_core::encode_witness(&dom, [9; 32], mini_stf::Address([4; 20]), &st, &cd);
        let pih = B256::from(mini_core::prove(&w).unwrap());
        let p = EcdsaProver(key.clone()).prove(&w, pih).unwrap();
        assert_eq!(p.len(), 65);
        assert!(p[64] == 27 || p[64] == 28);
        let sig = k256::ecdsa::Signature::from_slice(&p[..64]).unwrap();
        let rid = k256::ecdsa::RecoveryId::from_byte(p[64] - 27).unwrap();
        let vk = k256::ecdsa::VerifyingKey::recover_from_prehash(pih.as_slice(), &sig, rid).unwrap();
        assert_eq!(&vk, key.verifying_key());
        // a wrong hash is refused before signing
        assert!(EcdsaProver(key).prove(&w, B256::ZERO).is_err());
    }
}
