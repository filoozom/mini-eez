//! Browser entry point. The Web Worker supplies only local WASI clocks, random bytes and stdio.
#![cfg(target_os = "wasi")]
// Several shared modules also expose CLI-only entry points.
#![allow(dead_code)]
mod calls;
mod check;
mod explain;
mod follower;
mod gateway;
mod l1;
mod live;
mod node;
mod offline;
mod server;
mod sim;
mod wasm_io;

use alloy_primitives::{Address, B256, U256, hex};
use anyhow::{Context, Result, bail};
use calls::{call_words, round_trip_ops, word_addr, word_u256};
use l1::{Deployment, Rpc, as_addr, as_b256, as_u256, root_of};
use mini_stf::{TxBody, crypto::signing::Signer};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn invoke(command: Value) -> Result<Value> {
    match command["action"].as_str() {
        Some("live" | "build" | "finish") => live::request(command),
        _ => offline::session::request(command),
    }
}
