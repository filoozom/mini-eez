// Exercise the already deployed rollup in a disposable copy of finalized Chiado state.
// The only allowed transport is a local Anvil fork. Its wallet has no private key here.
import {readFileSync,lstatSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
import d from './dist/deployment.mjs'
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
  assert(method.startsWith('anvil_') || method==='eth_getTransactionReceipt')
  const res = await nativeFetch(endpoint,{method:'POST',redirect:'error',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',method,params,id:42})})
  const response = await res.json()
  assert.ok(res.ok && response.id===42 && !response.error && 'result' in response,method)
  return response.result
}
const module = file => new WebAssembly.Module(readFileSync(new URL(file,import.meta.url)))
const random = size => '0x'+randomBytes(size).toString('hex')
const forkBlock = 24440333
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
const secretPath = new URL('../.chiado-attester.key',import.meta.url)
const stat = lstatSync(secretPath)
assert(stat.isFile() && !(stat.mode & 0o077),'Protect the local attester key first')
const secret = readFileSync(secretPath,'utf8').trim()
const attester = module('worker/attester.wasm')
sign = data => runtime(attester)({...data,secret})
const run = runtime(module('dist/mini.wasm'))
const posts = []
const provider = {async request({method,params}) {
  if (['eth_requestAccounts','eth_accounts'].includes(method)) return [wallet]
  if (method==='eth_getTransactionReceipt') return local(method,params)
  assert(['eth_chainId','eth_call','eth_sendTransaction'].includes(method))
  if (method === 'eth_sendTransaction') {
    assert.equal(params[0].to.toLowerCase(),d.gateway.toLowerCase())
    assert.equal(params[0].from,wallet)
    assert.equal(params[0].value,'0x0')
    const gas = BigInt(await call('eth_estimateGas',params))
    params[0].gas = '0x'+(gas*12n/10n).toString(16)
    posts.push(gas)
  }
  return call(method,params)
}}
await local('anvil_setBalance',[wallet,'0xde0b6b3a7640000'])
await local('anvil_impersonateAccount',[wallet])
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
  assert.equal(posts.length,4)
  const replay = networkSession(d,runtime(module('dist/mini.wasm')),options)
  const recovered = await replay.connect()
  assert.equal(recovered.root,state.root)
  assert.deepEqual(recovered.user,state.user)
  assert.deepEqual(recovered.demo,state.demo)
  console.log('PASS  Fresh WASM instance replayed all gateway events · final root',state.root)
} finally {
  await local('anvil_stopImpersonatingAccount',[wallet])
}
