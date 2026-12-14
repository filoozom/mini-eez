// Exercise the already deployed rollup in a disposable copy of finalized Chiado state.
// The only allowed transport is a local Anvil fork. Its wallet has no private key here.
import {readFileSync,lstatSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
import deployment from './dist/deployment.mjs'
import {runtime} from './dist/runtime.mjs'
import {networkSession} from './dist/wallet.mjs'
import {quote,unit} from './dist/ui.mjs'
import {client,handle} from './worker/chiado.mjs'

const endpoint = 'http://127.0.0.1:18865'
const nativeFetch = globalThis.fetch
const rpc = client(endpoint)
const call = async (method,params=[]) => (await rpc([[method,params]]))[0]
// Both a pending receipt and successful Anvil control methods can return JSON null.
async function local(method,params) {
  assert(method.startsWith('anvil_') || ['eth_getTransactionReceipt','eth_estimateGas'].includes(method))
  const res = await nativeFetch(endpoint,{method:'POST',redirect:'error',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',method,params,id:42})})
  const response = await res.json()
  assert.ok(res.ok && response.id===42 && !response.error && 'result' in response,
    method + ' ' + (response.error?.message || res.status))
  return response.result
}
const module = file => new WebAssembly.Module(readFileSync(new URL(file,import.meta.url)))
const random = size => '0x'+randomBytes(size).toString('hex')
const forkBlock = 24440333
const d = {...deployment}
const wallet = random(20)
const origin = 'http://127.0.0.1:4189'
let sign

// Keep signed batch requests in memory, and reject any non-loopback HTTP or redirects.
globalThis.fetch = async (url,options) => {
  if (String(url)===endpoint) return nativeFetch(endpoint,{...options,redirect:'error'})
  assert.equal(new URL(url).origin,origin)
  return handle(new Request(url,options),d,rpc,sign)
}
assert.match(await call('web3_clientVersion'),/^anvil/i)
const info = await call('anvil_nodeInfo')
assert.equal(info.forkConfig.forkBlockNumber,forkBlock)
assert.equal(Number(info.currentBlockNumber),forkBlock,'Start with a fresh fork')
assert.equal(Number(info.environment.chainId),10200)
let secret
if (process.argv.includes('--test-signer')) {
  // Only on the fresh loopback fork checked above. The ECDSAProofSystem stores
  // its signer in slot 1. Check the original value before installing a test fixture.
  const word = address => '0x'+address.slice(2).toLowerCase().padStart(64,'0')
  const slot = () => call('eth_getStorageAt',[d.proofSystem,'0x1','latest'])
  assert.equal(await slot(),word(d.proofSigner))
  secret = '0x'+'1'.padStart(64,'0') // public test scalar
  d.proofSigner = '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf'
  await local('anvil_setStorageAt',[d.proofSystem,'0x1',word(d.proofSigner)])
  assert.equal(await slot(),word(d.proofSigner))
} else {
  assert.equal(process.argv.length,2,'Unknown test option')
  const secretPath = new URL('../.chiado-attester.key',import.meta.url)
  const stat = lstatSync(secretPath)
  assert(stat.isFile() && !(stat.mode & 0o077),'Protect the local attester key first')
  secret = readFileSync(secretPath,'utf8').trim()
}
const attester = module('worker/attester.wasm')
sign = data => runtime(attester)({...data,secret})
const run = runtime(module('dist/mini.wasm'))
const posts = []
const provider = {async request({method,params}) {
  if (['eth_requestAccounts','eth_accounts'].includes(method)) return [wallet]
  if (method==='eth_getTransactionReceipt') return local(method,params)
  assert(['eth_chainId','eth_call','eth_sendTransaction'].includes(method))
  if (method === 'eth_sendTransaction') {
    assert.ok([d.gateway,d.payments].some(g=>g.toLowerCase()===params[0].to.toLowerCase()))
    assert.equal(params[0].from,wallet)
    assert.equal(params[0].value,'0x0')
    const gas = BigInt(await local('eth_estimateGas',params))
    params[0].gas = '0x'+(gas*12n/10n).toString(16)
    posts.push(gas)
  }
  return call(method,params)
}}
await local('anvil_setBalance',[wallet,'0xde0b6b3a7640000'])
await local('anvil_impersonateAccount',[wallet])
// This fork is pinned to the original gateway deployment. Deploy the companion
// contract normally into the fork, and use its actual init code hash.
const artifact = JSON.parse(readFileSync(new URL('../contracts/out/MiniPayments.sol/MiniPayments.json',import.meta.url)))
const create = await call('eth_sendTransaction',[{from:wallet,gas:'0x500000',
  data:artifact.bytecode.object+d.gateway.slice(2).padStart(64,'0')}])
let creation
for (let i=0; i<120 && !creation; i++) {
  creation = await local('eth_getTransactionReceipt',[create])
  if (!creation) await new Promise(resolve=>setTimeout(resolve,250))
}
assert.ok(creation,'Payments deployment receipt missing on fork')
assert.equal(Number(creation.status),1)
d.payments = creation.contractAddress
d.accountInitCodeHash = await call('eth_call',[{to:d.payments,data:'0x5b3fb82f'},'latest'])
console.log('PASS  Fork payments',d.payments,d.accountInitCodeHash)
const seed = random(32)
const options = {origin,headers:{Origin:origin},provider,seed}
const session = networkSession(d,run,options)
try {
  let state = await session.connect()
  assert.equal(state.root,d.initialRoot)
  assert.equal(state.batches.length,0)
  for (const [action,n,who] of [['deposit',500n,'user'],['swap',100n,'user'],['fund',300n,'demo'],['demo',100n,'demo']]) {
    const prior = state
    const amount = n*unit
    state = await session.post(action,amount,()=>{})
    const batch = state.batches.at(-1)
    assert.equal(batch.preRoot,prior.root)
    assert.equal(batch.settledRoot,state.root)
    assert.equal(batch.wallet.toLowerCase(),wallet.toLowerCase())
    assert.ok(batch.entries.every(e=>e.effective))
    assert.ok(state.inventory.every(row=>row.equal))
    const swap = ['swap','demo'].includes(action)
    assert.equal(BigInt(state[who].a)-BigInt(prior[who].a),swap ? -amount : amount)
    if (swap) assert.equal(BigInt(state[who].b),quote(amount,prior.pool))
    console.log('PASS  Fork',action,'gas',batch.gasUsed,'·',batch.entries.length,'entries')
  }
  const receiver = networkSession(d,runtime(module('dist/mini.wasm')),{...options,seed:random(32)})
  const initial = await receiver.connect()
  assert.notEqual(initial.user.address,state.user.address)
  assert.equal(await receiver.checkKey(),initial.user.address)
  for (const [token,n] of [['A',7n*unit],['B',unit/2n]]) {
    const prior = state
    const transfer = await session.reviewTransfer(n,token,initial.user.address)
    state = await session.post('transfer',n,()=>{},transfer)
    const latest = await receiver.refresh()
    const key = token.toLowerCase()
    const batch = state.batches.at(-1)
    assert.equal(latest.root,state.root)
    assert.equal(BigInt(prior.user[key])-BigInt(state.user[key]),n)
    assert.equal(BigInt(latest.user[key])-BigInt(initial.user[key]),n)
    assert.deepEqual(state.pool,prior.pool)
    assert.deepEqual(state.inventory,prior.inventory)
    assert.equal(batch.entries.length,1)
    assert.equal(batch.entries[0].steps[0].op,'Transfer')
    console.log('PASS  Fork L2 transfer of',token,'gas',batch.gasUsed,'· sender and recipient agree')
  }
  const prior = state
  for (const [token,n] of [['A',20n*unit],['B',unit]]) {
    const credit = await session.reviewTransfer(n,token,wallet)
    assert.equal(credit.to,state.proxy.address)
    state = await session.post(credit.kind,n,()=>{},credit)
    assert.equal(BigInt(state.proxy[token.toLowerCase()]),n)
  }
  const back = await session.reviewTransfer(unit,'B',state.user.address,{from:'proxy'})
  state = await session.post(back.kind,unit,()=>{},back)
  assert.equal(state.proxy.b,'0')
  assert.equal(state.user.b,prior.user.b)
  const fresh = networkSession(d,runtime(module('dist/mini.wasm')),{...options,seed:random(32)})
  const second = (await fresh.connect()).user.address
  const top = await session.reviewTransfer(11n*unit,'A',initial.user.address,{from:'proxy',second})
  state = await session.post(top.kind,11n*unit,()=>{},top)
  const batch = state.batches.at(-1)
  assert.equal(batch.entries.length,8)
  assert.ok(batch.entries.every(e=>e.effective && e.success && e.consumer===batch.post))
  assert.equal(BigInt(state.proxy.a),5n*unit)
  assert.equal(BigInt((await receiver.refresh()).user.a),11n*unit)
  assert.equal(BigInt((await fresh.refresh()).user.a),11n*unit)
  assert.deepEqual(state.inventory,prior.inventory)
  assert.deepEqual(state.pool,prior.pool)
  assert.equal(posts.length,10)
  console.log('PASS  Fork proxy transfers and eight synchronous ledger calls · multicall gas',batch.gasUsed)
  const replay = networkSession(d,runtime(module('dist/mini.wasm')),options)
  const recovered = await replay.connect()
  assert.equal(recovered.root,state.root)
  assert.deepEqual(recovered.user,state.user)
  assert.deepEqual(recovered.demo,state.demo)
  assert.deepEqual(recovered.proxy,state.proxy)
  console.log('PASS  Fresh WASM instance replayed all gateway events · final root',state.root)
} finally {
  await local('anvil_stopImpersonatingAccount',[wallet])
}
