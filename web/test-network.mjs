// End-to-end test against e2e/web.sh. Never accepts an upstream RPC or a user key.
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {runtime} from './dist/runtime.mjs'
import {networkSession} from './dist/wallet.mjs'
import {unit} from './dist/ui.mjs'

const origin = 'http://127.0.0.1:4189'
const d = JSON.parse(readFileSync(new URL('../contracts/deployments/web.json',import.meta.url)))
const rpc = async (method,params=[]) => {
  const response = await fetch('http://127.0.0.1:18845',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})
  const out = await response.json()
  if (out.error) throw new Error([method,out.error.message,out.error.data?.toString()?.slice(0,90)].join(' '))
  return out.result
}
assert.match(await rpc('web3_clientVersion'),/^anvil/i)
const [owner,,attester,user,other] = await rpc('eth_accounts')
assert.equal(d.proofSigner.toLowerCase(),attester)
assert.equal(d.deployer.toLowerCase(),owner)
const identity = await (await fetch(origin+'/api/attester')).json()
assert.deepEqual(Object.keys(identity).sort(),['address','chainId','rollupId'])
assert.equal(identity.address.toLowerCase(),attester)
assert.equal(identity.chainId,10200)
assert.equal(identity.rollupId,d.rollupId)
let wallet = user
let submissions = 0
const provider = {async request({method,params}) {
  if (['eth_requestAccounts','eth_accounts'].includes(method)) return [wallet]
  if (method === 'eth_sendTransaction') {
    assert.equal(params[0].to.toLowerCase(),d.gateway.toLowerCase())
    assert.equal(params[0].from,wallet)
    assert.equal(params[0].value,'0x0')
    submissions++
    params[0].gas = '0x500000'
  }
  return rpc(method,params)
}}
const run = runtime(new WebAssembly.Module(readFileSync(new URL('dist/mini.wasm',import.meta.url))))
const seed = '0x'+'11'.repeat(32)
// Simulate a wallet that has never been configured for Chiado. All RPC reads below
// still use the loopback-only Anvil endpoint. Never fall back after user rejection.
let chain = '0x1', added = 0, switched = 0
const setup = {async request({method,params}) {
  if (method==='eth_chainId') return chain
  if (method==='wallet_switchEthereumChain') {
    assert.deepEqual(params,[{chainId:'0x27d8'}])
    switched++
    if (!added) throw Object.assign(new Error('unknown chain'),{code:4902})
    chain=params[0].chainId
    return null
  }
  if (method==='wallet_addEthereumChain') {
    assert.equal(params[0].chainId,'0x27d8')
    assert.deepEqual(params[0].rpcUrls,['https://rpc.chiadochain.net'])
    added++
    return null
  }
  return provider.request({method,params})
}}
const onboarding = networkSession(d,run,{origin,provider:setup,seed})
await onboarding.connect()
assert.equal(added,1)
assert.equal(switched,2)
onboarding.disconnect()
chain = '0x1'
const rejecting = {request:async req=>{
  if (req.method==='wallet_switchEthereumChain') throw Object.assign(new Error('user cancelled'),{code:4001})
  return setup.request(req)
}}
await assert.rejects(networkSession(d,run,{origin,provider:rejecting,seed}).connect(),{code:4001})
assert.equal(added,1)
assert.equal(submissions,0)
console.log('PASS  Wallet network setup and rejection handling')
const session = networkSession({...d,localTest:true},run,{origin,provider,seed,headers:{Origin:origin}})
let state = await session.connect()
const info = state => console.log('Block',state.l1Block,state.batches.length,'batches',state.user?.a,state.user?.b,state.demo?.b)
const start = state.batches.length
const initialUser = BigInt(state.user.a)
const initialDemo = BigInt(state.demo.a)
const initialB = BigInt(state.user.b)
const initialDemoB = BigInt(state.demo.b)
info(state)
for (const [action,n,ops] of [['deposit',500,1],['swap',100,5],['fund',300,1],['demo',100,4]]) {
  state = await session.post(action,BigInt(n)*unit,()=>{})
  assert.equal(state.batches.at(-1).entries.flatMap(e=>e.steps).length,ops)
  assert.ok(state.batches.at(-1).entries.every(e=>e.effective))
  assert.ok(state.inventory.every(r=>r.equal))
  assert.equal(state.batches.at(-1).wallet.toLowerCase(),wallet.toLowerCase())
  info(state)
}
assert.equal(BigInt(state.user.a)-initialUser,400n*unit)
assert.equal(BigInt(state.demo.a)-initialDemo,200n*unit)
if (!start) {
  assert.equal(BigInt(state.user.b)-initialB,99600698103990321649n)
  assert.equal(BigInt(state.demo.b)-initialDemoB,99402191926712676434n)
}
assert.equal(state.batches.length,start+4)
wallet = other
await assert.rejects(session.post('demo',unit,()=>{}),/Wallet changed/)
const second = await session.connect()
assert.notEqual(state.demo.address,second.demo.address)
if (!start) assert.equal(second.demo.a,'0')
await assert.rejects(session.post('demo',BigInt(second.demo.a)+unit,()=>{}),/insufficient balance/)
assert.equal(submissions,4)
console.log('PASS  Four real wallet posts, state replay and isolation checks')

// Verify the EEZ contract consumed each prepared call, including reads with no root change.
const read = runtime(new WebAssembly.Module(readFileSync(new URL('dist/mini.wasm',import.meta.url))))
const snapshot = await (await fetch(origin+'/api/state')).json()
const receipt = await rpc('eth_getTransactionReceipt',[state.batches.at(-1).post])
const events = snapshot.logs.at(-1).consumed
assert.equal(events.length,4)
for (const [i,event] of events.entries()) {
  const entry = state.batches.at(-1).entries[i]
  assert.equal(event.topics[1],entry.proxyEntryHash)
  assert.equal(entry.consumptionLog,Number(event.logIndex))
  assert.ok(receipt.logs.some(l => l.address === event.address && l.logIndex === event.logIndex))
}
for (const change of [a=>a.pop(),a=>a.reverse(),a=>a[0].address=d.vault,
  a=>a[0].topics[1]=a[1].topics[1],a=>a[0].transactionHash=snapshot.logs[0].transactionHash]) {
  const copy = structuredClone(snapshot)
  change(copy.logs.at(-1).consumed)
  assert.throws(()=>read({action:'live',deployment:d,snapshot:copy}),/consumption/)
}
console.log('PASS  Browser replay matched every EEZ log and rejected missing, reordered or mismatched calls')

// Exercise the actual signing boundary. These requests must never produce an attestation.
const url = origin + '/api/attest?wallet=' + wallet
const send = (body,originHeader=origin) => fetch(url,{
  method:'POST', headers:{Origin:originHeader,'Content-Type':'application/json','X-EEZ-Mini':'1'},
  body:JSON.stringify(body)
})
const intent = {kind:'swap',user:second.user.address,root:second.root,amount:String(unit),
  quote:String(997n*unit*BigInt(second.pool.b)/(1000n*BigInt(second.pool.a)+997n*unit))}
const snap = {root:intent.root,demo:second.demo.address,quote:intent.quote}
const {witness} = run({action:'build',intent,snapshot:snap})
const accepted = await send({intent,witness})
assert.equal(accepted.status,200)
const attestation = await accepted.json()
assert.deepEqual(Object.keys(attestation).sort(),['digest','proof'])
assert.throws(() => run({action:'finish',intent,snapshot:snap,witness,proof:'0x'+'00'.repeat(65),digest:attestation.digest}))
assert.equal((await send({intent,witness},'https://invalid.invalid')).status,403)
assert.equal((await send({intent,witness:'0x'+'ff'.repeat(70000)})).status,413)
assert.equal((await send({intent,witness,digest:attestation.digest,secret:'ignored'})).status,200)
assert.equal((await send({intent:{...intent,root:d.initialRoot},witness})).status,409)
assert.equal((await send({intent:{...intent,amount:'1'},witness})).status,409)
assert.equal((await send({intent:{...intent,kind:'transfer'},witness})).status,400)
assert.equal((await send({intent:{...intent,user:owner},witness})).status,422)
for (const offset of [1,9,29,37,69,89,113,(witness.length-2)/2-1]) {
  const damaged = Buffer.from(witness.slice(2),'hex')
  damaged[offset] ^= 0x11
  const response = await send({intent,witness:'0x'+damaged.toString('hex')})
  assert.equal(response.status,422,'rejected witness mutation at byte '+offset)
}
console.log('PASS  Signing boundary rejected mismatched roots, accounts, inputs, proof and mutated domain fields')

// Same gas payer, independent browser keys. Only the L2 balances and nonce change.
const recipientRun = runtime(new WebAssembly.Module(readFileSync(new URL('dist/mini.wasm',import.meta.url))))
const recipient = networkSession({...d,localTest:true},recipientRun,
  {origin,provider,seed:'0x'+'22'.repeat(32),headers:{Origin:origin}})
const receiving = await recipient.connect()
const to = receiving.user.address
assert.notEqual(to,second.user.address)
assert.equal(receiving.demo.address,second.demo.address)
const flipCase = to.slice(2).replace(/[a-f]/i,c=>c===c.toLowerCase()?c.toUpperCase():c.toLowerCase())
for (const invalid of ['0x1234','0x'+'00'.repeat(20),wallet,user,second.user.address,second.demo.address,
    d.gateway,d.tokenA,d.eez,'0x'+flipCase])
  await assert.rejects(session.reviewTransfer(unit,'A',invalid))
for (const invalid of [0n,-1n,BigInt(second.user.a)+1n,10n**24n+1n])
  await assert.rejects(session.reviewTransfer(invalid,'A',to))
await assert.rejects(session.reviewTransfer(unit,'X',to))
const payment = await session.reviewTransfer(unit,'A',to.toLowerCase())
assert.equal(payment.to,to)
assert.ok(Object.isFrozen(payment))
const prepared = run({action:'build',intent:payment,snapshot:{root:second.root,demo:second.demo.address}})
const requestTransfer = changes=>send({intent:{...payment,...changes},witness:prepared.witness})
assert.equal((await requestTransfer({})).status,200)
for (const change of [{to:'0x'+'13'.repeat(20)},{token:'B'},{amount:'42'},{user:to}])
  assert.equal((await requestTransfer(change)).status,422)
for (const change of [{to:'invalid'},{to:wallet},{token:'X'}])
  assert.equal((await requestTransfer(change)).status,400)
assert.equal((await send({intent:payment,witness})).status,422)
assert.equal(submissions,4)
for (const [symbol,n] of [['A',7n*unit],['B',unit/2n]]) {
  const transfer = await session.reviewTransfer(n,symbol,to)
  state = await session.post('transfer',n,()=>{},transfer)
  const credit = await recipient.refresh()
  const key = symbol.toLowerCase()
  assert.equal(credit.root,state.root)
  assert.equal(BigInt(second.user[key])-BigInt(state.user[key]),n)
  assert.equal(BigInt(credit.user[key])-BigInt(receiving.user[key]),n)
  assert.deepEqual(state.inventory,second.inventory)
  assert.deepEqual(state.pool,second.pool)
  const [entry] = state.batches.at(-1).entries
  assert.ok(entry.effective && entry.success)
  assert.equal(entry.sender.toLowerCase(),second.user.address.toLowerCase())
  assert.deepEqual(entry.steps,[{op:'Transfer',to:to.toLowerCase(),token:d['token'+symbol].toLowerCase(),amount:String(n)}])
}
await assert.rejects(session.post('transfer',unit,()=>{},payment),/changed/)
assert.equal(submissions,6)
console.log('PASS  A and B transferred to another profile with the same wallet, vault and pool unchanged')
