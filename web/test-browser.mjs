// Exercise the shipped builder and attester offline with a synthetic, empty Chiado snapshot.
// This test uses the public scalar 1 and never contacts a network or loads an operator key.
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {runtime} from './dist/runtime.mjs'
import {amount,format,unit,quote} from './dist/ui.mjs'
import deployment from './dist/deployment.mjs'

const load = name => new WebAssembly.Module(readFileSync(new URL(name,import.meta.url)))
const module = load('dist/mini.wasm')
for (const item of WebAssembly.Module.imports(module)) assert.equal(item.module,'wasi_snapshot_preview1')
const run = runtime(module)
const sign = runtime(load('worker/attester.wasm'))
const secret = '0x' + '1'.padStart(64,'0')
const d = {...deployment,proofSigner:'0x7e5f4552091a69125d5dfcb7b8c2659029395bdf'}
const snapshot = {
  l1Block:d.registrationBlock,blockHash:'0x'+'23'.repeat(32),root:d.initialRoot,logs:[],demo:null,
  pool:{address:d.amm,a:String(100000n*unit),b:String(100000n*unit)},held:{A:'0',B:'0'}
}
for (const n of [1n,unit-1n,unit,100n*unit,1_000_000n*unit])
  assert.equal(amount(format(n,18)),n)
for (const n of ['','-1','1e2','1.0000000000000000001','Infinity','0x1','1,000']) assert.equal(amount(n),null)
assert.equal(quote(10n*unit,snapshot.pool),9969006090092817746n)
assert.throws(()=>run({action:'start'}))
const current = {action:'live',snapshot,deployment:d}
const initial = run(current)
assert.equal(initial.root,d.initialRoot)
assert.equal(initial.user,null)
assert.throws(()=>run({action:'checkKey'}),/Connect a wallet/)
assert.equal(initial.batches.length,0)
assert.ok(initial.inventory.every(row=>row.equal))
const seed = '0x' + 'a7'.repeat(32)
const state = run({...current,seed})
assert.equal(state.user.a,'0')
assert.equal(state.user.b,'0')
assert.deepEqual(run({action:'checkKey'}),{address:state.user.address})
assert.equal(run({...current,seed}).user.address,state.user.address)
const intent = {kind:'deposit',amount:unit.toString(),root:state.root,user:state.user.address,quote:'0'}
const request = {intent,snapshot}
const {witness} = run({action:'build',...request})
const {proof,digest} = sign({...request,witness,deployment:d,secret})
const finish = {action:'finish',...request,witness,proof,digest}
const tx = run(finish)
assert.equal(tx.to.toLowerCase(),d.gateway.toLowerCase())
assert.notEqual(tx.root,d.initialRoot)
assert.throws(()=>run({...finish,proof:'0x'+'00'.repeat(65)}))
assert.throws(()=>run({...finish,digest:tx.root}))
assert.throws(()=>run({...finish,action:'build',intent:{...intent,amount:'0'}}))
assert.throws(()=>run({...finish,action:'build',intent:{...intent,kind:'swap',quote:'1'},snapshot:{...snapshot,quote:'1'}}))
assert.throws(()=>run({...current,snapshot:{...snapshot,root:tx.root}}),/history differs/)
assert.throws(()=>run({action:'build',...request}),/refresh/)
assert.ok(!JSON.stringify({state,witness,tx}).includes(seed.slice(2)))
console.log('PASS  Chiado WASM replay, quote, deposit, proof verification and rejection of missing events')
