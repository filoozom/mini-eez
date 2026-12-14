//! Run the actual compiled Solidity runtime locally to discover the ordered calls.
//! The editor's account callbacks use the current replayed Rust ledger, so a later
//! branch can depend on a balance read earlier in the very same function. The
//! isolated attester only gets the resulting typed plan, creation hash and witness.
use crate::calls::{call_words, word_addr, word_u256};
use crate::l1::{Deployment, as_addr, as_b256, as_bytes, to_l2};
use alloy_primitives::{Address, Bytes, U256, keccak256};
use anyhow::{Result, bail, ensure};
use mini_core::BatchBuilder;
use mini_stf::{BRIDGE, LEDGER, State, abi::selector};
use revm::bytecode::Bytecode;
use revm::context::{BlockEnv, CfgEnv, Context, TxEnv};
use revm::context_interface::ContextTr;
use revm::database::InMemoryDB;
use revm::interpreter::{CallInputs, CallOutcome, CallScheme, Gas, InstructionResult, InterpreterResult};
use revm::primitives::hardfork::SpecId;
use revm::state::AccountInfo;
use revm::{InspectSystemCallEvm, Inspector, MainBuilder};
use serde_json::{Value, json};

struct Calls {
    account: Address,
    program: Address,
    vault: Address,
    tokens: [Address; 2],
    builder: BatchBuilder,
    steps: Vec<Value>,
    error: Option<String>,
    entered: bool,
    persistent: bool,
    faucet: [U256; 2],
    deposited: [U256; 2],
}

impl Calls {
    fn record(&mut self, data: &[u8]) -> Result<Vec<u8>> {
        ensure!(self.steps.len() < 8, "Use at most eight calls, including faucet requests.");
        ensure!(matches!(data.len(), 68 | 100), "Unknown function arguments.");
        let (sig, args) = data.split_at(4);
        let token = Address::from_slice(&args[12..32]);
        let Some(t) = self.tokens.iter().position(|a| *a == token) else { bail!("Choose token A or B.") };
        let symbol = ["A", "B"][t];
        let op = if sig == selector("mint(address,uint256)") {
            0
        } else if sig == selector("deposit(address,uint256)") {
            1
        } else if sig == selector("balanceOf(address,address)") {
            2
        } else if sig == selector("transfer(address,address,uint256)") {
            3
        } else if sig == selector("withdraw(address,uint256)") {
            4
        } else {
            bail!("Use only the documented l1 and l2 methods.")
        };
        ensure!(args.len() == if op == 3 { 96 } else { 64 }, "Wrong number of arguments.");
        let n = if op == 2 { U256::ZERO } else { U256::from_be_slice(&args[args.len() - 32..]) };
        ensure!(
            (op == 2 || !n.is_zero()) && n <= U256::from(10u128.pow(24)),
            "Enter a positive amount up to one million tokens. ONE equals one token."
        );
        let mut step = json!({"op":op,"token":symbol,"amount":n.to_string()});
        if op == 2 || op == 3 {
            let to = Address::from_slice(&args[44..64]);
            ensure!(!to.is_zero(), "Choose a nonzero L2 address.");
            if to == self.account {
                ensure!(
                    op == 2,
                    "A transfer needs a recipient other than msg.sender. Leave tokens here by omitting the transfer."
                );
            } else {
                step["to"] = json!(to.to_checksum(None));
            }
        }
        let (source, target, data) = match op {
            0 => {
                self.faucet[t] += n;
                self.steps.push(step);
                return Ok(vec![]);
            }
            1 | 4 => {
                let method = if op == 1 {
                    ensure!(n <= self.faucet[t], "Mint enough {symbol} with l1.mint before depositing.");
                    self.faucet[t] -= n;
                    self.deposited[t] += n;
                    "mint(address,address,uint256)"
                } else {
                    if !self.persistent {
                        ensure!(n <= self.deposited[t], "Deposit enough {symbol} before withdrawing.");
                        self.deposited[t] -= n;
                    }
                    "burn(address,address,uint256)"
                };
                (self.vault, BRIDGE, call_words(method, &[word_addr(token), word_addr(self.account), word_u256(n)]))
            }
            _ => {
                if op == 3 && !self.persistent {
                    ensure!(
                        n <= self.deposited[t],
                        "Deposit enough {symbol} before transferring. The function can spend only its own deposit."
                    );
                    self.deposited[t] -= n;
                }
                (self.account, LEDGER, data.to_vec())
            }
        };
        let entry = self.builder.push_l1_call(to_l2(source), target, data);
        if self.persistent && (op == 3 || op == 4) && !entry.success {
            bail!(
                "Step {} failed. Check the recipient and available {symbol} in your wallet account on L2.",
                self.steps.len() + 1
            );
        }
        ensure!(entry.success, "L2 call {} failed. Check the recipient and amount.", self.steps.len() + 1);
        self.steps.push(step);
        Ok(if op == 1 || op == 4 { vec![] } else { entry.returnData.to_vec() })
    }
}

impl<C: ContextTr> Inspector<C> for Calls {
    fn call(&mut self, ctx: &mut C, inputs: &mut CallInputs) -> Option<CallOutcome> {
        if !self.entered && inputs.target_address == self.program && inputs.caller == self.account {
            self.entered = true;
            inputs.gas_limit = inputs.gas_limit.min(1_000_000);
            return None;
        }
        let result = if inputs.caller != self.program
            || inputs.target_address != self.account
            || inputs.bytecode_address != self.account
            || inputs.scheme != CallScheme::Call
            || inputs.is_static
            || inputs.transfers_value()
        {
            Err(anyhow::anyhow!("Only calls to the supplied account are supported."))
        } else {
            self.record(&inputs.input.bytes(ctx))
        };
        let (status, bytes) = match result {
            Ok(data) => (InstructionResult::Return, Bytes::from(data)),
            Err(e) => {
                self.error = Some(e.to_string());
                (InstructionResult::Revert, Bytes::new())
            }
        };
        Some(CallOutcome::new(
            InterpreterResult::new(status, bytes, Gas::new(inputs.gas_limit)),
            inputs.return_memory_offset.clone(),
        ))
    }
}

pub fn discover(d: &Deployment, state: &State, req: &Value) -> Result<Value> {
    let wallet = as_addr(&req["wallet"])?;
    let nonce = as_b256(&req["nonce"])?;
    let creation = as_bytes(&req["creation"])?;
    let runtime = as_bytes(&req["runtime"])?;
    ensure!(
        (1..=8192).contains(&creation.len())
            && (1..=creation.len()).contains(&runtime.len())
            && creation.ends_with(&runtime),
        "Unexpected Solidity deployment bytecode."
    );
    let hash = keccak256(&creation);
    let persistent = req["kind"] == "persistent";
    let (account, program) = d.function_addresses(wallet, nonce, hash, persistent)?;
    let mut trace = Calls {
        account,
        program,
        vault: d.vault,
        tokens: [as_addr(&d.json["tokenA"])?, as_addr(&d.json["tokenB"])?],
        builder: BatchBuilder::new(state.clone(), d.domain()),
        steps: vec![],
        error: None,
        entered: false,
        persistent,
        faucet: [U256::ZERO; 2],
        deposited: [U256::ZERO; 2],
    };
    let mut db = InMemoryDB::default();
    let codehash = keccak256(&runtime);
    // A nonempty account lets Solidity's EXTCODESIZE guard reach the callback
    // inspector. It never executes account bytecode in this local discovery pass.
    for (address, data) in [(program, runtime), (account, vec![0])] {
        let code = Bytecode::new_raw(data.into());
        db.insert_account_info(
            address,
            AccountInfo { code_hash: code.hash_slow(), code: Some(code), ..Default::default() },
        );
    }
    let ctx =
        Context::<BlockEnv, TxEnv, CfgEnv, _>::new(db, SpecId::OSAKA).modify_cfg_chained(|c| c.chain_id = d.chain_id);
    let mut evm = ctx.build_mainnet_with_inspector(&mut trace);
    let run = evm
        .inspect_system_call_with_caller(account, program, Bytes::copy_from_slice(&selector("executeCrossChain()")))
        .map_err(|_| anyhow::anyhow!("Unable to run the compiled function locally."))?;
    drop(evm);
    if let Some(message) = trace.error {
        bail!("{message}")
    }
    if !run.result.is_success() {
        let bytes = run.result.output().map(|b| b.as_ref()).unwrap_or_default();
        if bytes.starts_with(&[8, 195, 121, 160]) {
            bail!("The function reverted. {}", crate::sim::revert_text(bytes));
        }
        bail!("The function reverted or used too much gas. Check arithmetic, loops and require conditions.");
    }
    ensure!(!trace.steps.is_empty(), "The function must make at least one L2 call.");
    for (i, symbol) in ["A", "B"].into_iter().enumerate() {
        ensure!(trace.faucet[i].is_zero(), "Deposit all the {symbol} you mint in this run.");
        ensure!(
            persistent || trace.deposited[i].is_zero(),
            "Send or withdraw every {symbol} you deposit. This account runs only once."
        );
    }
    Ok(json!({"creationHash":hash,"runtimeHash":codehash,"steps":trace.steps}))
}
