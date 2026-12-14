// End-to-end test against e2e/web.sh. Never accepts an upstream RPC or a user key.
import {readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {runtime} from './dist/runtime.mjs'
import {networkSession} from './dist/wallet.mjs'
import {unit} from './dist/ui.mjs'
import {compile,standard} from './test-compiler.mjs'
import {examples} from './legacy-examples.mjs'
import {examples as current} from './dist/solidity.mjs'
import {verifiedReceipt} from './dist/receipt.mjs'

const origin = 'http://127.0.0.1:4189'
const d = JSON.parse(readFileSync(new URL('../contracts/deployments/web.json',import.meta.url)))
const rpc = async (method,params=[]) => {
  const response = await fetch('http://127.0.0.1:18845',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})
  const out = await response.json()
  if (out.error) throw new Error([method,out.error.message,out.error.data?.toString()?.slice(0,90)].join(' '))
  return out.result
}
async function mined(hash){
  for(let i=0;i<100;i++){
    const receipt=await rpc('eth_getTransactionReceipt',[hash])
    if(receipt){
      assert.equal(receipt.status,'0x1')
      return receipt
    }
    await new Promise(resolve=>setTimeout(resolve,50))
  }
  throw new Error('Timed out waiting for the local wallet receipt')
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
    assert.ok([d.gateway,d.payments,d.functions,d.accounts].some(g=>g.toLowerCase()===params[0].to.toLowerCase()))
    assert.equal(params[0].from,wallet)
    assert.equal(params[0].value,'0x0')
    submissions++
    params[0].gas = '0x7fffff'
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
const send = (body,originHeader=origin) => fetch(origin + '/api/attest?wallet=' + wallet,{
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
for (const invalid of ['0x1234','0x'+'00'.repeat(20),second.user.address,second.demo.address,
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

// An ordinary Transfer credits a deterministic L2 address before any L1 account code exists.
const proxy = state.proxy.address
const code = address=>rpc('eth_getCode',[address,'latest'])
assert.equal(await code(proxy),'0x')
assert.notEqual(proxy.toLowerCase(),wallet.toLowerCase())
assert.notEqual(proxy,state.demo.address)
assert.notEqual(proxy,(await session.reviewTransfer(unit,'A',user)).to)
const prior = state
const mapped = await session.reviewTransfer(20n*unit,'A',wallet)
assert.equal(mapped.to,state.account.address)
assert.equal(mapped.owner.toLowerCase(),wallet)
const inbound = await session.reviewTransfer(20n*unit,'A',proxy)
assert.equal(inbound.to,proxy)
assert.equal(inbound.owner,undefined)
assert.equal(inbound.kind,'transfer')
state = await session.post('transfer',20n*unit,()=>{},inbound)
assert.equal(await code(proxy),'0x')
assert.equal(BigInt(state.proxy.a),20n*unit)
assert.equal(BigInt(prior.user.a)-BigInt(state.user.a),20n*unit)
assert.deepEqual(state.batches.at(-1).entries[0].steps.map(s=>s.op),['Transfer'])
assert.equal((await recipient.refresh()).proxy.address,proxy)
assert.equal((await recipient.refresh()).proxy.a,state.proxy.a)
const from = {from:'proxy'}
await assert.rejects(session.reviewTransfer(unit,'A',proxy,from),/different/)
await assert.rejects(session.reviewTransfer(21n*unit,'A',to,from),/Insufficient/)
const back = await session.reviewTransfer(3n*unit,'A',state.user.address,from)
assert.equal(back.kind,'pay')
const proxyWitness = run({action:'build',intent:back,snapshot:{root:state.root,wallet,demo:state.demo.address}}).witness
assert.equal((await send({intent:back,witness:proxyWitness})).status,200)
assert.equal((await send({intent:{...back,user:state.user.address},witness:proxyWitness})).status,422)
state = await session.post('pay',3n*unit,()=>{},back)
assert.notEqual(await code(proxy),'0x')
assert.equal(BigInt(state.proxy.a),17n*unit)
assert.equal(BigInt(prior.user.a)-BigInt(state.user.a),17n*unit)
const sent = state.batches.at(-1).entries[0].steps[0].call
assert.equal(sent.source.toLowerCase(),proxy.toLowerCase())
assert.equal(sent.method,'transfer(address,address,uint256)')
assert.deepEqual(state.inventory,prior.inventory)
assert.deepEqual(state.pool,prior.pool)
console.log('PASS  Plain L2 transfer to the wallet proxy and a wallet-authorized return through the ledger')

const otherRun = runtime(new WebAssembly.Module(readFileSync(new URL('dist/mini.wasm',import.meta.url))))
const fresh = networkSession({...d,localTest:true},otherRun,
  {origin,provider,seed:'0x'+'33'.repeat(32),headers:{Origin:origin}})
const next = await fresh.connect()
const pair = {from:'proxy',second:next.user.address}
await assert.rejects(session.reviewTransfer(11n*unit,'A',to,{...pair,second:to}),/different recipients/)
await assert.rejects(session.reviewTransfer(7n*unit,'A',to,pair),/below the target/)
await assert.rejects(session.reviewTransfer(13n*unit,'A',to,pair),/Insufficient/)
const top = await session.reviewTransfer(11n*unit,'A',to,pair)
assert.equal(top.kind,'topup')
assert.equal(BigInt(top.firstAmount),4n*unit)
assert.equal(BigInt(top.secondAmount),11n*unit)
assert.equal(BigInt(top.maxSpend),15n*unit)
const topWitness = run({action:'build',intent:top,snapshot:{root:state.root,wallet,demo:state.demo.address}}).witness
for (const change of [{second:to},{token:'B'},{to:next.user.address,second:to},{amount:String(10n*unit)},
  {maxSpend:String(20n*unit)},{firstAmount:'1'},{secondOwner:wallet}])
  assert.equal((await send({intent:{...top,...change},witness:topWitness})).status,422)
const hijack = await fetch(origin+'/api/attest?wallet='+user,{method:'POST',
  headers:{Origin:origin,'Content-Type':'application/json','X-EEZ-Mini':'1'},
  body:JSON.stringify({intent:top,witness:topWitness})})
assert.equal(hijack.status,422)
state = await session.post('topup',11n*unit,()=>{},top)
assert.equal(BigInt(state.proxy.a),2n*unit)
assert.equal(BigInt((await recipient.refresh()).user.a),11n*unit)
assert.equal(BigInt((await fresh.refresh()).user.a),11n*unit)
assert.deepEqual(state.inventory,prior.inventory)
assert.deepEqual(state.pool,prior.pool)
const batch = state.batches.at(-1)
assert.equal(batch.entries.length,8)
assert.equal(batch.poster.toLowerCase(),d.payments.toLowerCase())
assert.ok(batch.entries.every((e,i)=>e.consumer===batch.post && e.effective && e.success &&
  e.steps[0].call.source.toLowerCase()===proxy.toLowerCase() &&
  e.steps[0].call.method.startsWith(i===3 || i===4 ? 'transfer(' : 'balanceOf(')))
assert.deepEqual(batch.entries.map(e=>BigInt(e.steps[0].call.result)),[17n*unit,7n*unit,0n,1n,1n,11n*unit,11n*unit,2n*unit])
assert.equal(submissions,9)
console.log('PASS  Wallet spent 15 A to bring 7 A and 0 A to 11 A each in one transaction, eight EEZ calls')

// The Solidity compiler and function code are local. Only the typed intent
// and the witness are sent to the test signer. Check every L1 execution log.
const onChiado=async()=>BigInt(await rpc('eth_call',[{to:d.tokenB,data:'0x70a08231'+wallet.slice(2).padStart(64,'0')},'latest']))
for(const [example,count] of [['send',3],['proxy',3],['split',5],['withdraw',4],['check',1]]){
  const before=state
  const walletB=await onChiado()
  const compiled=compile(examples[example],d,{...state,account:null})
  const review=await session.reviewFunction(compiled,{legacy:true})
  assert.equal(await code(review.program),'0x')
  assert.equal(await code(review.account),'0x')
  if(example==='send'){
    const {user,kind,steps,root,nonce,creationHash}=review
    const intent={user,kind,steps,root,nonce,creationHash}
    const {witness}=run({action:'build',intent,snapshot:{root,wallet}})
    assert.equal((await send({intent,witness})).status,200)
    for(const [change,status] of [[{user:owner},400],[{creationHash:nonce},422],[{nonce:creationHash},422],
      [{user:[user]},400],[{nonce:[nonce]},400],[{creationHash:[creationHash]},400],
      [{steps:[]},400],[{steps:[...steps,...steps,...steps]},400],[{creationHash:undefined},400]]) {
      assert.equal((await send({intent:{...intent,...change},witness})).status,status)
    }
  }
  state=await session.post('solidity',1n,()=>{},review)
  const b=state.batches[state.index]
  assert.equal(b.poster.toLowerCase(),d.functions.toLowerCase())
  assert.equal(b.program,review.program)
  assert.equal(b.functionAccount,review.account)
  assert.equal(await code(b.program),compiled.runtime)
  assert.equal(state.receipt.submittedSource,examples[example])
  await session.checkSource(b,compiled)
  await assert.rejects(session.checkSource(b,{...compiled,runtime:'0xff'}),/differs/)
  assert.equal(b.entries.length,count)
  assert.ok(b.entries.every(e=>e.success && e.effective && e.consumer===b.post && Number.isInteger(e.consumptionLog)))
  assert.deepEqual(b.entries.flatMap(e=>e.steps.filter(s=>s.call.method.startsWith('balanceOf(')).map(s=>s.call.result)),
    review.reads.map(r=>r.value))
  assert.equal(BigInt(state.user.a)-BigInt(before.user.a),['send','split'].includes(example)?unit:0n)
  assert.equal(BigInt(state.proxy.a)-BigInt(before.proxy.a),['proxy','split'].includes(example)?unit:0n)
  for (const id of ['user','proxy']) {
    const change=b.balances.find(row=>row.address.toLowerCase()===state[id].address.toLowerCase())
    if (before[id].a!==state[id].a) assert(change)
    if (change) assert.deepEqual([change.before,change.settled],[before[id].a,state[id].a])
  }
  if(example!=='check'){
    const temporary=b.balances.find(row=>row.address.toLowerCase()===review.account.toLowerCase())
    assert.deepEqual([temporary.before,temporary.settled],['0','0'])
  }
  assert.equal(await onChiado()-walletB,example==='withdraw'?unit:0n)
  assert.ok(state.inventory.every(r=>r.equal))
  if (example==='check') assert.equal(state.root,before.root)
  if (example==='withdraw') assert.notEqual(state.root,before.root) // explicit zero trie leaf
  console.log('PASS  Executed '+example+' · '+count+' synchronous calls and exact deployed Solidity runtime')
}
const withPrograms=await (await fetch(origin+'/api/state')).json()
for(const change of [l=>delete l.program, l=>l.program.topics[2]=l.program.topics[1],l=>l.program.address=d.builder,
  l=>l.program.blockHash='0x'+'ef'.repeat(32),l=>l.program.data=l.program.data.slice(0,-64)+'1'.padStart(64,'0')]){
  const copy=structuredClone(withPrograms)
  change(copy.logs.at(-1))
  assert.throws(()=>read({action:'live',deployment:d,snapshot:copy}))
}
const held=BigInt(state.user.a)
for(const kind of ['release','return']) {
  const intent={kind,user:state.user.address,proxy:state.l1Proxy,root:state.root,token:'A',amount:String(unit)}
  state=await session.post(kind,unit,()=>{},intent)
  const outside=kind==='release'?unit:0n
  assert.equal(BigInt(state.custody.a),outside)
  assert.equal(BigInt(state.user.a),held-outside)
}
assert.equal(submissions,16)
console.log('PASS  Receipt mismatches rejected and L2 ⇄ Chiado proxy balances reconciled')

const nativeBalance=async()=>BigInt(await rpc('eth_call',[{to:d.tokenA,data:'0x70a08231'+wallet.slice(2).padStart(64,'0')},'latest']))
const walletBefore=await nativeBalance()
await assert.rejects(session.reviewNative('swap',unit,'B'),/supported token/)
await assert.rejects(session.reviewNative('return',unit,'A'),/enough/)
for(const kind of ['withdraw','release','return','swap','transfer']){
  const n=unit/10n
  const tx=await session.reviewNative(kind,n,'A',state.proxy.address)
  const {root,quote}=tx.intent
  const request={intent:tx.intent,snapshot:{root,wallet,demo:state.demo.address,quote}}
  assert.match(tx.digest,/^0x[0-9a-f]{64}$/)
  assert.throws(()=>run({action:'build',...request,reviewHash:'0x'+'00'.repeat(32)}),/changed/)
  if(kind==='withdraw'){
    const {witness}=run({action:'build',...request,reviewHash:tx.digest})
    assert.equal((await send({witness,intent:{...tx.intent,to:owner}})).status,400)
    assert.equal((await send({witness,intent:{...tx.intent,token:'B'}})).status,422)
  }
  const before=state
  state=await session.post(kind,n,()=>{},tx)
  const [entry]=state.batches[state.index].entries
  assert.equal(entry.kind,'immediate')
  assert.equal(String(entry.nonce),tx.nonce)
  assert.equal(entry.signingDigest,tx.digest)
  assert.deepEqual(entry.steps.map(({call,...op})=>op),tx.operations)
  assert.equal(BigInt(state.user.a)-BigInt(before.user.a),kind==='return'?n:-n)
  if(kind==='swap'){
    assert.equal(entry.steps.length,5)
    assert.equal(entry.steps[4].amount,'op 2 result word 0')
    assert.equal(BigInt(state.user.b)-BigInt(before.user.b),BigInt(entry.steps[2].call.result))
    assert.equal(tx.intent.quote,entry.steps[2].call.result)
  }
  if(kind==='withdraw') assert.equal(await nativeBalance(),walletBefore+n)
  if(kind==='release') assert.equal(BigInt(state.custody.a),n)
  if(kind==='return') assert.equal(BigInt(state.custody.a),0n)
  await assert.rejects(session.post(kind,n,()=>{},tx),/changed/)
}
assert.equal(submissions,21)
console.log('PASS  Reviewed native operations match the five signed and settled L2 functions')

// Receive before the first deployment. Old funds only move in an explicit
// payment through the original router. Neither transfer touches vault supply.
const stable=state.account.address
assert.equal(state.account.a,'0')
assert.notEqual(stable,proxy)
assert.equal(await code(stable),'0x')
const inventory=state.inventory
const direct=await session.reviewNative('transfer',6n*unit/10n,'A',wallet,{wallet:true})
assert.equal(direct.intent.to,stable)
state=await session.post('transfer',6n*unit/10n,()=>{},direct)
assert.equal(BigInt(state.account.a),6n*unit/10n)
const oldAmount=BigInt(state.proxy.a)
const move=await session.reviewMove(4n*unit/10n,'A')
assert.equal(move.user,proxy)
assert.equal(move.to,stable)
assert.equal(move.kind,'pay')
state=await session.post('pay',4n*unit/10n,()=>{},move)
assert.equal(BigInt(state.account.a),unit)
assert.equal(BigInt(state.proxy.a),oldAmount-4n*unit/10n)
assert.deepEqual(state.inventory,inventory)
assert.equal(await code(stable),'0x')
assert.deepEqual((await recipient.refresh()).account,state.account)
await assert.rejects(session.post('pay',4n*unit/10n,()=>{},move),/changed/)
const stale=await session.reviewFunction(compile(current.redeem,d,state))
await assert.rejects(session.reviewFunction(compile('function executeCrossChain() { l1.withdraw(A, 2 * ONE); }',d,state)),/available A/)
await assert.rejects(session.reviewFunction(compile('function executeCrossChain() { l2.transfer(A, walletProxy, ONE); }',d,state)),/different|recipient/)
console.log('PASS  Both transfer paths credit the same undeployed account and leave inventory unchanged')

const programs=new Set()
for(const [name,count,change] of [['spend',2,-unit/2n],['redeem',2,-unit/2n],['check',2,0n],
  ['send',4,0n],['proxy',3,unit],['split',5,unit],['withdraw',5,0n],['check',1,0n]]){
  const before=state
  const a=await nativeBalance(), b=await onChiado()
  const compiled=compile(current[name],d,state)
  const review=await session.reviewFunction(compiled)
  assert.equal(review.account,stable)
  assert.equal(review.kind,'persistent')
  assert(!programs.has(review.program))
  programs.add(review.program)
  assert.equal(await code(review.program),'0x')
  if(name==='spend'){
    const {user,kind,steps,root,nonce,creationHash}=review
    const intent={user,kind,steps,root,nonce,creationHash}
    const {witness}=run({action:'build',intent,snapshot:{root,wallet}})
    assert.equal((await send({intent,witness})).status,200)
    for (const change of [{kind:'solidity'},{steps:[steps[0],{...steps[1],amount:'1'}]},
      {steps:[steps[0],{...steps[1],to:proxy}]},{steps:[...steps].reverse()}])
      assert.equal((await send({intent:{...intent,...change},witness})).status,422)
  }
  state=await session.post(review.kind,1n,()=>{},review)
  const batch=state.batches.at(-1)
  assert(batch.persistent && batch.functionAccount===stable && batch.program===review.program)
  assert.equal(batch.poster,d.accounts.toLowerCase())
  assert.equal(await code(batch.program),compiled.runtime)
  assert.equal(batch.entries.length,count)
  assert(batch.entries.every(e=>e.effective && e.success && e.consumer===batch.post))
  assert.deepEqual(batch.entries.flatMap(e=>e.steps.filter(s=>s.call.method.startsWith('balanceOf(')).map(s=>s.call.result)),
    review.reads.map(r=>r.value))
  assert.equal(BigInt(state.account.a)-BigInt(before.account.a),change)
  assert.equal(BigInt(state.user.a)-BigInt(before.user.a),name==='spend'?unit/2n:['send','split'].includes(name)?unit:0n)
  assert.deepEqual(state.proxy,before.proxy)
  assert.equal(await nativeBalance()-a,name==='redeem'?unit/2n:0n)
  assert.equal(await onChiado()-b,name==='withdraw'?unit:0n)
  if(name==='spend') await assert.rejects(session.post('persistent',1n,()=>{},stale),/changed/)
  console.log('PASS  Same account, new function · '+name+' · '+count+' calls')
}

for(const b of state.batches){
  const res=await fetch(origin+'/api/receipt?tx='+b.post)
  assert.equal(res.status,200)
  const record=await res.json()
  const verify=row=>verifiedReceipt(row,b,state.inventory,run)
  const {events}=await verify(record)
  assert.equal(events.filter(e=>e.kind==='entry').length,b.entries.length)
  assert.equal(events.at(-1).kind,'settled')
  assert.equal(events.filter(e=>e.kind==='posted').length,1)
  const damage=[
    row=>row.block++, row=>row.logs.reverse(), row=>row.logs.at(-1).data='0x00',
    row=>row.logs.find(l=>l.index===events.find(e=>e.kind==='entry').index).data='0x00',
    row=>row.logs.find(l=>l.index===events.find(e=>e.kind==='posted').index).address=other
  ]
  if(b.program) {
    damage.push(row=>row.logs.find(l=>l.index===b.programLog).topics[3]='0x'+'00'.repeat(32))
    for (const e of events) if (e.readLog!=null || e.kind==='transfer' || e.kind==='approval')
      damage.push(row=>row.logs.find(l=>l.index===(e.readLog??e.index)).data='0x'+'ff'.repeat(32))
  }
  for(const entry of b.entries) if(entry.consumptionLog!=null)
    damage.push(row=>row.logs.find(l=>l.index===entry.consumptionLog).topics[1]='0x'+'00'.repeat(32))
  for(const edit of damage){
    const changed=structuredClone(record)
    edit(changed)
    await assert.rejects(verify(changed),/does not match/)
  }
}
console.log('PASS  Joined all L1 receipts to the L2 replay and rejected mismatched logs, roots and amounts')

// Two reads of the same balance reuse queue index zero. The last transaction
// writes, so neither intermediate root is the root eth_call sees at block end.
async function prepareCall(text) {
  const compiled=compile(text,d,state)
  const {kind,user,root,nonce,steps,creationHash}=await session.reviewFunction(compiled)
  const request={intent:{kind,user,root,nonce,steps,creationHash},snapshot:{root,wallet}}
  const {witness}=run({action:'build',...request})
  const response=await send({intent:request.intent,witness})
  assert.equal(response.status,200)
  const {proof,digest}=await response.json()
  const {to,data}=run({action:'finish',...request,witness,proof,digest,creation:compiled.creation})
  return {from:wallet,to,data,gas:'0x7fffff'}
}
const together=[]
for(const name of ['check','check','send']) together.push(await prepareCall(current[name]))
const hashes=[]
await rpc('evm_setAutomine',[false])
try {
  const startNonce=BigInt(await rpc('eth_getTransactionCount',[wallet,'latest']))
  for(const [i,tx] of together.entries())
    hashes.push(await rpc('eth_sendTransaction',[{...tx,nonce:'0x'+(startNonce+BigInt(i)).toString(16)}]))
  await rpc('evm_mine')
} finally {
  await rpc('evm_setAutomine',[true])
}
const shared=await session.refresh()
const group=shared.batches.slice(-3)
assert.deepEqual(group.map(b=>b.post),hashes)
assert.equal(new Set(group.map(b=>b.blockHash)).size,1)
const [a,b]=group.map(batch=>batch.entries[0])
assert.deepEqual(a.steps[0].call.args,b.steps[0].call.args)
assert.equal(a.queueIndex,0)
assert.equal(b.queueIndex,0)
// The same account can repeat the identical call at position zero.
assert.equal(a.steps[0].call.source,b.steps[0].call.source)
assert.equal(a.proxyEntryHash,b.proxyEntryHash)
assert.equal(group[0].settledRoot,state.root)
assert.equal(group[1].settledRoot,state.root)
assert.equal(group[2].preRoot,state.root)
assert.notEqual(group[2].settledRoot,state.root)
assert.equal(group[2].settledRoot,shared.root)
for(const batch of group){
  const receipt=await (await fetch(origin+'/api/receipt?tx='+batch.post)).json()
  await verifiedReceipt(receipt,batch,shared.inventory,run)
  assert(batch.entries.every(e=>e.consumer===batch.post))
}
const latest=await (await fetch(origin+'/api/state')).json()
for(const change of [
  list=>list.splice(-3,2,list.at(-2),list.at(-3)),
  list=>list.at(-2).blockHash='0x'+'cc'.repeat(32),
  list=>list.at(-1).consumed=list.at(-2).consumed,
  list=>list.at(-1).logIndex=list.at(-2).logIndex
]){
  const copy=structuredClone(latest)
  change(copy.logs)
  assert.throws(()=>read({action:'live',deployment:d,snapshot:copy}))
}
console.log('PASS  Three independent posts in one Anvil block, two identical reads and a final write')

// A contract wallet can call the factory twice within a single receipt.
// Both gateway events and both program events must survive the join.
const fixture=standard({
  language:'Solidity',
  sources:{'Pair.sol':{content:`contract Pair {
    function run(address target, bytes calldata first, bytes calldata second) external {
      (bool ok,bytes memory response) = target.call(first);
      require(ok, string(response));
      (ok,response) = target.call(second);
      require(ok, string(response));
    }
  }`}},
  settings:{outputSelection:{'*':{'*':['evm.bytecode.object']}}}
})
const data='0x'+fixture.contracts['Pair.sol'].Pair.evm.bytecode.object
const created=await rpc('eth_sendTransaction',[{from:owner,data,gas:'0x100000'}])
wallet=(await mined(created)).contractAddress
session.disconnect()
state=await session.connect()
const first=await prepareCall(current.check), last=await prepareCall(current.send)
const pairData=execFileSync('cast',['calldata','run(address,bytes,bytes)',first.to,first.data,last.data],{encoding:'utf8'}).trim()
const combinedTx={from:owner,to:wallet,data:pairData,gas:'0xffffff'}
await rpc('eth_call',[combinedTx,'latest'])
const combined=await rpc('eth_sendTransaction',[combinedTx])
await mined(combined)
const paired=await session.refresh()
const parts=paired.batches.slice(-2)
assert.deepEqual(parts.map(b=>b.post),[combined,combined])
assert.equal(parts[0].moreInTransaction,true)
assert.equal(parts[0].gatewayLog,parts[1].previousGatewayLog)
assert.equal(parts[0].settledRoot,parts[1].preRoot)
assert.equal(parts[1].settledRoot,paired.root)
const combinedReceipt=await (await fetch(origin+'/api/receipt?tx='+combined)).json()
for(const batch of parts) {
  const {events}=await verifiedReceipt(combinedReceipt,batch,paired.inventory,run)
  assert.equal(events.at(-1).index,batch.gatewayLog)
  const missing=structuredClone(combinedReceipt)
  const read=events.find(e=>e.readLog!=null)
  missing.logs=missing.logs.filter(l=>l.index!==read.readLog)
  await assert.rejects(verifiedReceipt(missing,batch,paired.inventory,run),/does not match/)
}
console.log('PASS  Two batches and two Solidity programs matched to their own logs in a single wallet receipt')
