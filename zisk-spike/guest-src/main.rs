//! eez-mini Zisk spike guest.
//!
//! Input (single raw frame, little-endian):
//!   u32 n_hashes | u32 do_ecdsa | u32 do_mldsa | u32 payload_len | payload
//!   if do_ecdsa: 33B compressed pubkey | 64B sig (r||s) | u32 msg_len | msg
//!   if do_mldsa: u32 vk_len | vk | u32 sig_len | sig | u32 msg_len | msg
//!
//! Work: h = keccak256(payload); repeat n_hashes times h = keccak256(h);
//!       verify ECDSA(secp256k1) over keccak256(msg) and/or ML-DSA-44 over msg.
//! Public output: 32-byte digest = keccak256(h || ecdsa_ok || mldsa_ok).
#![no_main]
ziskos::entrypoint!(main);

use tiny_keccak::{Hasher, Keccak};

fn keccak256(data: &[u8]) -> [u8; 32] {
    let mut k = Keccak::v256();
    k.update(data);
    let mut out = [0u8; 32];
    k.finalize(&mut out);
    out
}

struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn bytes(&mut self, n: usize) -> &'a [u8] {
        let s = &self.buf[self.pos..self.pos + n];
        self.pos += n;
        s
    }
    fn u32(&mut self) -> u32 {
        u32::from_le_bytes(self.bytes(4).try_into().unwrap())
    }
    fn lv(&mut self) -> &'a [u8] {
        let n = self.u32() as usize;
        self.bytes(n)
    }
}

fn verify_ecdsa(pk: &[u8], sig: &[u8], msg: &[u8]) -> bool {
    use k256::ecdsa::{signature::hazmat::PrehashVerifier, Signature, VerifyingKey};
    let Ok(vk) = VerifyingKey::from_sec1_bytes(pk) else { return false };
    let Ok(sig) = Signature::from_slice(sig) else { return false };
    let prehash = keccak256(msg);
    vk.verify_prehash(&prehash, &sig).is_ok()
}

fn verify_mldsa(vk: &[u8], sig: &[u8], msg: &[u8]) -> bool {
    use ml_dsa::{EncodedSignature, EncodedVerifyingKey, MlDsa44, Signature, VerifyingKey};
    let Ok(vk_enc) = EncodedVerifyingKey::<MlDsa44>::try_from(vk) else { return false };
    let vk = VerifyingKey::<MlDsa44>::decode(&vk_enc);
    let Ok(sig_enc) = EncodedSignature::<MlDsa44>::try_from(sig) else { return false };
    let Some(sig) = Signature::<MlDsa44>::decode(&sig_enc) else { return false };
    vk.verify_with_context(msg, &[], &sig)
}

fn main() {
    let input = ziskos::io::read_slice();
    let mut r = Reader { buf: &input, pos: 0 };
    let n = r.u32();
    let do_ecdsa = r.u32() != 0;
    let do_mldsa = r.u32() != 0;
    let payload = r.lv();

    let mut h = keccak256(payload);
    for _ in 0..n {
        h = keccak256(&h);
    }

    let ecdsa_ok = if do_ecdsa {
        let pk = r.bytes(33);
        let sig = r.bytes(64);
        let msg = r.lv();
        verify_ecdsa(pk, sig, msg)
    } else {
        false
    };

    let mldsa_ok = if do_mldsa {
        let vk = r.lv();
        let sig = r.lv();
        let msg = r.lv();
        verify_mldsa(vk, sig, msg)
    } else {
        false
    };

    let mut fin = [0u8; 34];
    fin[..32].copy_from_slice(&h);
    fin[32] = ecdsa_ok as u8;
    fin[33] = mldsa_ok as u8;
    let digest = keccak256(&fin);
    ziskos::io::commit_slice(&digest);
}
