#!/usr/bin/env python3
"""Verify or deploy a MinEEZ factory (legacy builder or Solidity functions). Never register or reset a rollup."""
import argparse
import hashlib
import json
import subprocess
from dataclasses import dataclass
from pathlib import Path

from chiado import CAP, CONTRACTS, FORK, NETWORK, ROOT, TIP, address, interactive, operator, require, run


MANIFEST = CONTRACTS / "deployments/chiado.json"
FACTORY = "0x4e59b44847b379578588920cA78FbF26c0B4956C"
# Arachnid's deterministic deployment proxy. It takes salt || init code.
FACTORY_CODE = ("0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe0"
                "3601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3")
MAX_GAS = 5_000_000


def keccak(data):
    return run("cast","keccak",data)


def checksum(data):
    return run("cast","to-check-sum-address","0x"+data[-40:])


@dataclass(frozen=True)
class Factory:
    name: str
    account: str

    @property
    def work(self):
        return ROOT / ("e2e/.work-" + self.name)

    @property
    def init_hash(self):
        return self.account + "InitCodeHash"

    @property
    def code_hash(self):
        return self.name + "CodeSha256"

    @property
    def source_file(self):
        return "persistent-account.json" if self.name=="accounts" else "function-account.json"


def prepare(d, target):
    factory, account = {
        "builder": ("MiniBuilder","MiniProgram"),
        "functions": ("MiniFunctions","MiniFunctionAccount"),
        "accounts": ("MiniAccounts","MiniAccount"),
    }[target.name]
    local = ["MiniBuilder","MiniProgram","interfaces/IMiniModules"]
    if target.name=="accounts":
        local.append("MiniFunctionAccount")
    if target.name!="builder":
        local.extend([factory,account])
    sources = {"src/"+name+".sol": "src/"+name+".sol" for name in local}
    sources["eez/interfaces/IEEZ.sol"] = "../../eez-core-protocol/src/interfaces/IEEZ.sol"
    standard = {"language":"Solidity","sources":{k:{"content":(CONTRACTS/v).read_text()} for k,v in sources.items()},
        "settings":{"optimizer":{"enabled":True,"runs":1},"viaIR":True,"evmVersion":"prague",
          "outputSelection":{"*":{"*":["evm.bytecode.object","evm.deployedBytecode.object","evm.methodIdentifiers"]}}}}
    compiler=Path.home()/".local/share/svm/0.8.34/solc-0.8.34"
    version=run(str(compiler),"--version").split("Version: ")[1].split(".Linux")[0]
    require(version=="0.8.34+commit.80d5c536","Unexpected compiler version")
    output=json.loads(subprocess.check_output([compiler,"--standard-json"],input=json.dumps(standard).encode()))
    for error in output.get("errors",[]):
        require(error["severity"]!="error",error["formattedMessage"])
    contracts=output["contracts"]
    program=contracts["src/"+account+".sol"][account]["evm"]
    builder=contracts["src/"+factory+".sol"][factory]["evm"]
    metadata={"stdJsonInput":standard,"compilerVersion":version,"contractIdentifier":"src/"+factory+".sol:"+factory}
    (target.work/"compiler.json").write_text(json.dumps(metadata))
    (target.work/"methods.json").write_text(json.dumps(builder["methodIdentifiers"]))
    if target.name!="builder":
        dependencies=["src/MiniProgram.sol","src/MiniFunctionAccount.sol","src/interfaces/IMiniModules.sol"]
        path="src/"+account+".sol"
        if path not in dependencies:
            dependencies.append(path)
        subset={**standard,"sources":{k:standard["sources"][k] for k in dependencies}}
        verify=json.loads(subprocess.check_output([compiler,"--standard-json"],input=json.dumps(subset).encode()))
        require(program==verify["contracts"][path][account]["evm"],"Account source mismatch")
        artifact={**metadata,"stdJsonInput":subset,"contractIdentifier":path+":"+account}
        (target.work/target.source_file).write_text(json.dumps(artifact,indent=2)+"\n")
    init="0x"+builder["bytecode"]["object"]+d["gateway"][2:].lower().zfill(64)
    salt=keccak("MinEEZ / Chiado / rollup 5 / "+target.name+" v1")
    predicted=checksum(keccak("0xff"+FACTORY[2:]+salt[2:]+keccak(init)[2:]))
    return {target.name:predicted,target.init_hash:keccak("0x"+program["bytecode"]["object"]),
      target.account+"CodeSha256":hashlib.sha256(bytes.fromhex(program["deployedBytecode"]["object"])).hexdigest()}, salt+init[2:]


def verify(d, plan, rpc, target):
    def call(sig):
        return run("cast","call",plan[target.name],sig,"--rpc-url",rpc).split()[0].lower()

    fields = {k+"()(address)":d[k] for k in ("eez","tokenA","tokenB","proofSystem","vault")}
    fields.update({"ledger()(address)":d["ledgerProxy"],"rid()(uint64)":str(d["rollupId"]),
                   target.init_hash+"()(bytes32)":plan[target.init_hash]})
    for sig, expected in fields.items():
        require(call(sig)==expected.lower(), "Unexpected factory configuration for "+sig)


def deploy(d, plan, data, live, check, target):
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
    expected = plan[target.name]
    require(d.get(target.name,expected)==expected, "An existing deployment must never be replaced")
    print("Registry root",row[1],"\nExpected "+target.name+" factory",expected,flush=True)
    runtime = code(expected)
    manifest = target.work / "rehearsal.json"
    if runtime=="0x":
        require(target.name not in d, "Configured factory has no code")
        # A CREATE call returns its runtime bytecode. The constructor uses immutable
        # deployment addresses and depends on neither the sender nor the current root.
        predicted_code = json.loads(cast("rpc","eth_call",json.dumps({"from":owner,"data":"0x"+data[66:]}),"latest"))
        require(len(predicted_code)>1024, "Missing runtime bytecode")
        require(cast("call",FACTORY,"--from",owner,"--data",data).lower()==expected.lower(),
                "CREATE2 prediction mismatch")
        params = json.dumps({"from":owner,"to":FACTORY,"data":data,"value":"0x0"})
        estimate = int(json.loads(cast("rpc","eth_estimateGas",params)),16)
        require(0 < estimate <= MAX_GAS, "Gas estimate exceeds the factory budget")
        print("Factory is undeployed. Estimated gas",estimate,"runtime SHA-256",digest(predicted_code),flush=True)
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
            require(rehearsal=={**plan,target.code_hash:digest(predicted_code)},"Rehearsed bytecode mismatch")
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
        (target.work / ("chiado-receipt.json" if live else "fork-receipt.json")).write_text(json.dumps(summary,indent=2)+"\n")
        runtime = code(expected)
        require(runtime==predicted_code,"Runtime bytecode differs from prediction")
    verify(d,plan,rpc,target)
    deployment = {**plan,target.code_hash:digest(runtime)}
    if check:
        require(d.get(target.code_hash,digest(runtime))==digest(runtime),"Factory code mismatch")
    elif live:
        require(manifest.exists() and json.loads(manifest.read_text())==deployment,"Rehearsed bytecode mismatch")
        if target.name=="accounts":
            receipt = json.loads((target.work / "chiado-receipt.json").read_text()) if (target.work / "chiado-receipt.json").exists() else None
            deployment["accountsBlock"] = int(receipt["blockNumber"],16) if receipt else d["accountsBlock"]
        MANIFEST.write_text(json.dumps({**d,**deployment},indent=2)+"\n")
        if target.name!="builder":
            (ROOT / "web/dist" / target.source_file).write_bytes((target.work/target.source_file).read_bytes())
        run("node",str(ROOT / "web/configure.mjs"))
    else:
        manifest.write_text(json.dumps(deployment,indent=2)+"\n")
    print("Verified",json.dumps(deployment,indent=2))


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    select=parser.add_mutually_exclusive_group()
    select.add_argument("--functions",action="store_true",help="select the single-use function deployment")
    select.add_argument("--accounts",action="store_true",help="select the persistent account factory")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--prepare",action="store_true",help="compile sources and predict addresses offline")
    group.add_argument("--check",action="store_true",help="read-only preflight on Chiado")
    group.add_argument("--fork",action="store_true",help="rehearse on local Anvil at port 18865")
    group.add_argument("--broadcast",action="store_true",help="deploy on Chiado with capped test gas and update the manifest")
    args = parser.parse_args()
    target = (Factory("accounts","persistentAccount") if args.accounts else
              Factory("functions","functionAccount") if args.functions else Factory("builder","program"))
    target.work.mkdir(parents=True,exist_ok=True)
    current = json.loads(MANIFEST.read_text())
    require(current["chainId"] == 10200 and current["rollupId"] == 5, "Chiado rollup 5 only")
    plan,data=prepare(current,target)
    if args.prepare:
        print(json.dumps(plan,indent=2))
    else:
        deploy(current,plan,data,args.broadcast,args.check,target)
