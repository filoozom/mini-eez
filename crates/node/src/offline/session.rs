//! Interactive version of the socket-free integration test. Only disposable fixture accounts
//! exist here. Every action goes through the normal server, composer, Solidity and follower.
use super::*;
use anyhow::ensure;
use std::cell::RefCell;

thread_local! {
    static SESSION: RefCell<Option<Demo>> = const { RefCell::new(None) };
}

fn unit(n: u64) -> U256 {
    U256::from(n) * U256::from(10u64.pow(18))
}

pub(crate) fn request(req: Value) -> Result<Value> {
    let action = req["action"].as_str().context("missing action")?;
    SESSION.with_borrow_mut(|session| {
        if action == "start" {
            let mut demo = Demo::from_dump(
                include_str!("../../../../contracts/deployments/offline.json"),
                include_bytes!("../../../../contracts/deployments/offline-state.json"),
            )?;
            demo.reports = Some(explain::Reports::default());
            demo.act("deposit", unit(500))?;
            demo.act("fund", unit(300))?;
            *session = Some(demo);
        }
        let demo = session.as_mut().context("start the rollup first")?;
        let mut receipt = Value::Null;
        if !matches!(action, "start" | "state") {
            let amount = U256::from_str_radix(req["amount"].as_str().context("amount in wei")?, 10)?;
            ensure!(amount > U256::ZERO && amount <= unit(1_000_000), "Enter an amount between 1 wei and 1,000,000 A.");
            receipt = demo.act(action, amount)?;
        }
        demo.snapshot(receipt)
    })
}

impl Demo {
    fn user() -> Signer {
        Signer::from_seed(&[0x11; 32])
    }

    fn allowance(&self, token: Address, spender: Address, amount: U256) -> Result<()> {
        let owner = l1::address_of(&key(3));
        for (fn_name, to) in [("mint(address,uint256)", owner), ("approve(address,uint256)", spender)] {
            let raw = self.raw(token, call_words(fn_name, &[word_addr(to), word_u256(amount)]), 0)?;
            let h = self.server.rpc.send_raw(&raw)?;
            ensure!(self.server.rpc.receipt(h)?.context("missing faucet receipt")?["status"] == "0x1", "faucet failed");
        }
        Ok(())
    }

    fn act(&mut self, action: &str, amount: U256) -> Result<Value> {
        let rpc = &self.server.rpc;
        let d = &self.server.d;
        let (a, b, amm, app) = (
            as_addr(&d.json["tokenA"])?,
            as_addr(&d.json["tokenB"])?,
            as_addr(&d.json["amm"])?,
            as_addr(&d.json["l1Demo"])?,
        );
        let user = Self::user();
        let amt = word_u256(amount);
        let who = if matches!(action, "demo" | "fund") { app } else { to_l1(user.address()) };
        let hash = match action {
            "deposit" | "fund" => {
                let (to, data) = if action == "deposit" {
                    (d.vault, call_words("deposit(address,uint256,address)", &[word_addr(a), amt, word_addr(who)]))
                } else {
                    (app, call_words("fund(address,uint256)", &[word_addr(a), amt]))
                };
                self.allowance(a, to, amount)?;
                self.send("eth_sendRawTransaction", &self.raw(to, data, 0)?)?
            }
            "swap" | "stale" | "demo" => {
                let available = self
                    .follower
                    .state
                    .balance(to_l2(a), to_l2(who))
                    .map_err(|_| anyhow::anyhow!("missing balance"))?;
                ensure!(amount <= available, "Insufficient token A balance.");
                let quote = U256::from_be_slice(&rpc.eth_call(
                    amm,
                    &call_words("getAmountOut(address,uint256)", &[word_addr(a), amt]),
                    "latest",
                )?);
                ensure!(!quote.is_zero(), "This amount would yield zero B.");
                if action == "demo" {
                    let min = quote * U256::from(99) / U256::from(100);
                    let data = call_words(
                        "roundTrip(address,address,uint256,uint256)",
                        &[word_addr(a), word_addr(b), amt, word_u256(min)],
                    );
                    self.send("eth_sendRawTransaction", &self.raw(app, data, 0)?)?
                } else {
                    let bps = if action == "stale" { 1000 } else { 100 };
                    let ops = round_trip_ops(rpc, &d.json, user.address(), amount, bps)?;
                    let nonce =
                        self.follower.state.nonce(user.address()).map_err(|_| anyhow::anyhow!("missing nonce"))?;
                    let raw = user.sign(&d.domain(), to_l2(d.vault), TxBody { nonce, ops }).encode();
                    if action == "stale" {
                        self.allowance(a, amm, unit(2000))?;
                        let swap = call_words(
                            "swapExactIn(address,uint256,uint256,address)",
                            &[word_addr(a), word_u256(unit(2000)), [0; 32], word_addr(l1::address_of(&key(3)))],
                        );
                        let mover = self.raw(amm, swap, 0)?;
                        self.chain.lock().unwrap().move_price = Some(mover);
                    }
                    self.send("mini_sendTransaction", &raw)?
                }
            }
            _ => bail!("unknown session action"),
        };
        let mut receipt = self.wait(hash)?;
        receipt["hash"] = json!(hash);
        Ok(receipt)
    }

    fn snapshot(&mut self, receipt: Value) -> Result<Value> {
        let d = &self.server.d;
        let rpc = &self.server.rpc;
        let (a, b, amm, app) = (
            as_addr(&d.json["tokenA"])?,
            as_addr(&d.json["tokenB"])?,
            as_addr(&d.json["amm"])?,
            as_addr(&d.json["l1Demo"])?,
        );
        let f = &self.follower;
        let hash = f.block_hash()?;
        let root = root_of(&f.state);
        ensure!(follower::l1_root_at(rpc, d, json!({"blockHash":hash}))? == root, "settled root mismatch");
        let account = |who: Address| -> Result<Value> {
            let read = |token| {
                f.state
                    .balance(to_l2(token), to_l2(who))
                    .map(|n| n.to_string())
                    .map_err(|_| anyhow::anyhow!("missing balance path"))
            };
            Ok(json!({"address":who,"a":read(a)?,"b":read(b)?}))
        };
        let reserve = |sig| -> Result<String> {
            Ok(U256::from_be_slice(&rpc.eth_call(amm, &call_words(sig, &[]), "latest")?).to_string())
        };
        let (r0, r1) = (reserve("reserve0()")?, reserve("reserve1()")?);
        let (ra, rb) = if a < b { (r0, r1) } else { (r1, r0) };
        let inventory = check::inventory(rpc, d, hash, &f.state)?;
        let reports = self.reports.as_mut().context("no trace")?;
        let batches = std::mem::take(&mut reports.batches);
        Ok(json!({"source":"Browser EVM","root":root,"l1Block":f.height,"registry":d.eez,
            "initialRoot":d.initial_root,"blockHash":hash,
            "chainId":d.chain_id,"rollupId":d.rollup_id,"vault":d.vault,"inventory":inventory,
            "pool":{"address":amm,"a":ra,"b":rb}, "user":account(to_l1(Self::user().address()))?,
            "demo":account(app)?, "batches":batches, "receipt":receipt}))
    }
}
