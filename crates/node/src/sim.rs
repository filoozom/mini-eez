//! L1 simulation with in-process `revm` over a forked, RPC-backed database.
//!
//! * [`l1_call`]: one L2→L1 call, run from the source's cross-chain proxy (a "system call",
//!   so no nonce / balance / EIP-3607 checks), committed into the batch's fork.
//! * [`discover`]: runs a user's signed L1 tx; an inspector intercepts every CALL into the two
//!   module proxies, answers it with the STF (`BatchBuilder::push_l1_call`) and lets execution
//!   continue, so all top-level L1→L2 calls are found in order in one pass.
//! * [`final_check`]: the real `postAndVerifyBatch` and then the user txs on a fresh fork.

use crate::l1::{Head, Rpc, as_b256, as_bytes, as_u64, as_u256, qty, to_l2};
use alloy_consensus::{Transaction as _, TxEnvelope, Typed2718};
use alloy_primitives::{Address, B256, Bytes, U256, keccak256};
use anyhow::{Result, anyhow, bail};
use mini_core::BatchBuilder;
use mini_stf::L1CallResult;
use revm::bytecode::Bytecode;
use revm::context::result::{EVMError, ExecutionResult};
use revm::context::{BlockEnv, CfgEnv, Context, Journal, TxEnv};
use revm::context_interface::{ContextTr, JournalTr};
use revm::database::CacheDB;
use revm::database_interface::DBErrorMarker;
use revm::interpreter::{CallInputs, CallOutcome, CallScheme, Gas, InstructionResult, InterpreterResult};
use revm::primitives::hardfork::SpecId;
use revm::primitives::{KECCAK_EMPTY, StorageKey, StorageValue, TxKind};
use revm::state::AccountInfo;
use revm::{DatabaseCommit, DatabaseRef, ExecuteCommitEvm, InspectEvm, Inspector, MainBuilder, SystemCallCommitEvm};
use serde_json::json;

/// Chiado runs Osaka-era opcodes (the contracts are compiled for `osaka`).
const SPEC: SpecId = SpecId::OSAKA;
/// EIP-7825 per-transaction gas cap.
pub const TX_GAS_CAP: u64 = 1 << 24;

// ------------------------------------------------------------------ RPC-backed database

#[derive(Debug)]
pub struct DbErr(pub String);
impl std::fmt::Display for DbErr {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for DbErr {}
impl DBErrorMarker for DbErr {}

/// Read-only L1 state at a fixed block, fetched lazily over JSON-RPC.
#[derive(Clone)]
pub struct RpcDb {
    rpc: Rpc,
    block: String,
}

impl RpcDb {
    pub fn new(rpc: &Rpc, block: u64) -> Self {
        RpcDb { rpc: rpc.clone(), block: qty(block) }
    }
}

fn dberr(e: anyhow::Error) -> DbErr {
    DbErr(format!("{e:#}"))
}

/// State reads at a fixed block cannot legitimately fail, so any error is transient: retry a few
/// times before failing the whole simulation (one batch makes hundreds of reads).
fn retry<T>(f: impl Fn() -> Result<T>) -> Result<T> {
    let mut r = f();
    for i in 1..4 {
        if r.is_ok() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100 * i));
        r = f();
    }
    r
}

impl DatabaseRef for RpcDb {
    type Error = DbErr;

    fn basic_ref(&self, a: Address) -> Result<Option<AccountInfo>, DbErr> {
        let b = &self.block;
        let r = retry(|| {
            self.rpc.batch(&[
                ("eth_getBalance", json!([a, b])),
                ("eth_getTransactionCount", json!([a, b])),
                ("eth_getCode", json!([a, b])),
            ])
        })
        .map_err(dberr)?;
        let (balance, nonce, code) =
            (as_u256(&r[0]).map_err(dberr)?, as_u64(&r[1]).map_err(dberr)?, as_bytes(&r[2]).map_err(dberr)?);
        if balance.is_zero() && nonce == 0 && code.is_empty() {
            return Ok(None);
        }
        let code_hash = if code.is_empty() { KECCAK_EMPTY } else { keccak256(&code) };
        Ok(Some(AccountInfo {
            balance,
            nonce,
            code_hash,
            code: Some(Bytecode::new_raw(Bytes::from(code))),
            ..Default::default()
        }))
    }

    fn code_by_hash_ref(&self, _: B256) -> Result<Bytecode, DbErr> {
        Err(DbErr("code_by_hash: code is always loaded with the account".into()))
    }

    fn storage_ref(&self, a: Address, k: StorageKey) -> Result<StorageValue, DbErr> {
        let v = retry(|| self.rpc.call("eth_getStorageAt", json!([a, B256::from(k), self.block]))).map_err(dberr)?;
        as_u256(&v).map_err(dberr)
    }

    fn block_hash_ref(&self, n: u64) -> Result<B256, DbErr> {
        let b = retry(|| self.rpc.call("eth_getBlockByNumber", json!([qty(n), false]))).map_err(dberr)?;
        as_b256(&b["hash"]).map_err(dberr)
    }
}

pub type Db = CacheDB<RpcDb>;

pub fn fork(rpc: &Rpc, head: &Head) -> Db {
    CacheDB::new(RpcDb::new(rpc, head.number))
}

type Ctx<'a, D> = Context<BlockEnv, TxEnv, CfgEnv, &'a mut D, Journal<&'a mut D>, ()>;

/// EVM context for the block after `head`. Base fee 0 so gas pricing never blocks a simulation.
pub(crate) fn ctx<'a, D: revm::Database>(db: &'a mut D, head: &Head, chain_id: u64) -> Ctx<'a, D> {
    Context::new(db, SPEC).modify_cfg_chained(|c| c.chain_id = chain_id).modify_block_chained(|b: &mut BlockEnv| {
        b.number = U256::from(head.number + 1);
        b.timestamp = U256::from(head.timestamp + 5);
        b.gas_limit = head.gas_limit;
        b.basefee = 0;
        b.beneficiary = head.miner;
        b.prevrandao = Some(head.mix_hash);
    })
}

fn outcome(r: ExecutionResult) -> L1CallResult {
    match r {
        ExecutionResult::Success { output, .. } => {
            L1CallResult { success: true, return_data: output.into_data().to_vec() }
        }
        ExecutionResult::Revert { output, .. } => L1CallResult { success: false, return_data: output.to_vec() },
        ExecutionResult::Halt { .. } => L1CallResult { success: false, return_data: vec![] },
    }
}

// ------------------------------------------------------------------ L2 → L1 calls

/// Runs `to.call(data)` with `msg.sender = from` (the source's proxy) and commits it into `db`.
pub fn l1_call<D: revm::Database + DatabaseCommit>(
    db: &mut D,
    head: &Head,
    chain_id: u64,
    from: Address,
    to: Address,
    data: &[u8],
) -> Result<L1CallResult>
where
    D::Error: std::fmt::Debug,
{
    let mut evm = ctx(db, head, chain_id).build_mainnet();
    let r = evm
        .system_call_with_caller_commit(from, to, Bytes::copy_from_slice(data))
        .map_err(|e| anyhow!("simulating L1 call: {e:?}"))?;
    Ok(outcome(r))
}

// ------------------------------------------------------------------ L1 → L2 discovery

/// One discovered top-level L1→L2 call and the STF's answer.
#[derive(Clone, Debug)]
pub struct Discovered {
    pub source: Address,
    pub target: mini_stf::Address,
    pub data: Vec<u8>,
    pub success: bool,
    pub return_data: Vec<u8>,
}

/// Inspector answering calls into the module proxies from the batch builder.
pub struct Disc {
    pub builder: BatchBuilder,
    /// `(proxy on L1, module on L2)` for BRIDGE and LEDGER.
    pub proxies: [(Address, mini_stf::Address); 2],
    pub calls: Vec<Discovered>,
    pub error: Option<String>,
}

impl<C: ContextTr> Inspector<C> for Disc {
    fn call(&mut self, ctx: &mut C, inputs: &mut CallInputs) -> Option<CallOutcome> {
        let hit = |a: Address| self.proxies.iter().find(|p| p.0 == a).map(|p| p.1);
        let module = hit(inputs.target_address).or(hit(inputs.bytecode_address))?;
        // A proxy that does not exist (yet) is just an empty account on L1: the call does nothing
        // there, so it is not an L1→L2 call (it is one again once the tx itself creates the proxy).
        if ctx.journal_mut().code(inputs.bytecode_address).is_ok_and(|c| c.data.is_empty()) {
            return None;
        }
        let reply = |ok: bool, out: Vec<u8>| {
            let r = if ok { InstructionResult::Return } else { InstructionResult::Revert };
            Some(CallOutcome::new(
                InterpreterResult::new(r, Bytes::from(out), Gas::new(inputs.gas_limit)),
                inputs.return_memory_offset.clone(),
            ))
        };
        if inputs.scheme != CallScheme::Call || inputs.is_static || inputs.transfers_value() {
            self.error = Some(format!(
                "unsupported {:?} (static={}, value) into module proxy {}",
                inputs.scheme, inputs.is_static, inputs.target_address
            ));
            return reply(false, vec![]);
        }
        let data = inputs.input.bytes(ctx).to_vec();
        let e = self.builder.push_l1_call(to_l2(inputs.caller), module, data.clone());
        let (success, ret) = (e.success, e.returnData.to_vec());
        self.calls.push(Discovered { source: inputs.caller, target: module, data, success, return_data: ret.clone() });
        reply(success, ret)
    }
}

/// Runs a user's L1 tx with module calls answered by the STF. On success the L1 effects are
/// committed into `db` and the calls are already pushed into `disc.builder`.
pub fn discover<D: revm::Database + DatabaseCommit>(
    db: &mut D,
    head: &Head,
    chain_id: u64,
    tx: TxEnv,
    disc: &mut Disc,
) -> Result<()>
where
    D::Error: std::fmt::Debug,
{
    let mut evm = ctx(db, head, chain_id).build_mainnet_with_inspector(&mut *disc);
    let r = evm.inspect_tx(tx).map_err(|e| match e {
        EVMError::Database(e) => anyhow::Error::new(Transient(format!("L1 state read: {e}"))),
        e => anyhow!("invalid L1 tx: {e:?}"),
    })?;
    drop(evm);
    if let Some(e) = &disc.error {
        bail!("{e}");
    }
    if !r.result.is_success() {
        bail!("L1 tx reverts in simulation: {}", revert_text(&outcome(r.result).return_data));
    }
    db.commit(r.state);
    Ok(())
}

// ------------------------------------------------------------------ final check

/// An L1 RPC failure during simulation: the work is retried later, never charged to an item.
#[derive(Debug)]
pub struct Transient(pub String);
impl std::fmt::Display for Transient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Transient {}

#[derive(Debug)]
pub enum CheckFail {
    /// `postAndVerifyBatch` reverts.
    Post(String),
    /// Immediate entry `k` would be skipped (`L2TxSkipped(k, …)`).
    Skipped(usize),
    /// Gas left in the block cannot admit user i at its signed gas limit.
    BlockGas(usize),
    /// User tx `i` reverts after the post.
    User(usize, String),
}

/// Who a reverting post is charged to. The real post reverts as a whole when the FIRST immediate
/// L2 tx fails (every later one is chained on its root, `AllImmediateL2TxsFailed`) or when an entry
/// runs out of gas (`ImmediateL2TxOutOfGas(i)`): that entry is to blame, not the whole batch.
pub fn post_revert(data: &[u8]) -> CheckFail {
    if data == mini_stf::abi::selector("AllImmediateL2TxsFailed()") {
        return CheckFail::Skipped(0);
    }
    if data.len() == 36 && data[..4] == mini_stf::abi::selector("ImmediateL2TxOutOfGas(uint256)") {
        return CheckFail::Skipped(U256::from_be_slice(&data[4..]).saturating_to());
    }
    CheckFail::Post(revert_text(data))
}

/// Simulates the real post (from `poster`) and then the user txs on a fresh fork of `head`.
/// Returns the post's gas used.
pub fn final_check(
    rpc: &Rpc,
    head: &Head,
    chain_id: u64,
    eez: Address,
    poster: Address,
    post_data: &[u8],
    users: &[TxEnv],
) -> Result<Result<u64, CheckFail>> {
    let mut db = fork(rpc, head);
    let nonce = db.db.basic_ref(poster)?.map(|a| a.nonce).unwrap_or(0);
    let mut evm = ctx(&mut db, head, chain_id).build_mainnet();
    let post = TxEnv::builder()
        .caller(poster)
        .kind(TxKind::Call(eez))
        .data(Bytes::copy_from_slice(post_data))
        .gas_limit(head.gas_limit.min(TX_GAS_CAP))
        .gas_price(0)
        .nonce(nonce)
        .chain_id(Some(chain_id))
        .build()
        .map_err(|e| anyhow!("post TxEnv: {e:?}"))?;
    let r = match evm.transact_commit(post) {
        Ok(r) => r,
        Err(EVMError::Database(e)) => bail!(Transient(format!("post simulation: {e}"))),
        // e.g. the calldata floor exceeds the gas cap: the post can never be valid
        Err(e) => return Ok(Err(CheckFail::Post(format!("invalid post tx: {e:?}")))),
    };
    if !r.is_success() {
        return Ok(Err(post_revert(&outcome(r).return_data)));
    }
    let skipped =
        r.logs().iter().find(|l| l.address == eez && l.topics().first() == Some(&mini_codec::L2TX_SKIPPED_TOPIC));
    if let Some(l) = skipped {
        let k = U256::from_be_bytes(l.topics()[1].0).to::<usize>();
        return Ok(Err(CheckFail::Skipped(k)));
    }
    let gas = r.tx_gas_used();
    let mut remaining = head.gas_limit.saturating_sub(gas);
    for (i, u) in users.iter().enumerate() {
        // A transaction must fit at its gas limit. Only its actual usage reduces the
        // budget for the following one. This models an otherwise empty target block.
        if u.gas_limit > remaining {
            return Ok(Err(CheckFail::BlockGas(i)));
        }
        match evm.transact_commit(u.clone()) {
            Ok(r) if r.is_success() => remaining = remaining.saturating_sub(r.tx_gas_used()),
            Ok(r) => return Ok(Err(CheckFail::User(i, revert_text(&outcome(r).return_data)))),
            Err(EVMError::Database(e)) => bail!(Transient(format!("user tx {i}: {e}"))),
            Err(e) => return Ok(Err(CheckFail::User(i, format!("invalid: {e:?}")))),
        }
    }
    Ok(Ok(gas))
}

/// `TxEnv` of a signed user transaction (legacy, EIP-2930 or EIP-1559).
pub fn tx_env(tx: &TxEnvelope, from: Address) -> Result<TxEnv> {
    if !matches!(tx, TxEnvelope::Legacy(_) | TxEnvelope::Eip2930(_) | TxEnvelope::Eip1559(_)) {
        bail!("only legacy, EIP-2930 and EIP-1559 transactions are supported");
    }
    let b = TxEnv::builder()
        .tx_type(Some(tx.ty()))
        .caller(from)
        .gas_limit(tx.gas_limit())
        .kind(tx.kind())
        .value(tx.value())
        .data(tx.input().clone())
        .nonce(tx.nonce())
        .chain_id(tx.chain_id())
        .access_list(tx.access_list().cloned().unwrap_or_default());
    let b = match tx.gas_price() {
        Some(p) => b.gas_price(p),
        None => b.gas_price(tx.max_fee_per_gas()).gas_priority_fee(tx.max_priority_fee_per_gas()),
    };
    b.build().map_err(|e| anyhow!("TxEnv: {e:?}"))
}

/// Human-readable revert data: `Error(string)` text, else hex.
pub fn revert_text(data: &[u8]) -> String {
    if data.len() >= 68 && data[..4] == [0x08, 0xc3, 0x79, 0xa0] {
        let len = U256::from_be_slice(&data[36..68]).saturating_to::<usize>();
        if let Some(s) = data[68..].get(..len) {
            return String::from_utf8_lossy(s).into_owned();
        }
    }
    format!("0x{}", alloy_primitives::hex::encode(data))
}

#[cfg(test)]
mod tests {
    use super::*;
    use revm::database::EmptyDB;

    /// Contract that forwards its calldata to `proxy` twice (ignoring failures) and returns the
    /// second call's return data.
    fn forwarder(proxy: Address) -> Bytes {
        let mut c = vec![0x36, 0x60, 0x00, 0x60, 0x00, 0x37]; // CALLDATACOPY(0, 0, CALLDATASIZE)
        for _ in 0..2 {
            c.extend([0x60, 0x00, 0x60, 0x00, 0x36, 0x60, 0x00, 0x60, 0x00, 0x73]);
            c.extend_from_slice(proxy.as_slice());
            c.extend([0x5a, 0xf1, 0x50]); // GAS CALL POP
        }
        c.extend([0x3d, 0x60, 0x00, 0x60, 0x00, 0x3e, 0x3d, 0x60, 0x00, 0xf3]); // return returndata
        Bytes::from(c)
    }

    fn mint_or_burn(sig: &str, token: Address, to: Address, amount: u64) -> Bytes {
        let mut d = mini_stf::abi::selector(sig).to_vec();
        for a in [token, to] {
            d.extend_from_slice(&[0u8; 12]);
            d.extend_from_slice(a.as_slice());
        }
        d.extend_from_slice(&U256::from(amount).to_be_bytes::<32>());
        Bytes::from(d)
    }

    fn setup() -> (CacheDB<EmptyDB>, Head, Address, Address, Disc) {
        let (vault, proxy, user) = (Address::repeat_byte(0x11), Address::repeat_byte(0x22), Address::repeat_byte(0x33));
        let mut db = CacheDB::new(EmptyDB::default());
        let code = Bytecode::new_raw(forwarder(proxy));
        db.insert_account_info(
            vault,
            AccountInfo { code_hash: code.hash_slow(), code: Some(code), ..Default::default() },
        );
        let stop = Bytecode::new_raw(Bytes::from_static(&[0x00])); // the real proxy is never reached
        db.insert_account_info(
            proxy,
            AccountInfo { code_hash: stop.hash_slow(), code: Some(stop), ..Default::default() },
        );
        db.insert_account_info(
            user,
            AccountInfo { balance: U256::from(10u64).pow(U256::from(20)), ..Default::default() },
        );
        let head = Head {
            number: 1,
            hash: B256::ZERO,
            timestamp: 1,
            gas_limit: 30_000_000,
            base_fee: 0,
            miner: Address::ZERO,
            mix_hash: B256::ZERO,
        };
        let state = crate::l1::genesis(vault);
        let disc = Disc {
            builder: BatchBuilder::new(state, dom()),
            proxies: [(proxy, mini_stf::BRIDGE), (Address::repeat_byte(0x44), mini_stf::LEDGER)],
            calls: vec![],
            error: None,
        };
        (db, head, vault, user, disc)
    }

    fn dom() -> mini_stf::Domain {
        mini_stf::Domain { rollup_id: 5, ..Default::default() }
    }

    fn tx(user: Address, to: Address, data: Bytes) -> TxEnv {
        TxEnv::builder()
            .caller(user)
            .kind(TxKind::Call(to))
            .data(data)
            .gas_limit(1_000_000)
            .gas_price(0)
            .nonce(0)
            .build()
            .unwrap()
    }

    #[test]
    fn malformed_revert_lengths_use_hex_fallback() {
        let mut data = mini_stf::abi::error_string("test");
        data[36..68].fill(0xff);
        assert!(revert_text(&data).starts_with("0x08c379a0"));
    }

    #[test]
    fn post_revert_blames_the_failing_entry() {
        let sel = mini_stf::abi::selector;
        assert!(matches!(post_revert(&sel("AllImmediateL2TxsFailed()")), CheckFail::Skipped(0)));
        let mut oog = sel("ImmediateL2TxOutOfGas(uint256)").to_vec();
        oog.extend_from_slice(&U256::from(3).to_be_bytes::<32>());
        assert!(matches!(post_revert(&oog), CheckFail::Skipped(3)));
        assert!(matches!(post_revert(&sel("RootMismatch()")), CheckFail::Post(_)));
        assert!(matches!(post_revert(&[]), CheckFail::Post(_)));
    }

    #[test]
    fn discovers_every_module_call_in_order_and_answers_from_the_stf() {
        let (mut db, head, vault, user, mut disc) = setup();
        let token = Address::repeat_byte(0xaa);
        discover(
            &mut db,
            &head,
            1,
            tx(user, vault, mint_or_burn("mint(address,address,uint256)", token, user, 5)),
            &mut disc,
        )
        .unwrap();
        assert_eq!(disc.calls.len(), 2);
        for c in &disc.calls {
            assert_eq!((c.source, c.target, c.success), (vault, mini_stf::BRIDGE, true));
            assert_eq!(U256::from_be_slice(&c.return_data), U256::from(1)); // ABI true
        }
        let (cd, out) = disc.builder.finish();
        assert_eq!(out.entries.len(), 2);
        assert_eq!(out.post_state.balance(to_l2(token), to_l2(user)).unwrap(), U256::from(10));
        // the batch re-executes to the same entries (what the follower and guest will do)
        assert_eq!(mini_core::execute_batch(&crate::l1::genesis(vault), &dom(), &cd).unwrap().entries, out.entries);
        assert_eq!(db.basic_ref(user).unwrap().unwrap().nonce, 1, "tx effects committed");
    }

    #[test]
    fn a_module_proxy_without_code_is_not_an_l2_call() {
        let (mut db, head, vault, user, mut disc) = setup();
        let empty = Address::repeat_byte(0x55); // a module proxy address with no code yet
        disc.proxies[0].0 = empty;
        let code = Bytecode::new_raw(forwarder(empty));
        db.insert_account_info(
            vault,
            AccountInfo { code_hash: code.hash_slow(), code: Some(code), ..Default::default() },
        );
        let data = mint_or_burn("mint(address,address,uint256)", Address::repeat_byte(0xaa), user, 5);
        discover(&mut db, &head, 1, tx(user, vault, data), &mut disc).unwrap();
        assert!(disc.calls.is_empty(), "a CALL to an empty account is a no-op on L1");
    }

    #[test]
    fn failing_module_call_reverts_to_the_caller_with_the_l2_error() {
        let (mut db, head, vault, user, mut disc) = setup();
        let token = Address::repeat_byte(0xaa);
        let data = mint_or_burn("burn(address,address,uint256)", token, user, 5);
        let mut evm = ctx(&mut db, &head, 1).build_mainnet_with_inspector(&mut disc);
        let r = evm.inspect_tx(tx(user, vault, data)).unwrap().result;
        drop(evm);
        // the forwarder ignores failures and returns the last revert payload
        assert_eq!(revert_text(r.output().unwrap()), "insufficient balance");
        assert!(disc.calls.iter().all(|c| !c.success));
        assert_eq!(disc.builder.finish().1.entries.len(), 2);
    }
}
