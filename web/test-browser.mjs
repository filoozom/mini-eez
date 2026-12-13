// Socket-free regression for the exact module distributed to the browser.
import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {runtime} from './dist/runtime.mjs'
import {amount,format,unit,quote} from './dist/ui.mjs'
import deployment from './dist/deployment.mjs'

const load = name => readFileSync(new URL(name,import.meta.url))
const native = JSON.parse(load('../docs/demo.json'))
assert.deepEqual(JSON.parse(load('dist/example.json')),native)
const module = new WebAssembly.Module(load('dist/mini.wasm'))
for (const item of WebAssembly.Module.imports(module)) assert.equal(item.module,'wasi_snapshot_preview1')
const run = runtime(module)
const call = (action,n=100n*unit) => run({action, amount:n.toString()})
for (const n of [1n,unit-1n,unit,100n*unit,1_000_000n*unit])
  assert.equal(amount(format(n,18)),n)
for (const n of ['','-1','1e2','1.0000000000000000001','Infinity','0x1','1,000']) assert.equal(amount(n),null)
const initial = call('start')
assert.equal(initial.initialRoot,native.initialRoot)
assert.equal(initial.batches[0].settledRoot,native.batches[0].settledRoot)
assert.equal(initial.batches.length,2)
assert.equal(BigInt(initial.user.a),500n*unit)
assert.equal(BigInt(initial.demo.a),300n*unit)
assert.notEqual(initial.vault.toLowerCase(),deployment.vault.toLowerCase())
const batches = initial.batches.slice()
let previous = initial
for (const [action,i,who] of [['swap',2,'user'],['demo',3,'demo'],['stale',null,'user']]) {
  const next = call(action)
  const [batch] = next.batches
  assert.equal(next.batches.length,1)
  assert.equal(batch.preRoot,previous.root)
  assert.equal(batch.settledRoot,next.root)
  assert.ok(next.inventory.every(row=>row.equal))
  assert.equal(BigInt(previous[who].a)-BigInt(next[who].a),100n*unit)
  if (i !== null) {
    // Both sandbox accounts are pre-funded. After both deposits and the first swap,
    // the state matches the CLI run, even though its second deposit occurs later.
    assert.equal(next.root,native.batches[i].settledRoot)
    assert.equal(BigInt(next[who].b),quote(100n*unit,previous.pool))
  } else {
    assert.equal(next.receipt.failedAttempts.length,1)
    assert.notEqual(next.receipt.failedAttempts[0].l1Tx,batch.post)
    batch.failedAttempts = next.receipt.failedAttempts
  }
  batches.push(batch)
  previous = next
}
assert.throws(()=>call('swap',301n*unit),/Insufficient/)
assert.throws(()=>call('deposit',0n))
assert.throws(()=>call('fund',1_000_001n*unit))
assert.equal(call('state').root,previous.root)
const added = call('deposit',amount('1.25'))
assert.equal(added.user.a,amount('301.25').toString())
const report = {...added,batches:[...batches,...added.batches]}
assert.equal(call('start').root,initial.root)
assert.ok(!/seed|privateKey|secret/i.test(JSON.stringify(report)))
if (process.argv[2]) writeFileSync(process.argv[2],JSON.stringify(report))
console.log('PASS  Browser WASM replay matches native roots, both routes, retry, reset and amount validation')
