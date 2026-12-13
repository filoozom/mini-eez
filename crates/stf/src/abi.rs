//! The few pieces of Solidity ABI encoding the STF needs (static `address`/`uint256`/`bool`
//! arguments, `Error(string)` revert data).

use crate::crypto::keccak256;
use crate::{Address, U256};
use alloc::vec::Vec;

/// First four bytes of `keccak256(signature)`, e.g. `selector("transfer(address,uint256)")`.
pub fn selector(signature: &str) -> [u8; 4] {
    let h = keccak256(signature.as_bytes());
    [h[0], h[1], h[2], h[3]]
}

pub fn word_address(a: Address) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[12..].copy_from_slice(&a.0);
    w
}

pub fn word_u256(v: U256) -> [u8; 32] {
    v.to_be_bytes::<32>()
}

pub fn word_bool(b: bool) -> [u8; 32] {
    word_u256(U256::from(b as u8))
}

/// `selector(signature) ‖ token ‖ account ‖ amount` for the `(address,address,uint256)` calls.
pub fn call_addr_addr_u256(
    signature: &str,
    token: Address,
    account: Address,
    amount: U256,
) -> Vec<u8> {
    let mut out = Vec::with_capacity(4 + 96);
    out.extend_from_slice(&selector(signature));
    out.extend_from_slice(&word_address(token));
    out.extend_from_slice(&word_address(account));
    out.extend_from_slice(&word_u256(amount));
    out
}

/// ABI-encoded `Error(string)` revert data.
pub fn error_string(msg: &str) -> Vec<u8> {
    let bytes = msg.as_bytes();
    let padded = bytes.len().div_ceil(32) * 32;
    let mut out = Vec::with_capacity(4 + 64 + padded);
    out.extend_from_slice(&selector("Error(string)"));
    out.extend_from_slice(&word_u256(U256::from(32u8)));
    out.extend_from_slice(&word_u256(U256::from(bytes.len())));
    out.extend_from_slice(bytes);
    out.resize(4 + 64 + padded, 0);
    out
}

/// Strict decoder for calldata made only of static words.
pub struct Args<'a>(pub &'a [u8]);

impl Args<'_> {
    fn word(&self, i: usize) -> Option<&[u8]> {
        self.0.get(i * 32..i * 32 + 32)
    }

    /// An `address` argument; rejects dirty upper bytes like Solidity does.
    pub fn address(&self, i: usize) -> Option<Address> {
        let w = self.word(i)?;
        if w[..12].iter().any(|&b| b != 0) {
            return None;
        }
        let mut a = [0u8; 20];
        a.copy_from_slice(&w[12..]);
        Some(Address(a))
    }

    pub fn u256(&self, i: usize) -> Option<U256> {
        U256::try_from_be_slice(self.word(i)?)
    }
}
