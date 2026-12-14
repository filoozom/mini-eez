#!/usr/bin/env python3
"""Verify or deploy only the MinEEZ payments router. Never register or reset a rollup."""
import argparse
import hashlib
import json

from chiado import CAP, CONTRACTS, FORK, NETWORK, ROOT, TIP, address, interactive, operator, require, run


MANIFEST = CONTRACTS / "deployments/chiado.json"
FACTORY = "0x4e59b44847b379578588920cA78FbF26c0B4956C"
# Arachnid's deterministic deployment proxy. It takes salt || init code.
FACTORY_CODE = ("0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe0"
                "3601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3")
WORK = ROOT / "e2e/.work-payments"
MAX_GAS = 4_000_000


def keccak(data):
    return run("cast","keccak",data)


def checksum(data):
    return run("cast","to-check-sum-address","0x"+data[-40:])


def creation(name, argument):
    code = run("forge","inspect","--offline","src/MiniPayments.sol:"+name,"bytecode")
    require(code.startswith("0x") and len(code) > 1024, "Expected contract creation code")
    return code + argument[2:].lower().zfill(64)


def prepare(d):
    require(d["chainId"] == 10200 and d["rollupId"] == 5 and d["phase"] == "registered",
            "Expected the original Chiado rollup 5 manifest")
    init = creation("MiniPayments",d["gateway"])
    account = creation("MiniWallet",d["ledgerProxy"])
    salt = keccak("MinEEZ / Chiado / rollup 5 / payments v1")
    predicted = checksum(keccak("0xff"+FACTORY[2:]+salt[2:]+keccak(init)[2:]))
    return {"payments":predicted,"accountInitCodeHash":keccak(account)}, salt+init[2:]


def verify(d, plan, rpc):
    def call(sig):
        return run("cast","call",plan["payments"],sig,"--rpc-url",rpc).split()[0].lower()

    fields = {k+"()(address)":d[k] for k in ("eez","tokenA","tokenB","proofSystem")}
    fields.update({"ledger()(address)":d["ledgerProxy"],"rid()(uint64)":str(d["rollupId"]),
                   "accountInitCodeHash()(bytes32)":plan["accountInitCodeHash"]})
    for sig, expected in fields.items():
        require(call(sig)==expected.lower(), "Unexpected router configuration for "+sig)


def deploy(d, plan, data, live, check):
    rpc = NETWORK if live or check else FORK
    owner = d["deployer"]

    def cast(*parts):
        return run("cast",*parts,"--rpc-url",rpc)

    def code(addr):
        return cast("code",addr)

    def digest(bytecode):
        return hashlib.sha256(bytes.fromhex(bytecode[2:])).hexdigest()

    require(cast("chain-id")=="10200", "Wrong chain")
    if rpc == FORK:
        require("anvil" in cast("rpc","web3_clientVersion").lower(), "Fork mode requires loopback Anvil")
    require(code(FACTORY)==FACTORY_CODE, "Unexpected CREATE2 factory code")
    row = cast("call",d["eez"],"rollups(uint64)(address,bytes32,uint256)",str(d["rollupId"])).splitlines()
    require(row[0].lower()==d["rollupManager"].lower(), "Rollup manager mismatch")
    require(cast("call",d["gateway"],"eez()(address)").lower()==d["eez"].lower(), "Gateway mismatch")
    expected = plan["payments"]
    require(d.get("payments",expected)==expected, "An existing deployment must never be replaced")
    print("Registry root",row[1],"\nExpected payments router",expected,flush=True)
    runtime = code(expected)
    manifest = WORK / "rehearsal.json"
    if runtime=="0x":
        require("payments" not in d, "Configured router has no code")
        # A CREATE call returns its runtime bytecode. The constructor uses immutable
        # deployment addresses and depends on neither the sender nor the current root.
        predicted_code = json.loads(cast("rpc","eth_call",json.dumps({"from":owner,"data":"0x"+data[66:]}),"latest"))
        require(len(predicted_code)>1024, "Missing runtime bytecode")
        require(cast("call",FACTORY,"--from",owner,"--data",data).lower()==expected.lower(),
                "CREATE2 prediction mismatch")
        params = json.dumps({"from":owner,"to":FACTORY,"data":data,"value":"0x0"})
        estimate = int(json.loads(cast("rpc","eth_estimateGas",params)),16)
        require(0 < estimate <= MAX_GAS, "Gas estimate exceeds the router budget")
        print("Router is undeployed. Estimated gas",estimate,"runtime SHA-256",digest(predicted_code),flush=True)
        if check:
            return
        require(int(cast("gas-price" if live else "base-fee")) < CAP // 2, "Chiado gas above cap")
        require(int(cast("balance",owner))>=CAP*MAX_GAS,"Insufficient test funds")
        require(cast("nonce",owner)==cast("nonce",owner,"--block","pending"),"Pending deployment transaction")
        args = ["cast","send",FACTORY,"--from",owner,"--rpc-url",rpc,"--chain","10200","--data",data,
                "--gas-price",str(CAP),"--priority-gas-price",str(TIP),"--gas-limit",str(MAX_GAS),"--json"]
        if live:
            require(manifest.exists(),"Run --fork against the existing Chiado deployment first")
            rehearsal = json.loads(manifest.read_text())
            require(rehearsal=={**plan,"paymentsCodeSha256":digest(predicted_code)},"Rehearsed bytecode mismatch")
            key = operator()
            require(address(key).lower()==owner.lower(),"Deployment account mismatch")
            result = interactive([*args,"--interactive"],key)
        else:
            cast("rpc","anvil_impersonateAccount",owner)
            try:
                result = run(*args,"--unlocked")
            finally:
                cast("rpc","anvil_stopImpersonatingAccount",owner)
        receipt = json.loads(result[result.index("{"):])
        require(int(receipt["status"],16)==1 and receipt["to"].lower()==FACTORY.lower()
                and receipt["from"].lower()==owner.lower(), "Unexpected deployment receipt")
        summary = {k:receipt[k] for k in ("transactionHash","blockNumber","gasUsed","effectiveGasPrice")}
        print("Mined",json.dumps(summary),flush=True)
        (WORK / ("chiado-receipt.json" if live else "fork-receipt.json")).write_text(json.dumps(summary,indent=2)+"\n")
        runtime = code(expected)
        require(runtime==predicted_code,"Runtime bytecode differs from prediction")
    verify(d,plan,rpc)
    deployment = {**plan,"paymentsCodeSha256":digest(runtime)}
    if check:
        require(d.get("paymentsCodeSha256",digest(runtime))==digest(runtime),"Router code mismatch")
    elif live:
        require(manifest.exists() and json.loads(manifest.read_text())==deployment,"Rehearsed bytecode mismatch")
        MANIFEST.write_text(json.dumps({**d,**deployment},indent=2)+"\n")
        run("node",str(ROOT / "web/configure.mjs"))
    else:
        manifest.write_text(json.dumps(deployment,indent=2)+"\n")
    print("Verified",json.dumps(deployment,indent=2))


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--check",action="store_true",help="read-only preflight on Chiado")
    group.add_argument("--fork",action="store_true",help="rehearse on local Anvil at port 18865")
    group.add_argument("--broadcast",action="store_true",help="deploy on Chiado with capped test gas and update the manifest")
    args = parser.parse_args()
    WORK.mkdir(parents=True,exist_ok=True)
    current = json.loads(MANIFEST.read_text())
    deploy(current,*prepare(current),args.broadcast,args.check)
