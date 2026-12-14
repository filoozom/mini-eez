//! State derivation from L1 (the source of truth).
//!
//! Finding posts: one `eth_getLogs` per range of blocks on the EEZ address for `BatchPosted`
//! and `ExecutionConsumed`. A `BatchPosted` whose `rollupIds` contains ours gives the post tx
//! hash. Recover the post from the direct transaction or the configured gateway’s receipt event.
//! What took effect comes from that receipt (`L2TxSkipped`) and the same block's
//! `ExecutionConsumed` logs, in log order up to the next post for the rollup.
//! `mini_core::replay` yields each intermediate state. The final state of the block must
//! equal `EEZ.rollups(rid).root` at that block.
//!
//! Reorgs: we follow `latest`; if the hash of the last processed block changes, everything is
//! re-derived from the registration block.

use crate::l1::{Deployment, Head, Rpc, as_addr, as_b256, as_bytes, as_u64, qty, root_of};
use alloy_primitives::{B256, keccak256};
use anyhow::{Context, Result, bail, ensure};
use mini_codec::{ExecutionEntry, SolCall, rollupsCall};
use mini_core::Input;
use mini_stf::State;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

// Match the browser's Chiado log window. Smaller windows multiply the block-hash
// and root reads even across empty history and exhaust the public RPC budget.
const CHUNK: u64 = 5_000;

/// What L1 did with one post.
pub struct Outcome {
    pub effective: Vec<bool>,
    pub block_hash: B256,
    /// Deferred queue index → actual L1 consumer. A successful outer tx can catch a revert.
    pub consumers: Vec<Option<B256>>,
}

#[derive(Default)]
pub struct SyncResult {
    pub reorg: bool,
    pub receipts: Vec<(B256, Value)>,
}

pub struct Follower {
    rpc: Rpc,
    d: Arc<Deployment>,
    pub state: State,
    /// Last processed L1 block and its hash.
    pub height: u64,
    hash: Option<B256>,
    /// Post tx hash → outcome (used by the composer to settle its in-flight batch).
    pub outcomes: HashMap<B256, Outcome>,
}

impl Follower {
    pub fn new(rpc: Rpc, d: Arc<Deployment>) -> Result<Self> {
        let state = d.genesis();
        ensure!(
            root_of(&state) == d.initial_root,
            "genesis root {} != deployments.json initialRoot {}",
            root_of(&state),
            d.initial_root
        );
        let height = d.registration_block.saturating_sub(1);
        Ok(Follower { rpc, d, state, height, hash: None, outcomes: HashMap::new() })
    }

    pub fn block_hash(&self) -> Result<B256> {
        self.hash.context("follower has not synced")
    }

    pub fn at_head(&self, head: &Head) -> bool {
        self.height == head.number && self.hash == Some(head.hash)
    }

    pub fn sync(&mut self) -> Result<SyncResult> {
        self.derive(None)
    }

    /// Stage state, outcomes and receipts together. A failed RPC late in a range must not
    /// advance the cursor past receipts that the caller has never received.
    pub fn derive(&mut self, reports: Option<&mut crate::explain::Reports>) -> Result<SyncResult> {
        let head = self.rpc.block_number()?;
        ensure!(head >= self.d.registration_block, "L1 head precedes rollup registration");
        let reorg = match self.hash {
            Some(h) => head < self.height || self.rpc.block_hash(self.height)? != h,
            None => false,
        };
        if !reorg && self.height == head && self.hash.is_some() {
            return Ok(SyncResult::default());
        }
        let mut next = if reorg {
            eprintln!("[follower] reorg below {}: replaying from registration", self.height);
            Self::new(self.rpc.clone(), self.d.clone())?
        } else {
            Self {
                rpc: self.rpc.clone(),
                d: self.d.clone(),
                state: self.state.clone(),
                height: self.height,
                hash: self.hash,
                outcomes: HashMap::new(),
            }
        };
        let receipts = next.advance(head, reports)?;
        if !reorg {
            self.outcomes.extend(next.outcomes);
        } else {
            self.outcomes = next.outcomes;
        }
        (self.state, self.height, self.hash) = (next.state, next.height, next.hash);
        Ok(SyncResult { reorg, receipts })
    }

    fn advance(&mut self, head: u64, mut reports: Option<&mut crate::explain::Reports>) -> Result<Vec<(B256, Value)>> {
        let mut receipts = Vec::new();
        while self.height < head {
            let (from, to) = (self.height + 1, head.min(self.height + CHUNK));
            // read before the logs: a reorg after this point is caught by the next sync
            let to_hash = self.rpc.block_hash(to)?;
            if let Some(h) = self.hash {
                ensure!(self.rpc.block_hash(self.height)? == h, "reorg at range boundary");
            }
            let topics = [mini_codec::BATCH_POSTED_TOPIC, mini_codec::EXECUTION_CONSUMED_TOPIC];
            let logs = self.rpc.call(
                "eth_getLogs",
                json!([{"address": self.d.eez, "fromBlock": qty(from), "toBlock": qty(to), "topics": [topics]}]),
            )?;
            let mut by_block: BTreeMap<u64, Vec<Value>> = BTreeMap::new();
            for l in logs.as_array().context("eth_getLogs: expected an array")? {
                let n = as_u64(&l["blockNumber"])?;
                ensure!((from..=to).contains(&n) && as_addr(&l["address"])? == self.d.eez, "unrelated log");
                by_block.entry(n).or_default().push(l.clone());
            }
            for (n, logs) in by_block {
                if let Err(e) = self.block(n, &logs, &mut receipts, reports.as_deref_mut()) {
                    // A change of branch during replay can also look like a bad pre-state.
                    if e.is::<Fatal>() {
                        ensure!(self.rpc.block_hash(to)? == to_hash, "reorg during replay");
                    }
                    return Err(e.context(format!("deriving L1 block {n}")));
                }
            }
            ensure!(self.rpc.block_hash(to)? == to_hash, "reorg during log scan");
            // Even a completely missing BatchPosted log must not leave the follower silently
            // serving an old root. Check the end of empty ranges as well as individual posts.
            if self.hash != Some(to_hash) {
                let expected = l1_root_at(&self.rpc, &self.d, json!({"blockHash": to_hash}))?;
                if root_of(&self.state) != expected {
                    return Err(fatal(format!("derived root {} != L1 root {expected} at {to}", root_of(&self.state))));
                }
            }
            self.height = to;
            self.hash = Some(to_hash);
        }
        Ok(receipts)
    }

    fn block(
        &mut self,
        n: u64,
        logs: &[Value],
        receipts: &mut Vec<(B256, Value)>,
        reports: Option<&mut crate::explain::Reports>,
    ) -> Result<()> {
        let rid = self.d.rollup_id;
        let posts = block_posts(rid, logs)?;
        if posts.is_empty() {
            return Ok(());
        }
        // Everything below is read at this exact block (the logs' block hash), so a reorg in the
        // middle of the derivation is a transient error, never a false "root mismatch".
        let bh = as_b256(&logs[0]["blockHash"])?;
        if logs.iter().any(|l| as_b256(&l["blockHash"]).ok() != Some(bh)) {
            bail!("block {n}: logs from different block hashes (reorg in progress)");
        }
        let mut reports = reports;
        for window in posts {
            self.post(n, bh, window, receipts, reports.as_deref_mut())?;
        }
        // eth_call at a block hash sees only its final root. Each gateway's own
        // event and the next post's pre-root check the intermediate states.
        let on_l1 = l1_root_at(&self.rpc, &self.d, json!({"blockHash": bh}))?;
        let derived = root_of(&self.state);
        if derived != on_l1 {
            return Err(fatal(format!("derived root {derived} != L1 root {on_l1} after block {n}")));
        }
        self.height = n;
        self.hash = Some(bh);
        Ok(())
    }

    fn post(
        &mut self,
        n: u64,
        bh: B256,
        window: PostWindow,
        receipts: &mut Vec<(B256, Value)>,
        reports: Option<&mut crate::explain::Reports>,
    ) -> Result<()> {
        let rid = self.d.rollup_id;
        let PostWindow { post, index, input, start, end, consumed } = window;
        let tx = self.rpc.call("eth_getTransactionByHash", json!([post]))?;
        ensure!(as_b256(&tx["blockHash"])? == bh, "post moved during sync");
        let receipt = self.rpc.receipt(post)?.context("post receipt missing")?;
        if as_b256(&receipt["blockHash"])? != bh {
            bail!("post {post}: receipt block hash differs from the logs' (reorg in progress)");
        }
        ensure!(as_u64(&receipt["status"])? == 1, "post log belongs to failed transaction");
        let mut via = None;
        let mut gateway_log = None;
        let mut program_log = None;
        let mut skipped = BTreeSet::new();
        let mut seen_post = false;
        for l in receipt["logs"].as_array().context("post logs missing")? {
            let position = as_u64(&l["logIndex"])?;
            if position < start || position >= end {
                continue;
            }
            let (topics, data) = log_parts(l)?;
            let address = as_addr(&l["address"])?;
            if position == index {
                ensure!(
                    address == self.d.eez
                        && topics.first() == Some(&mini_codec::BATCH_POSTED_TOPIC)
                        && mini_codec::decode_batch_posted(&topics, &data).map_err(cdc)?.sharedPublicInput == input,
                    "inconsistent BatchPosted receipt"
                );
                seen_post = true;
            }
            // Skips occur during posting, before BatchPosted. The gateway and
            // program events close the post, after all deferred calls.
            if position < index {
                if address == self.d.eez && topics.first() == Some(&mini_codec::L2TX_SKIPPED_TOPIC) {
                    skipped.insert(usize::try_from(
                        mini_codec::decode_l2tx_skipped(&topics, &data).map_err(cdc)?.entryIndex,
                    )?);
                }
                continue;
            }
            if self.d.is_gateway(address) && topics.first() == Some(&mini_codec::BROWSER_BATCH_TOPIC) {
                ensure!(via.is_none(), "multiple gateway posts for this rollup");
                gateway_log = Some(l);
                via = Some((address, mini_codec::decode_browser_batch(&topics, &data).map_err(cdc)?));
            }
            if crate::program::factory(&self.d, address) {
                use mini_codec::{FunctionExecuted, ProgramExecuted, SolEvent};
                if matches!(topics.first(), Some(t) if *t == ProgramExecuted::SIGNATURE_HASH || *t == FunctionExecuted::SIGNATURE_HASH)
                {
                    ensure!(program_log.replace(l).is_none(), "duplicate factory event");
                }
            }
        }
        ensure!(seen_post, "missing BatchPosted in receipt");
        let (poster, bytes) = if let Some((address, event)) = &via {
            (*address, event.post.to_vec())
        } else if as_addr(&tx["to"]).ok() == Some(self.d.eez) {
            (as_addr(&tx["from"])?, as_bytes(&tx["input"])?)
        } else {
            return Err(fatal(format!("post {post} is neither a direct EEZ call nor a configured gateway post")));
        };
        let batch =
            mini_codec::decode_post_and_verify_batch(&bytes).map_err(|e| fatal(format!("post calldata: {e}")))?;
        let cd = &batch.callData;
        let dom = self.d.domain();
        let out = mini_core::execute_batch(&self.state, &dom, cd).map_err(|e| fatal(format!("batch callData: {e}")))?;
        if out.entries != batch.entries {
            return Err(fatal("posted entries do not match the batch callData".into()));
        }
        let imm = out.immediate_count;
        let expected = mini_codec::spec_batch(
            rid,
            out.entries,
            self.d.proof_system,
            cd.clone(),
            batch.proofs.first().cloned().unwrap_or_default(),
        );
        if batch != expected
            || skipped.iter().any(|&i| i >= imm)
            || mini_codec::batch_shared_public_input(&batch, &[], &[&[]], poster) != input
        {
            return Err(fatal("post does not match mini batch layout".into()));
        }
        let effective = effective_flags(&batch.entries, imm, &skipped, &consumed.keys().copied().collect());
        let consumers: Vec<_> = batch.entries[imm..]
            .iter()
            .enumerate()
            .map(|(i, e)| consumed.get(&(e.proxyEntryHash, i as u64)).copied())
            .collect();
        if consumers.iter().flatten().count() != consumed.len() {
            return Err(fatal("unmatched deferred consumption".into()));
        }
        let state = mini_core::replay(&self.state, &dom, cd, &effective).map_err(|e| fatal(format!("replay: {e}")))?;

        let settled = root_of(&state);
        if let Some((_, event)) = &via {
            ensure!(event.settledRoot == settled, "gateway root differs from replay");
            ensure!(
                effective.iter().all(|ok| *ok) && consumers.iter().all(|tx| *tx == Some(post)),
                "incomplete gateway batch"
            );
        }
        if let Some(reports) = reports {
            let (mut report, witness) =
                crate::explain::posted(&self.state, &self.d, poster, &batch, &effective, &consumers)?;
            if let Some((_, event)) = &via {
                report["wallet"] = json!(event.wallet);
                if crate::program::factory(&self.d, poster) {
                    crate::program::annotate(
                        &self.d,
                        gateway_log.context("missing gateway event")?,
                        program_log.context("missing program event")?,
                        event.wallet,
                        cd,
                        &mut report,
                    )?;
                }
            }
            report["block"] = json!(n);
            report["blockHash"] = json!(bh);
            report["post"] = json!(post);
            report["gasUsed"] = json!(as_u64(&receipt["gasUsed"])?);
            report["settledRoot"] = json!(settled);
            report["postLog"] = json!(index);
            report["supply"] = crate::explain::supply_changes(&self.d, &self.state, &state)?;
            report["balances"] = crate::explain::account_balances(cd, &self.state, &state)?;
            reports.push(report, witness);
        }

        for (i, input) in mini_core::decode_inputs(cd).map_err(|e| anyhow::anyhow!("{e}"))?.into_iter().enumerate() {
            if let (Input::L2Tx { tx, results }, true) = (input, effective[i]) {
                let results: Vec<Value> = results
                    .iter()
                    .map(|r| json!({"success": r.success, "returnData": alloy_primitives::hex::encode_prefixed(&r.return_data)}))
                    .collect();
                receipts.push((
                    keccak256(tx.encode()),
                    json!({"status": "included", "l1Tx": post, "l1Block": n, "blockHash": bh, "results": results}),
                ));
            }
        }
        eprintln!(
            "[follower] block {n}: batch {post} ({} entries, effective {:?}) root {settled}",
            effective.len(),
            effective
        );
        // derive() publishes the staged follower only after the whole sync succeeds.
        self.state = state;
        let outcome = self.outcomes.entry(post).or_insert_with(|| Outcome {
            effective: Vec::new(),
            block_hash: bh,
            consumers: Vec::new(),
        });
        outcome.effective.extend(effective);
        outcome.consumers.extend(consumers);
        Ok(())
    }
}

/// A derivation invariant failed (as opposed to a transient RPC error): the node must stop.
#[derive(Debug)]
pub struct Fatal(pub String);
impl std::fmt::Display for Fatal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Fatal {}

fn fatal(msg: String) -> anyhow::Error {
    anyhow::Error::new(Fatal(msg))
}

fn cdc(e: mini_codec::CodecError) -> anyhow::Error {
    anyhow::anyhow!("{e}")
}

fn log_parts(l: &Value) -> Result<(Vec<B256>, Vec<u8>)> {
    let topics = l["topics"].as_array().cloned().unwrap_or_default();
    let topics = topics.iter().map(as_b256).collect::<Result<Vec<_>>>()?;
    Ok((topics, as_bytes(&l["data"])?))
}

// EEZ replaces a rollup's queue on every post, even within one block. The same
// (call hash, queue index) may therefore occur in several different batches.
struct PostWindow {
    post: B256,
    index: u64,
    input: B256,
    start: u64,
    end: u64,
    consumed: BTreeMap<(B256, u64), B256>,
}

fn block_posts(rid: u64, logs: &[Value]) -> Result<Vec<PostWindow>> {
    let mut ordered = BTreeMap::new();
    for log in logs {
        let index = as_u64(&log["logIndex"])?;
        ensure!(log["removed"] != true && ordered.insert(index, log).is_none(), "removed or duplicate log");
    }
    let mut posts: Vec<PostWindow> = Vec::new();
    for (index, log) in ordered {
        let (topics, data) = log_parts(log)?;
        if topics.first() == Some(&mini_codec::BATCH_POSTED_TOPIC) {
            let event = mini_codec::decode_batch_posted(&topics, &data).map_err(cdc)?;
            if event.rollupIds.contains(&rid) {
                let start = if let Some(previous) = posts.last_mut() {
                    previous.end = index;
                    previous.index + 1
                } else {
                    0
                };
                posts.push(PostWindow {
                    post: as_b256(&log["transactionHash"])?,
                    index,
                    input: event.sharedPublicInput,
                    start,
                    end: u64::MAX,
                    consumed: BTreeMap::new(),
                });
            }
        } else {
            let event = mini_codec::decode_execution_consumed(&topics, &data).map_err(cdc)?;
            if event.rollupId == rid {
                let window =
                    posts.last_mut().ok_or_else(|| fatal(format!("consumptions without a batch for rollup {rid}")))?;
                let key = (event.crossChainCallHash, u64::try_from(event.entryQueueIndex)?);
                if window.consumed.insert(key, as_b256(&log["transactionHash"])?).is_some() {
                    return Err(fatal("duplicate deferred consumption".into()));
                }
            }
        }
    }
    Ok(posts)
}

/// SPEC "L1 behaviour (codec)": immediate entry `k` took effect iff the post's receipt has no
/// `L2TxSkipped(k)`; deferred entry `j` (queue position `q = j - imm`) iff the block has an
/// `ExecutionConsumed(proxyEntryHash, rid, q)` after this post and before the next for this rollup.
pub fn effective_flags(
    entries: &[ExecutionEntry],
    imm: usize,
    skipped: &BTreeSet<usize>,
    consumed: &BTreeSet<(B256, u64)>,
) -> Vec<bool> {
    entries
        .iter()
        .enumerate()
        .map(
            |(i, e)| {
                if i < imm { !skipped.contains(&i) } else { consumed.contains(&(e.proxyEntryHash, (i - imm) as u64)) }
            },
        )
        .collect()
}

/// `EEZ.rollups(rid).root` at a block (EIP-1898 block parameter).
pub fn l1_root_at(rpc: &Rpc, d: &Deployment, block: Value) -> Result<B256> {
    let data = alloy_primitives::hex::encode_prefixed(rollupsCall { rollupId: d.rollup_id }.abi_encode());
    let ret = as_bytes(&rpc.call("eth_call", json!([{"to": d.eez, "data": data}, block]))?)?;
    if ret.len() < 64 {
        bail!("rollups() reply too short");
    }
    Ok(B256::from_slice(&ret[32..64]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloy_primitives::U256;
    use mini_codec::{Bytes, l1_call_entry, l2tx_entry};

    fn deferred(tag: u8) -> ExecutionEntry {
        let a = alloy_primitives::Address::repeat_byte(tag);
        l1_call_entry(5, B256::ZERO, B256::ZERO, a, a, &[tag], true, Bytes::new())
    }

    #[test]
    fn effective_entries_from_logs() {
        let imm = l2tx_entry(5, B256::ZERO, B256::ZERO, &[], &[]);
        let es = vec![imm.clone(), imm, deferred(1), deferred(2), deferred(3)];
        // entry 1 skipped; deferred queue positions 0 and 2 consumed, 1 not.
        let skipped = BTreeSet::from([1usize]);
        let consumed = BTreeSet::from([
            (es[2].proxyEntryHash, 0u64),
            (es[4].proxyEntryHash, 2u64),
            // a consumption of entry 3's hash at the wrong queue index does not count
            (es[3].proxyEntryHash, 7u64),
        ]);
        assert_eq!(effective_flags(&es, 2, &skipped, &consumed), vec![true, false, true, false, true]);
        assert_eq!(effective_flags(&es, 2, &BTreeSet::new(), &BTreeSet::new()), vec![true, true, false, false, false]);
    }

    #[test]
    fn log_parts_and_typed_decoders() {
        use mini_codec::SolEvent;
        let ev = mini_codec::ExecutionConsumed {
            crossChainCallHash: B256::repeat_byte(9),
            rollupId: 5,
            entryQueueIndex: U256::from(3),
        };
        let ld = ev.encode_log_data();
        let j = json!({
            "topics": ld.topics().iter().map(|t| t.to_string()).collect::<Vec<_>>(),
            "data": alloy_primitives::hex::encode_prefixed(&ld.data),
        });
        let (t, d) = log_parts(&j).unwrap();
        let c = mini_codec::decode_execution_consumed(&t, &d).unwrap();
        assert_eq!((c.crossChainCallHash, c.rollupId, c.entryQueueIndex), (B256::repeat_byte(9), 5, U256::from(3)));
        assert!(mini_codec::decode_batch_posted(&t, &d).is_err());
    }

    #[test]
    fn block_posts_follow_log_order_and_reset_queue_positions() {
        use mini_codec::SolEvent;
        let consumed = mini_codec::ExecutionConsumed {
            crossChainCallHash: B256::repeat_byte(7),
            rollupId: 5,
            entryQueueIndex: U256::ZERO,
        };
        let log = |index: u8, tx: u8, post: Option<u64>| {
            let event = match post {
                Some(rollup) => {
                    mini_codec::BatchPosted { sharedPublicInput: B256::repeat_byte(index), rollupIds: vec![rollup] }
                        .encode_log_data()
                }
                None => consumed.encode_log_data(),
            };
            json!({
                "topics": event.topics(), "data": event.data, "logIndex": format!("0x{index:x}"),
                "transactionHash": B256::repeat_byte(tx),
            })
        };
        // The middle post is unrelated. The last two batches share an L1 tx.
        let mut events = vec![
            log(3, 12, Some(5)),
            log(4, 10, Some(6)),
            log(6, 9, None),
            log(9, 8, Some(5)),
            log(10, 8, None),
            log(12, 8, Some(5)),
            log(13, 8, None),
        ];
        events.reverse();
        let posts = block_posts(5, &events).unwrap();
        assert_eq!(posts.len(), 3);
        let key = (consumed.crossChainCallHash, 0);
        assert_eq!(posts[0].post, B256::repeat_byte(12));
        assert_eq!(posts[0].consumed[&key], B256::repeat_byte(9));
        assert_eq!((posts[1].index, posts[1].end), (9, 12));
        assert_eq!(posts[1].consumed[&key], B256::repeat_byte(8));
        assert_eq!(posts[2].consumed[&key], B256::repeat_byte(8));
        assert!(block_posts(5, &[log(2, 1, None)]).is_err());
        events.push(log(14, 8, None));
        assert!(block_posts(5, &events).is_err());
    }
}
