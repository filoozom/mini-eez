//! Generates Zisk input files for the spike guest.
//! Usage: inputgen <out.bin> <n_hashes> <ecdsa 0|1> <mldsa 0|1> [payload_len]
//! Output file uses the ZiskStdin frame format: u64 LE length | data | zero pad to 8.
use k256::ecdsa::{signature::hazmat::PrehashSigner, Signature, SigningKey};
use ml_dsa::{KeyGen, MlDsa44};
use tiny_keccak::{Hasher, Keccak};

fn keccak256(data: &[u8]) -> [u8; 32] {
    let mut k = Keccak::v256();
    k.update(data);
    let mut out = [0u8; 32];
    k.finalize(&mut out);
    out
}

fn put_lv(buf: &mut Vec<u8>, d: &[u8]) {
    buf.extend_from_slice(&(d.len() as u32).to_le_bytes());
    buf.extend_from_slice(d);
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let out = &a[1];
    let n: u32 = a[2].parse().unwrap();
    let do_ecdsa: u32 = a[3].parse().unwrap();
    let do_mldsa: u32 = a[4].parse().unwrap();
    let payload_len: usize = a.get(5).map(|s| s.parse().unwrap()).unwrap_or(4096);

    let payload: Vec<u8> = (0..payload_len).map(|i| (i * 31 + 7) as u8).collect();
    let msg = b"eez-mini batch 42: transfer 10 to 0xabc".to_vec();

    let mut d = Vec::new();
    d.extend_from_slice(&n.to_le_bytes());
    d.extend_from_slice(&do_ecdsa.to_le_bytes());
    d.extend_from_slice(&do_mldsa.to_le_bytes());
    put_lv(&mut d, &payload);

    if do_ecdsa != 0 {
        let sk = SigningKey::from_bytes(&[0x42u8; 32].into()).unwrap();
        let sig: Signature = sk.sign_prehash(&keccak256(&msg)).unwrap();
        let pk = sk.verifying_key().to_encoded_point(true);
        d.extend_from_slice(pk.as_bytes());
        d.extend_from_slice(&sig.to_bytes());
        put_lv(&mut d, &msg);
    }
    if do_mldsa != 0 {
        let mut rng = rand::thread_rng();
        let kp = MlDsa44::key_gen(&mut rng);
        let sig = kp.signing_key().sign_deterministic(&msg, &[]).unwrap();
        put_lv(&mut d, &kp.verifying_key().encode());
        put_lv(&mut d, &sig.encode());
        put_lv(&mut d, &msg);
    }

    // Expected public output (assuming all requested signatures verify).
    let mut h = keccak256(&payload);
    for _ in 0..n {
        h = keccak256(&h);
    }
    let mut fin = [0u8; 34];
    fin[..32].copy_from_slice(&h);
    fin[32] = (do_ecdsa != 0) as u8;
    fin[33] = (do_mldsa != 0) as u8;
    let exp = keccak256(&fin);
    // print as the emulator does: 8 little-endian u32 words
    for w in exp.chunks(4) {
        print!("{:08x} ", u32::from_le_bytes(w.try_into().unwrap()));
    }
    println!();

    // ZiskStdin frame
    let mut f = Vec::new();
    f.extend_from_slice(&(d.len() as u64).to_le_bytes());
    f.extend_from_slice(&d);
    while f.len() % 8 != 0 {
        f.push(0);
    }
    std::fs::write(out, f).unwrap();
}
