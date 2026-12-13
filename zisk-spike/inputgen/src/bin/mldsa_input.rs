//! Usage: mldsa_input <out.bin> <n_hashes> <k_sigs> [payload_len]
//! Fixed-seed ML-DSA-44 key (fips204 0.5), k signatures over distinct 32-byte messages, empty ctx.
//! Prints the expected public output as 8 LE u32 words (as ziskemu prints them).
use fips204::ml_dsa_44;
use fips204::traits::{KeyGen, SerDes, Signer, Verifier};
use tiny_keccak::{Hasher, Keccak};

fn keccak256(data: &[u8]) -> [u8; 32] {
    let mut k = Keccak::v256();
    k.update(data);
    let mut out = [0u8; 32];
    k.finalize(&mut out);
    out
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let n: u32 = a[2].parse().unwrap();
    let k: u32 = a[3].parse().unwrap();
    let plen: usize = a.get(4).map(|s| s.parse().unwrap()).unwrap_or(4096);
    let payload: Vec<u8> = (0..plen).map(|i| (i * 31 + 7) as u8).collect();

    let (pk, sk) = ml_dsa_44::KG::keygen_from_seed(&[0x42u8; 32]);
    let mut d = Vec::new();
    d.extend_from_slice(&n.to_le_bytes());
    d.extend_from_slice(&k.to_le_bytes());
    d.extend_from_slice(&(plen as u32).to_le_bytes());
    d.extend_from_slice(&payload);
    d.extend_from_slice(&pk.clone().into_bytes());
    for i in 0..k {
        let msg = keccak256(&i.to_le_bytes());
        let sig = sk.try_sign_with_seed(&[i as u8; 32], &msg, &[]).unwrap();
        assert!(pk.verify(&msg, &sig, &[]));
        d.extend_from_slice(&msg);
        d.extend_from_slice(&sig);
    }

    let mut h = keccak256(&payload);
    for _ in 0..n {
        h = keccak256(&h);
    }
    let mut fin = [0u8; 36];
    fin[..32].copy_from_slice(&h);
    fin[32..].copy_from_slice(&k.to_le_bytes());
    for w in keccak256(&fin).chunks(4) {
        print!("{:08x} ", u32::from_le_bytes(w.try_into().unwrap()));
    }
    println!();

    let mut f = Vec::new();
    f.extend_from_slice(&(d.len() as u64).to_le_bytes());
    f.extend_from_slice(&d);
    while f.len() % 8 != 0 {
        f.push(0);
    }
    std::fs::write(&a[1], f).unwrap();
}
