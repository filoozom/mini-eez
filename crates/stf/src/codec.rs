//! Canonical binary encoding of transactions. (The state has no byte encoding: it is committed
//! by its Merkle root, and witnesses are `mini-trie` partial tries.)
//!
//! All integers are big-endian and fixed width. `addr` is 20 raw bytes, `u256` is 32 bytes.
//! Every value has exactly one encoding; decoding rejects anything else (unknown tags,
//! trailing bytes).
//!
//! ```text
//! TxBody  = nonce:u64  k:u32 Op*k
//! Op      = 0x00 token:addr to:addr Value          Transfer
//!         | 0x01 target:addr len:u32 data[len]     L1Call
//!         | 0x02 token:addr Value Dest             BridgeOut
//!         | 0x03 token:addr Value                  BridgeIn
//! Value   = 0x00 amount:u256                       Literal
//!         | 0x01 op_index:u16 word:u16             ResultWord
//! Dest    = 0x00                                   OwnProxy
//!         | 0x01 addr                              L1Address
//!
//! Tx      = TxBody public_key[1312] sig[2420]      ML-DSA-44 auth, no tag
//! ```

use crate::*;
use alloc::boxed::Box;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DecodeError {
    UnexpectedEnd,
    TrailingBytes,
    BadVersion,
    BadTag,
    /// A malformed or non-canonical witness trie (`mini_trie::DecodeError`).
    NonCanonical,
}

// ---------------------------------------------------------------- writing

fn put_len(out: &mut Vec<u8>, len: usize) {
    let len = u32::try_from(len).expect("list longer than u32::MAX");
    out.extend_from_slice(&len.to_be_bytes());
}

fn put_u256(out: &mut Vec<u8>, v: &U256) {
    out.extend_from_slice(&v.to_be_bytes::<32>());
}

fn put_value(out: &mut Vec<u8>, v: &Value) {
    match v {
        Value::Literal(x) => {
            out.push(0);
            put_u256(out, x);
        }
        Value::ResultWord { op_index, word } => {
            out.push(1);
            out.extend_from_slice(&op_index.to_be_bytes());
            out.extend_from_slice(&word.to_be_bytes());
        }
    }
}

fn put_op(out: &mut Vec<u8>, op: &Op) {
    match op {
        Op::Transfer { token, to, amount } => {
            out.push(0);
            out.extend_from_slice(&token.0);
            out.extend_from_slice(&to.0);
            put_value(out, amount);
        }
        Op::L1Call { target, data } => {
            out.push(1);
            out.extend_from_slice(&target.0);
            put_len(out, data.len());
            out.extend_from_slice(data);
        }
        Op::BridgeOut {
            token,
            amount,
            dest,
        } => {
            out.push(2);
            out.extend_from_slice(&token.0);
            put_value(out, amount);
            match dest {
                Dest::OwnProxy => out.push(0),
                Dest::L1Address(a) => {
                    out.push(1);
                    out.extend_from_slice(&a.0);
                }
            }
        }
        Op::BridgeIn { token, amount } => {
            out.push(3);
            out.extend_from_slice(&token.0);
            put_value(out, amount);
        }
    }
}

impl TxBody {
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::new();
        self.encode_into(&mut out);
        out
    }

    fn encode_into(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.nonce.to_be_bytes());
        put_len(out, self.ops.len());
        for op in &self.ops {
            put_op(out, op);
        }
    }

    pub fn decode(bytes: &[u8]) -> Result<Self, DecodeError> {
        let mut r = Reader(bytes);
        let body = r.body()?;
        r.finish()?;
        Ok(body)
    }
}

impl Tx {
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::new();
        self.body.encode_into(&mut out);
        out.extend_from_slice(&self.auth.public_key[..]);
        out.extend_from_slice(&self.auth.sig[..]);
        out
    }

    pub fn decode(bytes: &[u8]) -> Result<Self, DecodeError> {
        let mut r = Reader(bytes);
        let body = r.body()?;
        let auth = Auth {
            public_key: Box::new(r.array()?),
            sig: Box::new(r.array()?),
        };
        r.finish()?;
        Ok(Tx { body, auth })
    }
}

// ---------------------------------------------------------------- reading

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], DecodeError> {
        if self.0.len() < n {
            return Err(DecodeError::UnexpectedEnd);
        }
        let (head, tail) = self.0.split_at(n);
        self.0 = tail;
        Ok(head)
    }

    fn array<const N: usize>(&mut self) -> Result<[u8; N], DecodeError> {
        let mut a = [0u8; N];
        a.copy_from_slice(self.take(N)?);
        Ok(a)
    }

    fn u8(&mut self) -> Result<u8, DecodeError> {
        Ok(self.take(1)?[0])
    }
    fn u16(&mut self) -> Result<u16, DecodeError> {
        Ok(u16::from_be_bytes(self.array()?))
    }
    fn u32(&mut self) -> Result<u32, DecodeError> {
        Ok(u32::from_be_bytes(self.array()?))
    }
    fn u64(&mut self) -> Result<u64, DecodeError> {
        Ok(u64::from_be_bytes(self.array()?))
    }
    fn addr(&mut self) -> Result<Address, DecodeError> {
        Ok(Address(self.array()?))
    }
    fn u256(&mut self) -> Result<U256, DecodeError> {
        Ok(U256::from_be_bytes(self.array::<32>()?))
    }

    fn value(&mut self) -> Result<Value, DecodeError> {
        match self.u8()? {
            0 => Ok(Value::Literal(self.u256()?)),
            1 => Ok(Value::ResultWord {
                op_index: self.u16()?,
                word: self.u16()?,
            }),
            _ => Err(DecodeError::BadTag),
        }
    }

    fn op(&mut self) -> Result<Op, DecodeError> {
        Ok(match self.u8()? {
            0 => Op::Transfer {
                token: self.addr()?,
                to: self.addr()?,
                amount: self.value()?,
            },
            1 => {
                let target = self.addr()?;
                let len = self.u32()? as usize;
                Op::L1Call {
                    target,
                    data: self.take(len)?.to_vec(),
                }
            }
            2 => {
                let (token, amount) = (self.addr()?, self.value()?);
                let dest = match self.u8()? {
                    0 => Dest::OwnProxy,
                    1 => Dest::L1Address(self.addr()?),
                    _ => return Err(DecodeError::BadTag),
                };
                Op::BridgeOut {
                    token,
                    amount,
                    dest,
                }
            }
            3 => Op::BridgeIn {
                token: self.addr()?,
                amount: self.value()?,
            },
            _ => return Err(DecodeError::BadTag),
        })
    }

    fn body(&mut self) -> Result<TxBody, DecodeError> {
        let nonce = self.u64()?;
        let mut ops = Vec::new();
        for _ in 0..self.u32()? {
            ops.push(self.op()?);
        }
        Ok(TxBody { nonce, ops })
    }

    fn finish(self) -> Result<(), DecodeError> {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(DecodeError::TrailingBytes)
        }
    }
}
