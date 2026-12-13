//! `mini-stf`: the state transition function of eez-mini (SPEC §3–§6).
//!
//! * [`State`] (config + Merkle trie, [`State::root`]), [`Tx`] and friends with a canonical
//!   byte encoding ([`codec`]).
//! * Transaction authentication with ML-DSA-44 ([`crypto`]).
//! * [`apply_tx`]: a pure, resumable executor for signed L2 transactions.
//! * [`apply_l1_call`]: the BRIDGE and LEDGER modules callable from L1.
//!
//! The crate is `no_std` + `alloc`, deterministic and free of `unsafe`, so it can run in a
//! zkVM guest.

#![cfg_attr(not(test), no_std)]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod abi;
pub mod codec;
pub mod crypto;
mod exec;
#[cfg(all(test, feature = "signing"))]
mod tests;

use alloc::collections::BTreeSet;
use alloc::vec::Vec;
use core::fmt;

pub use codec::DecodeError;
pub use crypto::{recover_sender, signing_hash};
pub use exec::{L1CallOutcome, Reason, TxOutcome, apply_l1_call, apply_tx};
pub use mini_trie::{B256, MissingNode, Trie};
pub use ruint::aliases::U256;

/// A 20-byte address, shared by L1 and L2.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct Address(pub [u8; 20]);

impl Address {
    pub const ZERO: Address = Address([0; 20]);
}

impl fmt::Debug for Address {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("0x")?;
        for b in self.0 {
            write!(f, "{b:02x}")?;
        }
        Ok(())
    }
}

/// The BRIDGE module (`0x…0E0001`).
pub const BRIDGE: Address = module_address(0x01);
/// The LEDGER module (`0x…0E0002`).
pub const LEDGER: Address = module_address(0x02);

const fn module_address(last: u8) -> Address {
    let mut a = [0u8; 20];
    a[17] = 0x0E;
    a[19] = last;
    Address(a)
}

/// Chain configuration stored in the state.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Config {
    /// The only L1 contract the BRIDGE module trusts.
    pub vault_l1: Address,
}

/// What a signature is bound to besides the tx body (SPEC §4): the L1 chain, the EEZ registry
/// and the rollup id (the vault comes from the state's [`Config`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Domain {
    pub chain_id: u64,
    pub registry: Address,
    pub rollup_id: u64,
}

/// The L2 state (SPEC §3): the config plus a Merkle trie (`mini-trie`) holding nonces, balances
/// and per-token supplies under hashed keys ([`nonce_key`], [`balance_key`], [`supply_key`]).
/// Values are U256 big-endian; an absent key reads as zero. The trie may be partial (a
/// witness): touching a key outside it is [`MissingNode`], never a zero.
#[derive(Clone, Debug, Default)]
pub struct State {
    pub config: Config,
    pub trie: Trie,
    /// Recorder (node only): when `Some`, every key the STF reads or writes is added. It is not
    /// part of the state (ignored by the root and by `==`) and survives a failing call's rollback.
    pub touched: Option<BTreeSet<B256>>,
}

/// Same config and same trie root.
impl PartialEq for State {
    fn eq(&self, other: &Self) -> bool {
        self.config == other.config && self.trie.clone().root() == other.trie.clone().root()
    }
}
impl Eq for State {}

fn key(tag: u8, parts: &[&[u8; 20]]) -> B256 {
    use sha3::Digest;
    let mut h = sha3::Keccak256::new();
    h.update([tag]);
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

/// `keccak256(0x00 ‖ address)`.
pub fn nonce_key(who: Address) -> B256 {
    key(0, &[&who.0])
}
/// `keccak256(0x01 ‖ token ‖ owner)`.
pub fn balance_key(token: Address, owner: Address) -> B256 {
    key(1, &[&token.0, &owner.0])
}
/// `keccak256(0x02 ‖ token)`: the token's total L2 supply (= what the vault holds).
pub fn supply_key(token: Address) -> B256 {
    key(2, &[&token.0])
}

impl State {
    pub fn new(config: Config) -> Self {
        State {
            config,
            ..Default::default()
        }
    }

    /// The value under `key` (absent = 0). Does not record: a view for callers outside the STF.
    pub fn get(&self, key: B256) -> Result<U256, MissingNode> {
        Ok(self.trie.get(key)?.map_or(U256::ZERO, U256::from_be_bytes))
    }

    fn load(&mut self, key: B256) -> Result<U256, MissingNode> {
        if let Some(t) = &mut self.touched {
            t.insert(key);
        }
        self.get(key)
    }

    fn store(&mut self, key: B256, v: U256) -> Result<(), MissingNode> {
        if let Some(t) = &mut self.touched {
            t.insert(key);
        }
        self.trie.set(key, v.to_be_bytes())
    }

    pub fn nonce(&self, who: Address) -> Result<u64, MissingNode> {
        Ok(self.get(nonce_key(who))?.saturating_to())
    }

    pub fn balance(&self, token: Address, owner: Address) -> Result<U256, MissingNode> {
        self.get(balance_key(token, owner))
    }

    pub fn supply(&self, token: Address) -> Result<U256, MissingNode> {
        self.get(supply_key(token))
    }

    pub(crate) fn load_nonce(&mut self, who: Address) -> Result<u64, MissingNode> {
        Ok(self.load(nonce_key(who))?.saturating_to())
    }

    pub(crate) fn set_nonce(&mut self, who: Address, n: u64) -> Result<(), MissingNode> {
        self.store(nonce_key(who), U256::from(n))
    }

    /// Recording read of a balance (`LEDGER.balanceOf`).
    pub(crate) fn load_balance(&mut self, token: Address, owner: Address) -> Result<U256, MissingNode> {
        self.load(balance_key(token, owner))
    }

    /// Adds (`sub = false`) or subtracts `amount` at `key`; `Ok(false)`, nothing written, on
    /// overflow / underflow. Always writes otherwise, even a zero amount.
    fn add(&mut self, key: B256, amount: U256, sub: bool) -> Result<bool, MissingNode> {
        let v = self.load(key)?;
        let Some(v) = (if sub { v.checked_sub(amount) } else { v.checked_add(amount) }) else {
            return Ok(false);
        };
        self.store(key, v)?;
        Ok(true)
    }

    /// Adds `amount` to a balance; `Ok(false)` on overflow.
    pub fn credit(&mut self, token: Address, owner: Address, amount: U256) -> Result<bool, MissingNode> {
        self.add(balance_key(token, owner), amount, false)
    }

    /// Subtracts `amount` from a balance; `Ok(false)` if it is too low.
    pub fn debit(&mut self, token: Address, owner: Address, amount: U256) -> Result<bool, MissingNode> {
        self.add(balance_key(token, owner), amount, true)
    }

    /// Credit plus the same amount added to the token's supply (BRIDGE mint, BridgeIn). On
    /// `Ok(false)` an earlier write may have happened: the caller rolls back.
    pub fn mint(&mut self, token: Address, owner: Address, amount: U256) -> Result<bool, MissingNode> {
        Ok(self.add(supply_key(token), amount, false)? && self.credit(token, owner, amount)?)
    }

    /// Debit plus the same amount taken from the token's supply (BRIDGE burn, BridgeOut). On
    /// `Ok(false)` an earlier write may have happened: the caller rolls back.
    pub fn burn(&mut self, token: Address, owner: Address, amount: U256) -> Result<bool, MissingNode> {
        Ok(self.debit(token, owner, amount)? && self.add(supply_key(token), amount, true)?)
    }

    /// `keccak256(0x02 ‖ vault_l1 ‖ trie_root)`; rehashes only paths changed since the last call.
    pub fn root(&mut self) -> [u8; 32] {
        let mut pre = [0u8; 53];
        pre[0] = STATE_VERSION;
        pre[1..21].copy_from_slice(&self.config.vault_l1.0);
        pre[21..].copy_from_slice(&self.trie.root());
        crypto::keccak256(&pre)
    }

    /// The partial state holding only the trie paths of `keys` (no recorder).
    pub fn witness(&mut self, keys: &[B256]) -> State {
        State::new(self.config).with_trie(self.trie.witness(keys))
    }

    pub fn with_trie(mut self, trie: Trie) -> Self {
        self.trie = trie;
        self
    }
}

/// Version byte of the state root preimage.
pub const STATE_VERSION: u8 = 2;

/// [`State::root`] of a shared state (clones the trie, O(1)).
pub fn state_root(state: &State) -> [u8; 32] {
    state.clone().root()
}

/// A signed L2 transaction.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tx {
    pub body: TxBody,
    pub auth: Auth,
}

/// The signed part of a transaction; the sender is derived from [`Auth`].
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct TxBody {
    pub nonce: u64,
    pub ops: Vec<Op>,
}

/// ML-DSA-44 public key length (1312).
pub const PUBLIC_KEY_LEN: usize = fips204::ml_dsa_44::PK_LEN;
/// ML-DSA-44 signature length (2420).
pub const SIGNATURE_LEN: usize = fips204::ml_dsa_44::SIG_LEN;

/// ML-DSA-44 public key and signature; the sender is `keccak256(public_key)[12..]`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Auth {
    pub public_key: alloc::boxed::Box<[u8; PUBLIC_KEY_LEN]>,
    pub sig: alloc::boxed::Box<[u8; SIGNATURE_LEN]>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Op {
    /// Move `amount` of `token` from the sender to `to`.
    Transfer {
        token: Address,
        to: Address,
        amount: Value,
    },
    /// Call `target` on L1 with `source = sender`.
    L1Call { target: Address, data: Vec<u8> },
    /// Debit the sender, then have BRIDGE ask the vault to release the tokens on L1.
    BridgeOut {
        token: Address,
        amount: Value,
        dest: Dest,
    },
    /// Have BRIDGE ask the vault to pull the tokens from the sender's proxy, then credit the sender.
    BridgeIn { token: Address, amount: Value },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Value {
    Literal(U256),
    /// 32-byte word `word` of the return data of the earlier L1-calling op `op_index`.
    ResultWord {
        op_index: u16,
        word: u16,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dest {
    /// The sender's EEZ cross-chain proxy on L1.
    OwnProxy,
    L1Address(Address),
}

/// An L1 call emitted by an L2 transaction (`value = 0`, non-static).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct L1CallRequest {
    /// The L2 address whose proxy makes the call on L1.
    pub source: Address,
    pub target: Address,
    pub data: Vec<u8>,
}

/// The L1 outcome of an [`L1CallRequest`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct L1CallResult {
    pub success: bool,
    pub return_data: Vec<u8>,
}
