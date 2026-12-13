use crate::l1::{self, Rpc, as_addr, as_b256, as_u256};
use alloy_primitives::{Address, B256, U256, hex};
use anyhow::{Context, Result};
use mini_stf::{Dest, Op, Value as V};
use serde_json::{Value, json};

/// The demo L2→L1→L2 round trip in one tx: BridgeOut(A → own proxy), approve(AMM),
/// swapExactIn(A → B, to own proxy), approve(vault, quote), BridgeIn(B, ResultWord(swap, 0)).
pub(crate) fn round_trip_ops(
    node: &Rpc,
    info: &Value,
    me: mini_stf::Address,
    amt: U256,
    slippage_bps: u64,
) -> Result<Vec<Op>> {
    let ta = as_addr(&info["tokenA"])?;
    let amm = as_addr(&info["amm"])?;
    // quote through the node's L1 front (eth_call passes through to L1)
    let quote_data = call_words("getAmountOut(address,uint256)", &[word_addr(ta), word_u256(amt)]);
    let quote = as_u256(&json!(hex::encode_prefixed(node.eth_call(amm, &quote_data, "latest")?)))?;
    round_trip_at_quote(info, me, amt, slippage_bps, quote)
}

/// Same signed operations for native RPC and a browser quote checked by the remote attester.
pub(crate) fn round_trip_at_quote(
    info: &Value,
    me: mini_stf::Address,
    amt: U256,
    slippage_bps: u64,
    quote: U256,
) -> Result<Vec<Op>> {
    let g = |k: &str| as_addr(&info[k]).with_context(|| format!("mini_info.{k}"));
    let (ta, tb, amm, vault, eez) = (g("tokenA")?, g("tokenB")?, g("amm")?, g("vault")?, g("eez")?);
    let rid = info["rollupId"].as_u64().context("rollupId")?;
    let init: B256 = as_b256(&info["proxyInitCodeHash"])?;
    let proxy = mini_codec::proxy_address(eez, l1::to_l1(me), rid, init);
    anyhow::ensure!(slippage_bps <= 10_000, "slippage must be between 0 and 10000 bps");
    let min_out = quote.checked_mul(U256::from(10_000 - slippage_bps)).context("quote too large")? / U256::from(10_000);
    let to2 = l1::to_l2;
    Ok(vec![
        Op::BridgeOut { token: to2(ta), amount: V::Literal(amt), dest: Dest::OwnProxy },
        Op::L1Call { target: to2(ta), data: call_words("approve(address,uint256)", &[word_addr(amm), word_u256(amt)]) },
        Op::L1Call {
            target: to2(amm),
            data: call_words(
                "swapExactIn(address,uint256,uint256,address)",
                &[word_addr(ta), word_u256(amt), word_u256(min_out), word_addr(proxy)],
            ),
        },
        Op::L1Call {
            target: to2(tb),
            data: call_words("approve(address,uint256)", &[word_addr(vault), word_u256(quote)]),
        },
        Op::BridgeIn { token: to2(tb), amount: V::ResultWord { op_index: 2, word: 0 } },
    ])
}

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
