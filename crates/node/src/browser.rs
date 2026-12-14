//! Chiado browser entry point for replay, local key checks, building and verifying batches.
#![cfg(target_os = "wasi")]
// Several shared modules also expose CLI-only entry points.
#![allow(dead_code)]
mod calls;
mod check;
mod explain;
mod follower;
mod function;
mod gateway;
mod l1;
mod live;
mod node;
mod program;
mod sim;
mod wasm_io;

use alloy_primitives::{Address, U256, hex};
use anyhow::{Context, Result, bail};
use calls::{call_words, word_addr, word_u256};
use l1::{Deployment, as_addr, as_b256, root_of};
use mini_stf::crypto::signing::Signer;
use serde_json::{Value, json};

fn invoke(command: Value) -> Result<Value> {
    live::request(command)
}
