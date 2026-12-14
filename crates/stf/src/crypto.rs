//! Hashing and transaction authentication with ML-DSA-44 (SPEC §4).

use crate::*;
use fips204::ml_dsa_44;
use fips204::traits::{SerDes, Verifier};
use sha3::{Digest, Keccak256};

pub const SIGNING_DOMAIN: &[u8] = b"eez-mini/tx/v2";

pub fn keccak256(data: &[u8]) -> [u8; 32] {
    Keccak256::digest(data).into()
}

/// `keccak256("eez-mini/tx/v2" ‖ chain_id_be8 ‖ registry ‖ vault_l1 ‖ rollup_id_be8 ‖
/// canonical_encoding(body))`.
pub fn signing_hash(d: &Domain, vault_l1: Address, body: &TxBody) -> [u8; 32] {
    let mut h = Keccak256::new();
    h.update(SIGNING_DOMAIN);
    h.update(d.chain_id.to_be_bytes());
    h.update(d.registry.0);
    h.update(vault_l1.0);
    h.update(d.rollup_id.to_be_bytes());
    h.update(body.encode());
    h.finalize().into()
}

/// `keccak256(public_key)[12..]`.
pub fn address_of(public_key: &[u8; PUBLIC_KEY_LEN]) -> Address {
    let mut a = [0u8; 20];
    a.copy_from_slice(&keccak256(public_key)[12..]);
    Address(a)
}

/// Verifies the transaction's signature for this domain and vault and returns the sender.
pub fn recover_sender(d: &Domain, vault_l1: Address, tx: &Tx) -> Option<Address> {
    let msg = signing_hash(d, vault_l1, &tx.body);
    let pk = ml_dsa_44::PublicKey::try_from_bytes(*tx.auth.public_key).ok()?;
    pk.verify(&msg, &tx.auth.sig, &[])
        .then(|| address_of(&tx.auth.public_key))
}

/// Key handling and signing, for tests and the node.
#[cfg(feature = "signing")]
pub mod signing {
    use super::*;
    use alloc::boxed::Box;
    use fips204::traits::{KeyGen, Signer as _};

    /// An ML-DSA-44 key pair derived from a 32-byte seed (FIPS 204 `KeyGen_internal`).
    #[derive(Clone)]
    pub struct Signer {
        public_key: Box<[u8; PUBLIC_KEY_LEN]>,
        secret: Box<ml_dsa_44::PrivateKey>,
    }

    impl Signer {
        pub fn from_seed(seed: &[u8; 32]) -> Self {
            let (pk, sk) = ml_dsa_44::KG::keygen_from_seed(seed);
            Signer {
                public_key: Box::new(pk.into_bytes()),
                secret: Box::new(sk),
            }
        }

        pub fn address(&self) -> Address {
            address_of(&self.public_key)
        }

        /// Local proof of possession. Transactions always use the empty ML-DSA context.
        /// Keep both the message and context fixed here and never return a signature.
        pub fn check_key(&self) -> bool {
            const CONTEXT: &[u8] = b"MinEEZ local key check v1";
            let Ok(key) = ml_dsa_44::PublicKey::try_from_bytes(*self.public_key) else {
                return false;
            };
            let message = self.address().0;
            self.secret
                .try_sign_with_seed(&[0; 32], &message, CONTEXT)
                .is_ok_and(|sig| key.verify(&message, &sig, CONTEXT))
        }

        /// Signs `body` for this domain and vault (deterministic: all-zero `rnd`).
        pub fn sign(&self, d: &Domain, vault_l1: Address, body: TxBody) -> Tx {
            let msg = signing_hash(d, vault_l1, &body);
            let sig = self
                .secret
                .try_sign_with_seed(&[0u8; 32], &msg, &[])
                .expect("ml-dsa signing");
            Tx {
                body,
                auth: Auth {
                    public_key: self.public_key.clone(),
                    sig: Box::new(sig),
                },
            }
        }
    }
}
