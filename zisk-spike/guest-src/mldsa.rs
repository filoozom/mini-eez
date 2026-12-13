//! eez-mini Zisk spike guest: N keccak256 + K ML-DSA-44 (FIPS 204, `fips204` crate) verifications.
//!
//! Input (single raw frame, little-endian):
//!   u32 n_hashes | u32 k_sigs | u32 payload_len | payload | pk (1312 B)
//!   then k_sigs times: msg (32 B) | sig (2420 B)          (context = empty)
//! Public output: 32-byte digest = keccak256(h || u32 LE ok_count), where
//!   h = keccak256^(n+1)(payload).
#![no_main]
ziskos::entrypoint!(main);

use fips204::ml_dsa_44;
use fips204::traits::{SerDes, Verifier};
use tiny_keccak::{Hasher, Keccak};

fn keccak256(data: &[u8]) -> [u8; 32] {
    let mut k = Keccak::v256();
    k.update(data);
    let mut out = [0u8; 32];
    k.finalize(&mut out);
    out
}

fn main() {
    let input = ziskos::io::read_slice();
    let mut pos = 0usize;
    let mut take = |n: usize| {
        let s = &input[pos..pos + n];
        pos += n;
        s
    };
    let u32le = |b: &[u8]| u32::from_le_bytes(b.try_into().unwrap());

    let n = u32le(take(4));
    let k = u32le(take(4));
    let plen = u32le(take(4)) as usize;
    let payload = take(plen);

    let mut h = keccak256(payload);
    for _ in 0..n {
        h = keccak256(&h);
    }

    let pk_bytes: [u8; ml_dsa_44::PK_LEN] = take(ml_dsa_44::PK_LEN).try_into().unwrap();
    let pk = ml_dsa_44::PublicKey::try_from_bytes(pk_bytes).expect("bad pk");
    let mut ok_count: u32 = 0;
    for _ in 0..k {
        let msg = take(32);
        let sig: [u8; ml_dsa_44::SIG_LEN] = take(ml_dsa_44::SIG_LEN).try_into().unwrap();
        if pk.verify(msg, &sig, &[]) {
            ok_count += 1;
        }
    }

    let mut fin = [0u8; 36];
    fin[..32].copy_from_slice(&h);
    fin[32..].copy_from_slice(&ok_count.to_le_bytes());
    ziskos::io::commit_slice(&keccak256(&fin));
}
