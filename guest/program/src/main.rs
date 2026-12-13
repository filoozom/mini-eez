//! eez-mini Zisk guest. Input: the mini-core witness (one `read_slice` frame).
//! Public output: the 32-byte EEZ `publicInputsHash` of the batch.
//! An invalid witness panics, so no proof (and no output) exists for it.
#![no_main]
ziskos::entrypoint!(main);

fn main() {
    let witness = ziskos::io::read_slice();
    match mini_core::prove(&witness) {
        Ok(public_inputs_hash) => ziskos::io::commit_slice(&public_inputs_hash),
        Err(e) => panic!("eez-mini: invalid witness: {e:?}"),
    }
}
