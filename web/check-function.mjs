// Read-only reproduction of the published Solidity demo. No private inputs.
// Requires the pinned browser compiler. No signing, POST to Sourcify or transaction submission.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync as file} from 'node:fs'
import {client,handle,snapshot} from './worker/chiado.mjs'
import {verifiedReceipt} from './dist/receipt.mjs'
import {runtime} from './dist/runtime.mjs'
import {examples,liveExample} from './legacy-examples.mjs'
import {verifiedFunction} from './dist/verification.mjs'
import {unit} from './dist/ui.mjs'
import {compile} from './test-compiler.mjs'
import d from './dist/deployment.mjs'

const read=path=>file(new URL(path,import.meta.url))
const example=JSON.parse(read('../docs/chiado-function.json'))
const {receipt,program,functionAccount}=example
const hash=receipt.transactionHash
assert.equal(hash,liveExample)
const rpc=client(process.env.MINI_L1_RPC||'https://rpc.chiadochain.net')
const [chain,finalized,header,tx,actual]=await rpc([
  ['eth_chainId',[]],['eth_getBlockByNumber',['finalized',false]],
  ['eth_getBlockByNumber',[receipt.blockNumber,false]],['eth_getTransactionByHash',[hash]],['eth_getTransactionReceipt',[hash]]
])
assert.equal(Number(chain),10200)
assert(Number(finalized.number)>=Number(receipt.blockNumber),'Waiting for finality')
assert.equal(header.hash,receipt.blockHash)
for(const [k,v] of Object.entries(receipt)) assert.equal(actual[k],v,k)
assert.equal(Number(actual.status),1)
assert.equal(tx.to,d.functions.toLowerCase())
assert.equal(tx.from,JSON.parse(read('../contracts/deployments/chiado.json')).deployer.toLowerCase())
assert.equal(tx.input.slice(0,10),'0xec2c0c4e')
assert.equal(BigInt(tx.value),0n)

const tag=receipt.blockNumber
const [code,accountCode,executed]=await rpc([
  ['eth_getCode',[program,tag]],['eth_getCode',[functionAccount,tag]],
  ['eth_call',[{to:program,data:'0x31a38c89'},tag]]
])
assert.equal(BigInt(executed),1n)
assert.equal(createHash('sha256').update(Buffer.from(accountCode.slice(2),'hex')).digest('hex'),d.functionAccountCodeSha256)
const run=runtime(new WebAssembly.Module(read('dist/mini.wasm')))
const witness=await snapshot(rpc,d,tx.from,null,tag)
const state=run({action:'live',deployment:d,snapshot:witness})
const batch=state.batches.find(b=>b.post===hash)
assert.ok(batch)
for (const k of ['program','functionAccount','runtimeHash','creationHash','planHash','preRoot','settledRoot'])
  assert.equal(batch[k],example[k],k)
assert.equal(batch.preRoot,batch.settledRoot)
assert.equal(batch.walletProxy,example.walletProxy.toLowerCase())
const evidence=await handle(new Request('https://localhost/api/receipt?tx='+hash),d,rpc,null)
assert.equal(evidence.status,200)
const joined=await verifiedReceipt(await evidence.json(),batch,state.inventory,run)
assert.equal(joined.events.filter(e=>e.readLog!=null).length,2)
assert.equal(batch.balances.length,2)
assert(batch.balances.every(row=>row.before===row.settled))
assert.equal(state.proxy.address,example.walletProxy)
assert(state.inventory.every(row=>row.covered))
const owners=[state.proxy.address,example.browser]
const values=[0n,unit]
const reads=actual.logs.filter(log=>log.address===functionAccount.toLowerCase() &&
  log.topics[0]==='0x2cfaa52f0440a20a6a9fcfd77b927d2266c85606181dbf913532d7fb9c309fbb')
assert.equal(reads.length,2)
assert.equal(batch.entries.length,2)
for (const [i,entry] of batch.entries.entries()) {
  const {call}=entry.steps[0]
  assert.equal(entry.consumer,hash)
  assert(entry.success && entry.effective)
  assert.equal(call.method,'balanceOf(address,address)')
  assert.equal(call.source,functionAccount.toLowerCase())
  assert.deepEqual(call.args,[d.tokenA.toLowerCase(),owners[i].toLowerCase()])
  assert.equal(BigInt(call.result),values[i])
  assert.equal(Number(reads[i].topics[1]),i)
  assert.equal(BigInt(reads[i].topics[2]),BigInt(d.tokenA))
  assert.equal(BigInt(reads[i].topics[3]),BigInt(owners[i]))
  assert.equal(BigInt(reads[i].data),values[i])
  assert(Number(reads[i].logIndex)>entry.consumptionLog)
}
const compiled=compile(examples[example.example],d,{user:{address:example.browser},proxy:state.proxy})
assert.equal(compiled.runtime,code)
assert.equal(run({action:'codeHash',code}),batch.runtimeHash)
assert.equal(run({action:'codeHash',code:compiled.creation}),batch.creationHash)
const creationOffset=10+Number('0x'+tx.input.slice(138,202))*2
const size=Number('0x'+tx.input.slice(creationOffset,creationOffset+64))*2
assert.equal('0x'+tx.input.slice(creationOffset+64,creationOffset+64+size),compiled.creation)
console.log('PASS  Finalized',hash,'· exact creation and runtime bytes · EEZ logs',batch.entries.map(e=>e.consumptionLog))
console.log('PASS  Contract read 0 A and 1 A from two L2 accounts. Root unchanged at',batch.preRoot)
if(process.argv.includes('--sourcify')){
  assert.equal(await verifiedFunction(batch,run),compiled.input.stdJsonInput.sources['Function.sol'].content)
  console.log('PASS  Explorer shows the verified Function.sol that compiled to this contract')
  for (const address of [d.functions,functionAccount,program]){
    const response=await fetch('https://sourcify.dev/server/v2/contract/10200/'+address,{signal:AbortSignal.timeout(20000)})
    assert.equal(response.status,200)
    const result=await response.json()
    assert.equal(result.address.toLowerCase(),address.toLowerCase())
    assert.equal(Number(result.chainId),10200)
    assert.equal(result.runtimeMatch,'exact_match')
    console.log('PASS  Sourcify exact runtime match',address)
  }
}
