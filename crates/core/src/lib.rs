//! `mini-core`: the eez-mini batch builder (SPEC §7), shared by the node and the Zisk guest.
//!
//! * [`encode_inputs`] / [`decode_inputs`]: the canonical batch `callData` (layout below).
//! * [`execute_batch`]: pre-state (full or witness) + `callData` → one EEZ `ExecutionEntry` per
//!   input, root chain, post-state.
//! * [`prove`]: the whole guest program, witness bytes → `publicInputsHash`.
//! * [`BatchBuilder`]: the sequencer's incremental version of [`execute_batch`].
//! * [`replay`]: the follower's state after only some entries took effect on L1.
//!
//! ```text
//! Batch   = 0x01 n:u32 Input*n                    all L2Tx inputs before all L1Call inputs
//! Input   = 0x00 len:u32 tx[len] k:u32 Result*k   L2Tx (tx = mini-stf Tx encoding)
//!         | 0x01 source:addr target:addr len:u32 data[len]   L1Call
//! Result  = success:u8 (0|1) len:u32 ret[len]
//!
//! Witness = 0x02 chain_id:u64 registry:addr rollup_id:u64 vkey[32] poster:addr
//!           vault_l1:addr len:u32 trie[len] len:u32 call_data[len]
//!                                    trie = mini-trie partial trie (paths the batch touches)
//! ```
//! Integers are big-endian; decoders reject trailing bytes, unknown tags/versions and
//! misordered inputs, so every value has exactly one encoding.

#![cfg_attr(not(test), no_std)]
#![forbid(unsafe_code)]

extern crate alloc;

#[cfg(test)]
mod tests;

use alloc::vec::Vec;
use mini_codec::{B256, Bytes, ExecutionEntry, OutCall};
use mini_stf::{
    Address, Config, DecodeError, Domain, L1CallRequest, L1CallResult, MissingNode, Reason, State,
    Trie, Tx, TxOutcome, apply_l1_call, apply_tx,
};

pub const BATCH_VERSION: u8 = 1;
pub const WITNESS_VERSION: u8 = 2;

/// One batch input (SPEC §7).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Input {
    /// A signed L2 transaction and the L1 results it was executed with (one per L1 call).
    L2Tx { tx: Tx, results: Vec<L1CallResult> },
    /// A call from L1 address `source` into the L2 module `target`.
    L1Call {
        source: Address,
        target: Address,
        data: Vec<u8>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BatchError {
    Decode(DecodeError),
    /// An `L2Tx` input after an `L1Call` input.
    Misordered,
    /// `apply_tx` returned `Invalid` for input `input`.
    InvalidTx {
        input: usize,
        reason: Reason,
    },
    /// Input `input` has fewer results than the transaction makes L1 calls.
    MissingResults {
        input: usize,
    },
    /// Input `input` touches a trie path the (partial) pre-state does not hold. Not an
    /// invalid batch: the witness is insufficient and nothing may be proven from it.
    MissingWitness {
        input: usize,
    },
    /// `replay`: `effective` has the wrong length.
    EffectiveLen,
    /// `replay`: input `input` is marked effective but could not have taken effect on L1
    /// (its `root_before` is not the live root, or it is a failing L1Call entry).
    NotEffectable {
        input: usize,
    },
}

impl From<DecodeError> for BatchError {
    fn from(e: DecodeError) -> Self {
        BatchError::Decode(e)
    }
}

impl core::fmt::Display for BatchError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        core::fmt::Debug::fmt(self, f)
    }
}

impl core::error::Error for BatchError {}

/// Result of executing a batch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BatchOutput {
    /// One entry per input, in input order.
    pub entries: Vec<ExecutionEntry>,
    /// `roots[0]` = pre-state root, `roots[i + 1]` = root after input `i`.
    pub roots: Vec<B256>,
    pub post_state: State,
    /// Number of `L2Tx` inputs = `immediateEntryCount`.
    pub immediate_count: usize,
}

// ---------------------------------------------------------------- execution

fn addr(a: Address) -> mini_codec::Address {
    mini_codec::Address::from(a.0)
}

fn root(state: &mut State) -> B256 {
    B256::from(state.root())
}

/// Applies input `i` to `state` (whose root is `before`); returns the new state and the entry.
fn step(
    state: &State,
    before: B256,
    domain: &Domain,
    i: usize,
    input: &Input,
) -> Result<(State, ExecutionEntry), BatchError> {
    let rollup_id = domain.rollup_id;
    let missing = |_: MissingNode| BatchError::MissingWitness { input: i };
    match input {
        Input::L2Tx { tx, results } => match apply_tx(state, domain, tx, results).map_err(missing)? {
            TxOutcome::Done { mut new_state, calls } => {
                let calls: Vec<OutCall> = calls.iter().map(out_call).collect();
                let rets: Vec<Bytes> = results
                    .iter()
                    .map(|r| Bytes::copy_from_slice(&r.return_data))
                    .collect();
                let entry =
                    mini_codec::l2tx_entry(rollup_id, before, root(&mut new_state), &calls, &rets);
                Ok((new_state, entry))
            }
            TxOutcome::NeedL1Result(_) => Err(BatchError::MissingResults { input: i }),
            TxOutcome::Invalid(reason) => Err(BatchError::InvalidTx { input: i, reason }),
        },
        Input::L1Call {
            source,
            target,
            data,
        } => {
            let mut out = apply_l1_call(state, *source, *target, data).map_err(missing)?;
            let after = if out.success {
                root(&mut out.new_state)
            } else {
                before
            };
            let entry = mini_codec::l1_call_entry(
                rollup_id,
                before,
                after,
                addr(*source),
                addr(*target),
                data,
                out.success,
                Bytes::from(out.return_data),
            );
            Ok((out.new_state, entry))
        }
    }
}

fn out_call(c: &L1CallRequest) -> OutCall {
    OutCall {
        source: addr(c.source),
        target: addr(c.target),
        data: Bytes::copy_from_slice(&c.data),
    }
}

/// Decodes `call_data` and applies every input in order. Fails if any `L2Tx` input does not
/// execute to `Done` with exactly its supplied results; `L1Call` inputs never fail (except
/// with `MissingWitness` on a partial pre-state).
pub fn execute_batch(
    pre_state: &State,
    domain: &Domain,
    call_data: &[u8],
) -> Result<BatchOutput, BatchError> {
    let mut b = BatchBuilder::new(pre_state.clone(), *domain);
    for input in decode_inputs(call_data)? {
        b.push(input)?;
    }
    Ok(b.into_output())
}

/// `publicInputsHash` of the SPEC §7 batch posted by `poster` (thin wrapper over `mini_codec`).
pub fn public_inputs_hash(
    rollup_id: u64,
    entries: &[ExecutionEntry],
    call_data: &[u8],
    vkey: B256,
    poster: Address,
) -> B256 {
    mini_codec::spec_public_inputs_hash(rollup_id, entries, call_data, vkey, addr(poster))
}

/// The guest program: witness → `publicInputsHash` the proof attests. The pre-root is not an
/// input: it is computed from the witness trie and bound through every entry's `currentRoot`.
pub fn prove(witness: &[u8]) -> Result<[u8; 32], BatchError> {
    let w = decode_witness(witness)?;
    let out = execute_batch(&w.pre_state, &w.domain, w.call_data)?;
    let vkey = B256::from(w.vkey);
    Ok(public_inputs_hash(w.domain.rollup_id, &out.entries, w.call_data, vkey, w.poster).0)
}

// ---------------------------------------------------------------- sequencer

/// Incremental batch building for the sequencer. Produces exactly what [`execute_batch`]
/// produces on the resulting `call_data`.
///
/// To build a witness, start from a state whose recorder is on (`touched = Some(..)`): the
/// post-state's `touched` then lists every key the batch's inputs read or wrote, and
/// `pre.witness(&keys)` is a sufficient partial pre-state.
#[derive(Clone, Debug)]
pub struct BatchBuilder {
    domain: Domain,
    state: State,
    inputs: Vec<Input>,
    out: BatchOutput,
}

impl BatchBuilder {
    pub fn new(mut state: State, domain: Domain) -> Self {
        let out = BatchOutput {
            entries: Vec::new(),
            roots: alloc::vec![root(&mut state)],
            post_state: State::default(),
            immediate_count: 0,
        };
        BatchBuilder {
            domain,
            state,
            inputs: Vec::new(),
            out,
        }
    }

    /// The current (post-last-input) state.
    pub fn state(&self) -> &State {
        &self.state
    }

    /// Dry-runs `tx` on the current state with the results known so far (nothing is committed).
    /// On `NeedL1Result(call)` the node simulates `call` on L1 and retries with the result appended.
    pub fn try_tx(&self, tx: &Tx, results: &[L1CallResult]) -> Result<TxOutcome, MissingNode> {
        apply_tx(&self.state, &self.domain, tx, results)
    }

    /// Appends an input; on error nothing changes. Returns its entry.
    pub fn push(&mut self, input: Input) -> Result<&ExecutionEntry, BatchError> {
        let is_tx = matches!(input, Input::L2Tx { .. });
        if is_tx && self.out.immediate_count != self.inputs.len() {
            return Err(BatchError::Misordered);
        }
        let before = *self.out.roots.last().expect("roots never empty");
        let (state, entry) = step(
            &self.state,
            before,
            &self.domain,
            self.inputs.len(),
            &input,
        )?;
        self.state = state;
        self.out.roots.push(entry.rollupUpdates[0].newRoot);
        self.out.entries.push(entry);
        self.out.immediate_count += is_tx as usize;
        self.inputs.push(input);
        Ok(self.out.entries.last().expect("just pushed"))
    }

    /// Commits `tx`, which must be `Done` with exactly `results`.
    pub fn push_tx(
        &mut self,
        tx: Tx,
        results: Vec<L1CallResult>,
    ) -> Result<&ExecutionEntry, BatchError> {
        self.push(Input::L2Tx { tx, results })
    }

    /// Appends an L1 → L2 call (sequencer, full state). A failing module call yields a
    /// `success = false` entry. The entry's `success` / `returnData` are what the L1 caller will
    /// see. Panics on a partial state that lacks a path the call needs (use [`Self::push`]).
    pub fn push_l1_call(
        &mut self,
        source: Address,
        target: Address,
        data: Vec<u8>,
    ) -> &ExecutionEntry {
        self.push(Input::L1Call {
            source,
            target,
            data,
        })
        .expect("L1Call inputs fail only on a partial state")
    }

    /// The batch `callData` and the execution output.
    pub fn finish(self) -> (Vec<u8>, BatchOutput) {
        let call_data = encode_inputs(&self.inputs);
        (call_data, self.into_output())
    }

    fn into_output(self) -> BatchOutput {
        BatchOutput {
            post_state: self.state,
            ..self.out
        }
    }
}

// ---------------------------------------------------------------- follower

/// The L2 state after this batch's L1 transactions, given which entries took effect.
///
/// Rule (mirrors EEZ, which consumes entries in queue order and only if every `currentRoot`
/// equals the live root): walk the inputs in order with a live root starting at the pre-root.
/// `effective[i]` may be true only if entry `i`'s `root_before` equals the live root and the
/// entry has `success = true`; then the live state becomes entry `i`'s post-state. An entry
/// that is not effective leaves the live state alone. So once a root-changing entry is not
/// effective, later entries are blocked until the chain returns to the live root, while a
/// non-effective no-op entry (a failing L1Call, or a read) does not block anything.
pub fn replay(
    pre_state: &State,
    domain: &Domain,
    call_data: &[u8],
    effective: &[bool],
) -> Result<State, BatchError> {
    let inputs = decode_inputs(call_data)?;
    if effective.len() != inputs.len() {
        return Err(BatchError::EffectiveLen);
    }
    let mut b = BatchBuilder::new(pre_state.clone(), *domain);
    let (mut live, mut live_root) = (pre_state.clone(), b.out.roots[0]);
    for (i, (input, &eff)) in inputs.into_iter().zip(effective).enumerate() {
        let entry = b.push(input)?;
        let (before, after, success) = (
            entry.rollupUpdates[0].currentRoot,
            entry.rollupUpdates[0].newRoot,
            entry.success,
        );
        if eff {
            if before != live_root || !success {
                return Err(BatchError::NotEffectable { input: i });
            }
            (live, live_root) = (b.state.clone(), after);
        }
    }
    Ok(live)
}

// ---------------------------------------------------------------- encoding

fn put_bytes(out: &mut Vec<u8>, b: &[u8]) {
    let len = u32::try_from(b.len()).expect("field longer than u32::MAX");
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(b);
}

/// Canonical batch `callData`. The caller must order all `L2Tx` inputs first
/// (otherwise [`decode_inputs`] rejects the bytes).
pub fn encode_inputs(inputs: &[Input]) -> Vec<u8> {
    let mut out = alloc::vec![BATCH_VERSION];
    out.extend_from_slice(&(inputs.len() as u32).to_be_bytes());
    for input in inputs {
        match input {
            Input::L2Tx { tx, results } => {
                out.push(0);
                put_bytes(&mut out, &tx.encode());
                out.extend_from_slice(&(results.len() as u32).to_be_bytes());
                for r in results {
                    out.push(r.success as u8);
                    put_bytes(&mut out, &r.return_data);
                }
            }
            Input::L1Call {
                source,
                target,
                data,
            } => {
                out.push(1);
                out.extend_from_slice(&source.0);
                out.extend_from_slice(&target.0);
                put_bytes(&mut out, data);
            }
        }
    }
    out
}

/// Strict decoder for [`encode_inputs`].
pub fn decode_inputs(bytes: &[u8]) -> Result<Vec<Input>, BatchError> {
    let mut r = Reader(bytes);
    if r.u8()? != BATCH_VERSION {
        return Err(DecodeError::BadVersion.into());
    }
    let mut inputs = Vec::new();
    let mut seen_call = false;
    for _ in 0..r.u32()? {
        inputs.push(match r.u8()? {
            0 if seen_call => return Err(BatchError::Misordered),
            0 => {
                let tx = Tx::decode(r.bytes()?)?;
                let mut results = Vec::new();
                for _ in 0..r.u32()? {
                    let success = match r.u8()? {
                        0 => false,
                        1 => true,
                        _ => return Err(DecodeError::BadTag.into()),
                    };
                    results.push(L1CallResult {
                        success,
                        return_data: r.bytes()?.to_vec(),
                    });
                }
                Input::L2Tx { tx, results }
            }
            1 => {
                seen_call = true;
                Input::L1Call {
                    source: r.addr()?,
                    target: r.addr()?,
                    data: r.bytes()?.to_vec(),
                }
            }
            _ => return Err(DecodeError::BadTag.into()),
        });
    }
    r.finish()?;
    Ok(inputs)
}

/// Host side: the witness [`prove`] consumes. `pre_state` is normally partial
/// (`full.witness(&touched_keys)`); a full state works too.
pub fn encode_witness(
    domain: &Domain,
    vkey: [u8; 32],
    poster: Address,
    pre_state: &State,
    call_data: &[u8],
) -> Vec<u8> {
    let mut out = alloc::vec![WITNESS_VERSION];
    out.extend_from_slice(&domain.chain_id.to_be_bytes());
    out.extend_from_slice(&domain.registry.0);
    out.extend_from_slice(&domain.rollup_id.to_be_bytes());
    out.extend_from_slice(&vkey);
    out.extend_from_slice(&poster.0);
    out.extend_from_slice(&pre_state.config.vault_l1.0);
    put_bytes(&mut out, &pre_state.trie.encode());
    put_bytes(&mut out, call_data);
    out
}

/// The guest's input (see [`encode_witness`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Witness<'a> {
    pub domain: Domain,
    pub vkey: [u8; 32],
    /// The L1 address that will post the batch (`bindMsgSenderInPublicInput = true`).
    pub poster: Address,
    /// Untrusted partial state: bound only through the roots its execution produces.
    pub pre_state: State,
    pub call_data: &'a [u8],
}

/// Strict decoder for [`encode_witness`].
pub fn decode_witness(bytes: &[u8]) -> Result<Witness<'_>, DecodeError> {
    let mut r = Reader(bytes);
    if r.u8()? != WITNESS_VERSION {
        return Err(DecodeError::BadVersion);
    }
    let domain = Domain {
        chain_id: u64::from_be_bytes(r.array()?),
        registry: r.addr()?,
        rollup_id: u64::from_be_bytes(r.array()?),
    };
    let vkey = r.array()?;
    let poster = r.addr()?;
    let config = Config { vault_l1: r.addr()? };
    let trie = Trie::decode(r.bytes()?).map_err(|_| DecodeError::NonCanonical)?;
    let call_data = r.bytes()?;
    r.finish()?;
    Ok(Witness {
        domain,
        vkey,
        poster,
        pre_state: State::new(config).with_trie(trie),
        call_data,
    })
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], DecodeError> {
        if self.0.len() < n {
            return Err(DecodeError::UnexpectedEnd);
        }
        let (head, tail) = self.0.split_at(n);
        self.0 = tail;
        Ok(head)
    }
    fn array<const N: usize>(&mut self) -> Result<[u8; N], DecodeError> {
        let mut a = [0u8; N];
        a.copy_from_slice(self.take(N)?);
        Ok(a)
    }
    fn u8(&mut self) -> Result<u8, DecodeError> {
        Ok(self.take(1)?[0])
    }
    fn u32(&mut self) -> Result<u32, DecodeError> {
        Ok(u32::from_be_bytes(self.array()?))
    }
    fn addr(&mut self) -> Result<Address, DecodeError> {
        Ok(Address(self.array()?))
    }
    /// `len:u32 bytes[len]`
    fn bytes(&mut self) -> Result<&'a [u8], DecodeError> {
        let len = self.u32()? as usize;
        self.take(len)
    }
    fn finish(self) -> Result<(), DecodeError> {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(DecodeError::TrailingBytes)
        }
    }
}
