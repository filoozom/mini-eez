//! topic0 constants and decoders for the EEZ events a follower reads.

use crate::CodecError;
use crate::types::*;
use alloy_primitives::B256;
use alloy_sol_types::SolEvent;

/// Only valid on the deployment's immutable MiniGateway.
pub const BROWSER_BATCH_TOPIC: B256 = BrowserBatch::SIGNATURE_HASH;

/// topic0 of `BatchPosted(bytes32,uint64[])`.
pub const BATCH_POSTED_TOPIC: B256 = BatchPosted::SIGNATURE_HASH;
/// topic0 of `L2TxExecuted(uint64)`.
pub const L2TX_EXECUTED_TOPIC: B256 = L2TxExecuted::SIGNATURE_HASH;
/// topic0 of `L2TxSkipped(uint256,bytes)`.
pub const L2TX_SKIPPED_TOPIC: B256 = L2TxSkipped::SIGNATURE_HASH;
/// topic0 of `ExecutionConsumed(bytes32,uint64,uint256)`.
pub const EXECUTION_CONSUMED_TOPIC: B256 = ExecutionConsumed::SIGNATURE_HASH;
/// topic0 of `L2ExecutionPerformed(uint64,bytes32,uint256)`.
pub const L2_EXECUTION_PERFORMED_TOPIC: B256 = L2ExecutionPerformed::SIGNATURE_HASH;
/// topic0 of `RootUpdated(uint64,bytes32)`.
pub const ROOT_UPDATED_TOPIC: B256 = RootUpdated::SIGNATURE_HASH;
/// topic0 of `RollupCreated(uint64,address,bytes32)`.
pub const ROLLUP_CREATED_TOPIC: B256 = RollupCreated::SIGNATURE_HASH;
/// topic0 of `EntryExecuted(uint256,bytes32)`.
pub const ENTRY_EXECUTED_TOPIC: B256 = EntryExecuted::SIGNATURE_HASH;
/// topic0 of `CallResult(uint256,uint256,bool,bytes)`.
pub const CALL_RESULT_TOPIC: B256 = CallResult::SIGNATURE_HASH;

fn dec<E: SolEvent>(topics: &[B256], data: &[u8]) -> Result<E, CodecError> {
    Ok(E::decode_raw_log(topics.iter().copied(), data)?)
}

/// Decodes the post data emitted by MiniGateway after the root check.
pub fn decode_browser_batch(topics: &[B256], data: &[u8]) -> Result<BrowserBatch, CodecError> {
    dec(topics, data)
}

/// Decodes a `BatchPosted` log (checks topic0).
pub fn decode_batch_posted(topics: &[B256], data: &[u8]) -> Result<BatchPosted, CodecError> {
    dec(topics, data)
}
/// Decodes an `L2TxExecuted` log (checks topic0).
pub fn decode_l2tx_executed(topics: &[B256], data: &[u8]) -> Result<L2TxExecuted, CodecError> {
    dec(topics, data)
}
/// Decodes an `L2TxSkipped` log (checks topic0).
pub fn decode_l2tx_skipped(topics: &[B256], data: &[u8]) -> Result<L2TxSkipped, CodecError> {
    dec(topics, data)
}
/// Decodes an `ExecutionConsumed` log (checks topic0).
pub fn decode_execution_consumed(topics: &[B256], data: &[u8]) -> Result<ExecutionConsumed, CodecError> {
    dec(topics, data)
}
/// Decodes an `L2ExecutionPerformed` log (checks topic0).
pub fn decode_l2_execution_performed(topics: &[B256], data: &[u8]) -> Result<L2ExecutionPerformed, CodecError> {
    dec(topics, data)
}
/// Decodes a `RootUpdated` log (checks topic0).
pub fn decode_root_updated(topics: &[B256], data: &[u8]) -> Result<RootUpdated, CodecError> {
    dec(topics, data)
}
/// Decodes a `RollupCreated` log (checks topic0).
pub fn decode_rollup_created(topics: &[B256], data: &[u8]) -> Result<RollupCreated, CodecError> {
    dec(topics, data)
}

/// Any EEZ event this crate knows about.
#[derive(Debug, PartialEq, Eq)]
#[allow(missing_docs)]
pub enum EezEvent {
    BatchPosted(BatchPosted),
    L2TxExecuted(L2TxExecuted),
    L2TxSkipped(L2TxSkipped),
    ExecutionConsumed(ExecutionConsumed),
    L2ExecutionPerformed(L2ExecutionPerformed),
    RootUpdated(RootUpdated),
    RollupCreated(RollupCreated),
    EntryExecuted(EntryExecuted),
    CallResult(CallResult),
}

/// Decodes a log emitted by the EEZ contract. `Ok(None)` if topic0 is not one of the known
/// events (e.g. `CrossChainProxyCreated`, `CrossChainCallExecuted`, `CallsReverted`).
pub fn decode_eez_log(topics: &[B256], data: &[u8]) -> Result<Option<EezEvent>, CodecError> {
    let Some(t0) = topics.first() else { return Ok(None) };
    Ok(Some(match *t0 {
        BATCH_POSTED_TOPIC => EezEvent::BatchPosted(dec(topics, data)?),
        L2TX_EXECUTED_TOPIC => EezEvent::L2TxExecuted(dec(topics, data)?),
        L2TX_SKIPPED_TOPIC => EezEvent::L2TxSkipped(dec(topics, data)?),
        EXECUTION_CONSUMED_TOPIC => EezEvent::ExecutionConsumed(dec(topics, data)?),
        L2_EXECUTION_PERFORMED_TOPIC => EezEvent::L2ExecutionPerformed(dec(topics, data)?),
        ROOT_UPDATED_TOPIC => EezEvent::RootUpdated(dec(topics, data)?),
        ROLLUP_CREATED_TOPIC => EezEvent::RollupCreated(dec(topics, data)?),
        ENTRY_EXECUTED_TOPIC => EezEvent::EntryExecuted(dec(topics, data)?),
        CALL_RESULT_TOPIC => EezEvent::CallResult(dec(topics, data)?),
        _ => return Ok(None),
    }))
}
