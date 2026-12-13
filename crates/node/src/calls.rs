use alloy_primitives::{Address, U256};

pub(crate) fn call_words(sig: &str, words: &[[u8; 32]]) -> Vec<u8> {
    let mut d = mini_stf::abi::selector(sig).to_vec();
    words.iter().for_each(|w| d.extend_from_slice(w));
    d
}

pub(crate) fn word_addr(a: Address) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[12..].copy_from_slice(a.as_slice());
    w
}

pub(crate) fn word_u256(v: U256) -> [u8; 32] {
    v.to_be_bytes()
}
