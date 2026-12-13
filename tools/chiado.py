#!/usr/bin/env python3
"""Deploy EEZ Mini on a loopback Chiado fork or on Chiado. Explicit live flag required.

Operator keys are never put on the command line, in a shell, or in build artifacts. Foundry
receives the deployment key only through its hidden interactive prompt. On a fork we use
impersonation, so there is no replayable signature for the real chain.
"""
import argparse
import errno
import json
import os
from pathlib import Path
import pty
import re
import select
import subprocess
import termios
import time

ROOT = Path(__file__).resolve().parents[1]
CONTRACTS = ROOT / "contracts"
BIN = str(ROOT / "target/release/mini-node")
NETWORK = "https://rpc.chiadochain.net"
FORK = "http://127.0.0.1:18865"
EEZ = "0x3B1d212f8f352c2D9334733aa31cF7546F15C239"
PROXY_HASH = "0x77efe20d2ac5e0fed4ae28ca7ff316140c26a8effce177da30afccd995a05741"
CAP = 50_000_000  # wei per gas, intentionally limited to the low-fee testnet
TIP = 1_000_000
ENV = {k: os.environ[k] for k in ("PATH", "HOME", "LANG") if k in os.environ}
ENV.update({"NO_COLOR": "1", "FOUNDRY_BYTECODE_HASH": "none", "FOUNDRY_EVM_VERSION": "osaka",
            "FOUNDRY_OUT": "out/chiado", "FOUNDRY_CACHE_PATH": "cache/chiado"})


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def operator():
    data = (ROOT / ".env").read_bytes()
    keys = re.findall(rb'''(?m)^\s*PRIVATE_KEY\s*=\s*["']?(?:0x)?([0-9a-fA-F]{64})["']?\s*$''', data)
    require(len(keys) == 1, "Expected one PRIVATE_KEY in eez-mini/.env")
    return b"0x" + keys[0]


def run(*args, env=None):
    return subprocess.check_output(args, cwd=CONTRACTS, env={**ENV, **(env or {})}, text=True).strip()


def interactive(args, key, env=None):
    """Feed exactly one private key only after Foundry requests a hidden key."""
    require(re.fullmatch(rb"0x[0-9a-fA-F]{64}", key), "Invalid private key format")
    pid, fd = pty.fork()
    if pid == 0:
        attrs = termios.tcgetattr(0)
        attrs[3] &= ~termios.ECHO
        termios.tcsetattr(0, termios.TCSANOW, attrs)
        os.chdir(CONTRACTS)
        os.execvpe(args[0], args, {**ENV, **(env or {})})
    transcript = bytearray()
    sent = False
    try:
        while True:
            if not select.select([fd], [], [], 360)[0]:
                raise SystemExit("Foundry timed out. Check receipts before continuing.")
            try:
                chunk = os.read(fd, 4096)
            except OSError as err:
                if err.errno != errno.EIO:
                    raise
                break
            if not chunk:
                break
            transcript.extend(chunk)
            if not sent and re.search(rb"(?i)enter (?:the )?private key(?: [0-9]+)?:", transcript):
                require(not termios.tcgetattr(fd)[3] & termios.ECHO, "Expected a hidden prompt")
                os.write(fd, key + b"\n")
                sent = True
    finally:
        os.close(fd)
    status = os.waitpid(pid, 0)[1]
    result = re.sub(rb"(?i)" + key[2:], b"[redacted]", bytes(transcript)).decode(errors="replace").strip()
    if status or not sent:
        # Keep diagnostics short and remove raw bytes before displaying any failure.
        result = re.sub(r"[a-fA-F0-9]{64,}", "[bytes]", result)
        raise SystemExit("Foundry did not complete. Inspect the chain before retrying.\n" + result[-800:])
    return result.rsplit("private key:", 1)[-1].strip()


def address(key):
    out = interactive(["cast", "wallet", "address", "--interactive"], key)
    found = re.findall(r"0x[0-9a-fA-F]{40}\b", out)
    require(len(found) == 1, "Cannot identify a unique public address")
    return found[0]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--addresses", action="store_true", help="show only the two public addresses")
    mode.add_argument("--fork", action="store_true", help="rehearse on an Anvil fork at 127.0.0.1:18865")
    mode.add_argument("--broadcast", action="store_true", help="spend test gas to deploy on network 10200")
    args = parser.parse_args()
    owner = address(operator())
    attester_file = ROOT / ".chiado-attester.key"
    require(not attester_file.is_symlink() and attester_file.stat().st_mode & 0o077 == 0, "Protect the signer key first")
    signer = address(attester_file.read_bytes().strip())
    require(owner != signer, "Use a separate test attester")
    print("Deployment owner", owner, "\nTest attester", signer, flush=True)
    if args.addresses:
        return
    deploy(owner, signer, args.broadcast)


def deploy(owner, signer, live):
    rpc = NETWORK if live else FORK
    tag = "chiado" if live else "rehearsal"
    relative = f"deployments/{tag}.json"
    path = CONTRACTS / relative
    work = ROOT / "e2e" / (".work-" + tag)
    require(not path.exists(), "Deployment file already exists. Verify it and resume manually instead of redeploying.")
    work.mkdir(parents=True, exist_ok=True)
    env = {"EEZ": EEZ, "PROOF_SIGNER": signer, "DEPLOYMENTS_FILE": relative,
           "VKEY": run("cast","keccak","eez-mini/chiado/v1/" + signer.lower()),
           "MINI_L1_RPC": rpc, "MINI_DEPLOYMENTS": str(path)}

    def cast(*parts):
        return run("cast", *parts, "--rpc-url", rpc)

    def call(target, sig, *parts):
        return cast("call", target, sig, *parts).split()[0]

    def show_receipt(receipt):
        require(int(receipt["status"], 16) == 1, "Deployment transaction reverted")
        summary = {k: receipt[k] for k in ("transactionHash", "blockNumber", "gasUsed", "effectiveGasPrice")}
        receipts.append(summary)
        (work / "receipts.json").write_text(json.dumps(receipts,indent=2) + "\n")

    def sign(args):
        if live:
            return interactive([*args, "--interactive"], operator(), env)
        return run(*args, "--unlocked", env=env)

    def forge(file, name):
        print("Deploying", name, flush=True)
        args = ["forge", "script", f"script/{file}.s.sol:{name}", "--sender", owner,
                "--rpc-url", rpc, "--chain", "10200", "--broadcast", "--slow",
                "--with-gas-price", str(CAP), "--priority-gas-price", str(TIP)]
        start = time.time()
        sign(args)
        result = CONTRACTS / "broadcast" / f"{file}.s.sol" / "10200/run-latest.json"
        require(result.stat().st_mtime >= start - 1, "Missing current broadcast receipts")
        records = json.loads(result.read_text())
        require(records["receipts"] and len(records["receipts"]) == len(records["transactions"]), "Incomplete script")
        for r in records["receipts"]:
            show_receipt(r)
        print("Confirmed", len(records["receipts"]), "transactions", flush=True)

    def send(target, sig, *params):
        args = ["cast", "send", target, sig, *params, "--from", owner, "--rpc-url", rpc,
                "--chain", "10200", "--gas-price", str(CAP), "--priority-gas-price", str(TIP), "--json"]
        text = sign(args)
        receipt = json.loads(text[text.index("{"):])
        show_receipt(receipt)
        print(sig, receipt["transactionHash"], flush=True)
        return int(receipt["blockNumber"], 16)

    report = json.loads(run(BIN,"check","--registry",EEZ,env=env))
    require(report["chainId"] == 10200 and report["proxyInitCodeHash"] == PROXY_HASH, "Unexpected registry")
    require(int(cast("gas-price" if live else "base-fee")) < CAP // 2, "Chiado gas is above the test deployment cap")
    balance = int(cast("balance", owner))
    require(balance >= CAP * 20_000_000, "Insufficient test balance for the capped gas budget")
    require(cast("nonce", owner) == cast("nonce", owner, "--block", "pending"), "Pending owner transaction")
    if not live:
        require("anvil" in cast("rpc", "web3_clientVersion").lower(), "Rehearsal only runs on local Anvil")
        cast("rpc","anvil_impersonateAccount",owner)
    else:
        rehearsal = json.loads((CONTRACTS / "deployments/rehearsal.json").read_text())
        require(rehearsal["deployer"].lower() == owner.lower() and rehearsal["proofSigner"].lower() == signer.lower()
                and rehearsal.get("gateway"), "Rehearse the same deployment first")
    print("Verified", rpc, "at block", report["l1Block"], "with", balance, "wei available", flush=True)
    receipts = []
    forge("Deploy", "DeployApp")
    d = json.loads(path.read_text())
    require(d["phase"] == "deployed" and d["deployer"].lower() == owner.lower(), "Phase 1 did not finish")
    manager, vault = d["rollupManager"], d["vault"]
    require(call(manager,"owner()(address)").lower() == owner.lower() and call(vault,"initializer()(address)").lower()
            == owner.lower(), "Unexpected owner")
    genesis = run(BIN,"genesis-root","--vault",vault)
    # Derive the real rollup id from the mined registration, never from the simulation.
    block = send(EEZ,"registerRollup(address,bytes32)",manager,genesis)
    rid = call(manager,"rollupId()(uint64)")
    require(int(rid) > 0, "Missing rollup id")
    row = cast("call", EEZ, "rollups(uint64)(address,bytes32,uint256)",rid).splitlines()
    require(row[0].lower() == manager.lower() and row[1] == genesis, "Registration mismatch")
    send(vault,"initialize(address,uint64)",EEZ,rid)
    d.update({"phase":"registered","registrationBlock":block,"rollupId":int(rid),"initialRoot":genesis,
              "bridgeProxy":call(vault,"bridgeProxy()(address)"),
              "ledgerProxy":call(EEZ,"computeCrossChainProxyAddress(address,uint64)(address)",d["ledgerModule"],rid)})
    path.write_text(json.dumps(d,indent=2) + "\n")
    forge("Gateway","DeployGateway")
    d = json.loads(path.read_text())
    check = json.loads(run(BIN,"check",env=env))
    require(d["gateway"] and check["root"] == genesis, "Post-deploy mismatch")
    history = json.loads(run(BIN,"history",env=env))
    require(history["root"] == genesis and all(r["equal"] for r in history["inventory"]), "Genesis replay mismatch")
    (work / "check.json").write_text(json.dumps(check,indent=2)+"\n")
    paid = sum(int(r["gasUsed"],16)*int(r["effectiveGasPrice"],16) for r in receipts)
    print("Verified rollup",rid,"gateway",d["gateway"],"root",genesis)
    print(len(receipts),"confirmed transactions, gas cost",paid,"wei")


if __name__ == "__main__":
    main()
