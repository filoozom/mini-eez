// Check Solc, local EVM discovery, the Rust ledger and signed calldata together.
// This harness has no network provider and uses the public test scalar 1.
import {readFileSync as file} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {compile,standard} from './test-compiler.mjs'
import {runtime} from './dist/runtime.mjs'
import {template,starterBody,examples as current,ledger,bridge,compilerVersion,signature,bodyOf,functionSource} from './dist/solidity.mjs'
import {examples} from './legacy-examples.mjs'
import {unit} from './dist/ui.mjs'
import deployment from './dist/deployment.mjs'

const read=name=>file(new URL(name,import.meta.url))
const run=runtime(new WebAssembly.Module(read('dist/mini.wasm')))
const sign=runtime(new WebAssembly.Module(read('worker/attester.wasm')))
const d={...deployment,proofSigner:'0x7e5f4552091a69125d5dfcb7b8c2659029395bdf'}
const secret='0x'+'1'.padStart(64,'0'), seed='0x'+'ac'.repeat(32)
const wallet='0x'+'44'.repeat(20), nonce='0x'+'22'.repeat(32)
const snapshot={l1Block:d.registrationBlock,blockHash:'0x'+'23'.repeat(32),root:d.initialRoot,logs:[],demo:null,
  held:{A:'0',B:'0'},wallet}
const old={...d}
delete old.accounts
delete old.persistentAccountInitCodeHash
run({action:'live',seed,deployment:old,snapshot:{...snapshot,wallet:null}})
snapshot.proxy=run({action:'walletAccount',owner:wallet}).to
const state=run({action:'live',seed,deployment:old,snapshot})
const discover=({creation,runtime})=>run({action:'discoverFunction',creation,runtime,wallet,nonce})
const build=text=>compile(text,d,state)
const invoke=body=>discover(build(template.replace('// Write code here',body)))

const html=read('dist/index.html').toString()
assert.ok(html.includes('id="function-signature"') && html.includes('id="function-end">}</code>'))
assert.match(html,/id="function-signature"[\s\S]*<div id="function-body"><\/div>[\s\S]*id="function-end"/)
assert.equal(signature,'function executeCrossChain() {')
assert.equal(bodyOf(template),starterBody)
assert.equal(starterBody,'\n  // Write code here\n  ')
assert.equal(bodyOf(functionSource('')),'')
assert.equal(discover(build(functionSource(starterBody+'l2.balanceOf(A, browser);'))).steps.length,1)
assert.throws(()=>build(functionSource(starterBody+'l2.mint(A, ONE);')),/Line 4 .*l1.mint/)
for (const example of Object.values(examples)) assert.equal(functionSource(bodyOf(example)),example)
assert.throws(()=>bodyOf('function edit() {}'),/complete executeCrossChain/)
assert.throws(()=>build(functionSource('l2.balanceOf(A, browser); } function other() {')),/Keep one function/)
assert.throws(()=>build(template),/Add a call/)
assert.throws(()=>build(template+' function other() {}'),/Keep one function/)
assert.throws(()=>invoke('l2.mint(A, ONE);'),/Line 3 .*l1.mint/)
assert.throws(()=>invoke('assembly { stop() } l2.balanceOf(A, browser);'),/supplied/)
assert.throws(()=>invoke('browser.call(""); l2.balanceOf(A, browser);'),/Only l1/)
assert.throws(()=>invoke('l1.mint(A, ONE);'),/at least one L2/)
assert.throws(()=>invoke('l1.deposit(A, ONE);'),/Mint enough/)
assert.throws(()=>invoke('l1.mint(A, ONE); l1.deposit(A, ONE);'),/Send or withdraw/)
assert.throws(()=>invoke('l2.transfer(A, browser, ONE);'),/Deposit enough/)
assert.throws(()=>invoke('l1.mint(A, ONE); l1.deposit(A, ONE); l1.withdraw(B, ONE);'),/Deposit enough/)
assert.throws(()=>invoke('l2.balanceOf(A, msg.sender);'.repeat(9)),/eight calls/)
assert.throws(()=>invoke('l2.balanceOf(A, browser); while (true) {}'),/reverted|gas/)
assert.throws(()=>discover(build(examples.check)),/Need one A/)
assert.equal(invoke('if (l2.balanceOf(A, browser) == 0) { l2.balanceOf(B, browser); }').steps.length,2)
assert.equal(invoke('if (l2.balanceOf(A, browser) > 0) { l2.balanceOf(B, browser); }').steps.length,1)

for (const [name,ops,reads] of [
  ['send',[0,1,2,3],[unit]],
  ['proxy',[0,1,2,3],[unit]],
  ['split',[0,1,2,3,3,2],[2n*unit,0n]],
  ['withdraw',[0,1,2,4,2],[unit,0n]]
]){
  const compiled=build(examples[name])
  assert.equal(compiled.text,examples[name])
  const sources=compiled.input.stdJsonInput.sources
  assert.ok(sources['Function.sol'].content.includes(compiled.text))
  for (const abi of [ledger,bridge]) assert.ok(sources['MinEEZ.sol'].content.includes(abi))
  const {steps,creationHash,runtimeHash}=discover(compiled)
  assert.equal(run({action:'codeHash',code:compiled.runtime}),runtimeHash)
  assert.deepEqual(steps.map(s=>s.op),ops)
  if (name==='send' || name==='proxy') {
    const recipient=name==='send'?state.user.address:state.proxy.address
    assert.equal(steps[3].to.toLowerCase(),recipient.toLowerCase())
    assert.notEqual(steps[3].to.toLowerCase(),wallet.toLowerCase())
    assert.equal(steps[3].amount,String(unit))
  }
  const intent={kind:'solidity',user:wallet,nonce,steps,creationHash,root:state.root}
  const review=run({action:'reviewProgram',intent,snapshot})
  assert.notEqual(review.account,review.program)
  assert.deepEqual(review.reads.map(r=>BigInt(r.value)),reads)
  if (name==='split') {
    assert.equal(steps[3].to,state.user.address)
    assert.equal(steps[4].to.toLowerCase(),state.proxy.address.toLowerCase())
    assert.equal(steps[3].amount,String(unit))
    assert.equal(steps[4].amount,String(unit))
  }
  const {witness}=run({action:'build',intent,snapshot})
  const request={intent,snapshot,witness}
  const {proof,digest}=sign({...request,deployment:d,secret})
  const finish={action:'finish',...request,proof,digest,creation:compiled.creation}
  const tx=run(finish)
  assert.equal(tx.to.toLowerCase(),d.functions.toLowerCase())
  assert.equal(tx.data.slice(0,10),'0xec2c0c4e')
  assert.ok(tx.data.includes(compiled.creation.slice(2)))
  assert.throws(()=>run({...finish,creation:compiled.creation+'00'}),/changed/)
  for(const change of [{nonce:creationHash},{creationHash:nonce},{user:d.vault},{steps:steps.slice(1)}])
    assert.throws(()=>sign({...request,intent:{...intent,...change},deployment:d,secret}))
  assert.throws(()=>discover({...compiled,runtime:'0x00ff'}),/Unexpected/)
}
const account=JSON.parse(read('dist/function-account.json'))
assert.equal(account.compilerVersion,compilerVersion)
for (const [path,{content}] of Object.entries(account.stdJsonInput.sources))
  assert.equal(content,read('../contracts/'+path).toString())
const compiled=standard(account.stdJsonInput).contracts['src/MiniFunctionAccount.sol'].MiniFunctionAccount.evm
assert.equal(run({action:'codeHash',code:'0x'+compiled.bytecode.object}),d.functionAccountInitCodeHash)
assert.equal(createHash('sha256').update(Buffer.from(compiled.deployedBytecode.object,'hex')).digest('hex'),
  d.functionAccountCodeSha256)
console.log('PASS  Solidity source, real compiler, branching EVM calls, token budgets, proof binding and account bytecode')

const reusable=JSON.parse(read('dist/persistent-account.json'))
assert.equal(reusable.compilerVersion,compilerVersion)
for (const [path,{content}] of Object.entries(reusable.stdJsonInput.sources))
  assert.equal(content,read('../contracts/'+path).toString())
const active=standard(reusable.stdJsonInput).contracts['src/MiniAccount.sol'].MiniAccount.evm
assert.equal(run({action:'codeHash',code:'0x'+active.bytecode.object}),d.persistentAccountInitCodeHash)
assert.equal(createHash('sha256').update(Buffer.from(active.deployedBytecode.object,'hex')).digest('hex'),
  d.persistentAccountCodeSha256)
const block={...snapshot,l1Block:d.accountsBlock}
run({action:'live',seed,deployment:d,snapshot:{...block,wallet:null}})
block.account=run({action:'walletAccount',owner:wallet}).to
assert.notEqual(block.account,block.proxy)
assert.throws(()=>run({action:'live',seed,deployment:d,snapshot:{...block,account:block.proxy}}),/account mismatch/)
const session=run({action:'live',seed,deployment:d,snapshot:block})
const stable=text=>{
  const compiled=compile(text,d,session)
  const {creation,runtime}=compiled
  const kind='persistent'
  const {steps,creationHash}=run({action:'discoverFunction',creation,runtime,wallet,nonce,kind})
  const intent={kind,user:wallet,nonce,steps,creationHash,root:session.root}
  const review=run({action:'reviewProgram',intent,snapshot:block})
  assert.equal(review.account,block.account)
  const {witness}=run({action:'build',intent,snapshot:block})
  const request={intent,snapshot:block,witness}
  const result=sign({...request,deployment:d,secret})
  const finish={action:'finish',...request,...result,creation}
  const tx=run(finish)
  assert.equal(tx.to.toLowerCase(),d.accounts.toLowerCase())
  assert.equal(tx.data.slice(0,10),'0xec2c0c4e')
  assert.throws(()=>run({...finish,creation:creation+'00'}),/changed/)
  assert.throws(()=>sign({...request,intent:{...intent,kind:'solidity'},deployment:d,secret}))
  return {steps,...review}
}
for(const text of Object.values(current)) assert.equal(functionSource(bodyOf(text)),text)
const seen=new Set()
for(const [name,ops,reads] of [
  ['send','20123',[0n,unit]], ['proxy','2012',[0n,unit]],
  ['split','201232',[0n,2n*unit,unit]], ['withdraw','201242',[0n,unit,0n]]
]){
  const result=stable(current[name])
  assert.equal(result.steps.map(s=>s.op).join(''),ops)
  assert.deepEqual(result.reads.map(r=>BigInt(r.value)),reads)
  assert(!seen.has(result.program))
  seen.add(result.program)
}
for (const name of ['spend','redeem']) assert.throws(()=>stable(current[name]),/Keep at least 0.5 A/)
assert.throws(()=>stable(current.check),/Need one A/)
for(const invalid of ['l1.withdraw(A, ONE);','l2.transfer(A, browser, ONE);'])
  assert.throws(()=>stable(functionSource('  '+invalid)),/available A/)
assert.throws(()=>stable(functionSource('  l1.mint(A, ONE);\n  l2.balanceOf(A, msg.sender);')),/Deposit all/)
console.log('PASS  Reusable account source, deterministic addresses, actual reads, kept deposits and overspend rejection')
