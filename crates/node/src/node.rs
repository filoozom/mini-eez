use alloy_primitives::{B256, keccak256};
use mini_stf::{State, Tx};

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

/// `keccak256(tx.encode())`, the L2 tx hash.
pub fn l2_hash(tx: &Tx) -> B256 {
    keccak256(tx.encode())
}
