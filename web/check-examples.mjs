// Read-only acceptance check for the published guides. This uses finalized
// Chiado data and the same compiler, verifier and receipt decoder as the site.
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {client,handle,snapshot} from './worker/chiado.mjs'
import {runtime} from './dist/runtime.mjs'
import {unit} from './dist/ui.mjs'
import {examples} from './dist/solidity.mjs'
import {guides,receipts} from './dist/guides.mjs'
import {verifiedReceipt} from './dist/receipt.mjs'
import {verifiedFunction} from './dist/verification.mjs'
import {compile} from './test-compiler.mjs'
import d from './dist/deployment.mjs'

const read=file=>readFileSync(new URL(file,import.meta.url))
const {runs,wallet,browser,proxy}=JSON.parse(read('../docs/chiado-examples.json'))
const check=JSON.parse(read('../docs/chiado-function.json'))
const payments=JSON.parse(read('../docs/chiado-payments.json'))
const rpc=client(process.env.MINI_L1_RPC || 'https://rpc.chiadochain.net')
const run=runtime(new WebAssembly.Module(read('dist/mini.wasm')))
const view=await snapshot(rpc,d,wallet,null,'finalized')
const state=run({action:'live',deployment:d,snapshot:view})
assert.equal(state.proxy.address,proxy)
assert.equal(receipts.pay,payments.actions.pay.transactionHash)
assert.equal(receipts.check,check.receipt.transactionHash)
assert.deepEqual(Object.keys(examples).sort(),Object.keys(guides).sort())
assert(state.inventory.every(t=>t.covered))
console.log('Finalized through block',state.l1Block,'·',state.batches.length,'batches')

const block=n=>'0x'+n.toString(16)
const root=n=>['eth_call',[{to:d.eez,data:'0xef678d27'+BigInt(d.rollupId).toString(16).padStart(64,'0')},block(n)]]
const balance=(target,who,n)=>['eth_call',[{to:target,data:'0x70a08231'+who.slice(2).padStart(64,'0')},block(n)]]
for(const [name,id] of Object.entries(receipts)){
  const b=state.batches.find(b=>b.post===id)
  assert(b,'No finalized receipt for '+name)
  assert.equal(b.wallet,wallet)
  assert.equal(b.walletProxy,proxy.toLowerCase())
  const response=await handle(new Request('https://localhost/api/receipt?tx='+id),d,rpc,null)
  assert.equal(response.status,200)
  const receipt=await verifiedReceipt(await response.json(),b,state.inventory,run)
  assert.equal(receipt.from,wallet)
  assert.equal(receipt.value,'0')
  assert(b.entries.every(e=>e.effective && e.success))
  const item=runs[name]
  if(item) {
    for(const key of ['post','block','blockHash','program','functionAccount','preRoot','settledRoot'])
      assert.equal(b[key],item[key],name+' '+key)
    assert.equal(Number(receipt.gasUsed),item.gasUsed)
  }
  const [before,after]=await rpc([root(b.block-1),root(b.block)])
  assert.equal('0x'+before.slice(66,130),b.preRoot)
  assert.equal('0x'+after.slice(66,130),b.settledRoot)
  const delta=addr=>{
    const row=b.balances.find(r=>r.address===addr.toLowerCase() && r.token===d.tokenA.toLowerCase())
    assert(row,'Missing account balance')
    return BigInt(row.settled)-BigInt(row.before)
  }
  if(name==='toL1' || name==='toL2'){
    const out=name==='toL1', [e]=b.entries, owner=check.browser.toLowerCase()
    assert.equal(b.entries.length,1)
    assert.equal(e.kind,'immediate')
    assert.equal(e.sender,owner)
    assert.deepEqual(e.steps.map(s=>s.op),out?['BridgeOut']:['L1Call','BridgeIn'])
    assert.deepEqual(e.steps.map(s=>s.call.method.split('(')[0]),out?['releaseToProxy']:['approve','pull'])
    const size=unit/4n, change=out?-size:size
    assert.equal(delta(owner),change)
    const supply=b.supply.find(t=>t.token===d.tokenA.toLowerCase())
    assert.equal(BigInt(supply.settled)-BigInt(supply.before),change)
    // Derive the L1 custody address from EEZ, independently of the L2 wallet proxy.
    const data='0xeb20c0aa'+owner.slice(2).padStart(64,'0')+BigInt(d.rollupId).toString(16).padStart(64,'0')
    const [address]=await rpc([['eth_call',[{to:d.eez,data},block(b.block)]]])
    const custody='0x'+address.slice(-40)
    const [from,to]=out?[b.vault,custody]:[custody,b.vault]
    assert(receipt.events.some(ev=>ev.kind==='transfer' && ev.token==='A' && ev.from===from &&
      ev.to===to && BigInt(ev.amount)===size))
    const [x,y,v,w]=await rpc([balance(d.tokenA,custody,b.block-1),balance(d.tokenA,custody,b.block),
      balance(d.tokenA,b.vault,b.block-1),balance(d.tokenA,b.vault,b.block)])
    assert.equal(BigInt(y)-BigInt(x),-change)
    assert.equal(BigInt(w)-BigInt(v),change)
    console.log('PASS ',name,'· L1 proxy, vault and L2 supply ·',id)
    continue
  }
  if(name==='native' || name==='pay'){
    const [e]=b.entries
    assert.equal(b.entries.length,1)
    if(name==='native'){
      assert.equal(e.kind,'immediate')
      assert.equal(e.tx,item.entry)
      assert.equal(e.sender,browser.toLowerCase())
      assert.equal(e.steps[0].op,'Transfer')
      assert.equal(e.steps[0].to,proxy.toLowerCase())
      assert.equal(delta(proxy),2n*unit)
      assert.equal(delta(browser),-2n*unit)
    }else{
      assert.equal(e.kind,'deferred')
      assert.equal(e.consumer,id)
      assert.equal(e.steps[0].call.source,proxy.toLowerCase())
      assert.equal(delta(proxy),-unit/20n)
    }
    assert(b.supply.every(t=>t.before===t.settled))
    console.log('PASS ',name,e.kind,'·',id)
    continue
  }
  assert.equal(receipt.to,d.functions.toLowerCase())
  assert.equal(receipt.method,'0xec2c0c4e')
  const [tx,code,account]=await rpc([['eth_getTransactionByHash',[id]],
    ['eth_getCode',[b.program,block(b.block)]],['eth_getCode',[b.functionAccount,block(b.block)]]])
  const actor=name==='check'?check.browser:browser
  const compiled=compile(examples[name],d,{user:{address:actor},proxy:{address:proxy}})
  const offset=10+Number('0x'+tx.input.slice(138,202))*2
  const size=Number('0x'+tx.input.slice(offset,offset+64))*2
  assert.equal('0x'+tx.input.slice(offset+64,offset+64+size),compiled.creation)
  assert.equal(code,compiled.runtime)
  assert.equal(run({action:'codeHash',code}),b.runtimeHash)
  assert.equal(run({action:'codeHash',code:compiled.creation}),b.creationHash)
  assert.equal(createHash('sha256').update(Buffer.from(account.slice(2),'hex')).digest('hex'),d.functionAccountCodeSha256)
  const expected={send:[1n],proxy:[1n],split:[2n,0n],withdraw:[1n,0n],check:[0n,1n]}[name]
  const reads=receipt.events.filter(e=>e.readLog!=null).map(e=>b.entries[e.entry].steps[0].call.result)
  assert.deepEqual(reads,expected.map(n=>String(n*unit)))
  if(name==='send'||name==='split') assert.equal(delta(browser),unit)
  if(name==='proxy'||name==='split') assert.equal(delta(proxy),unit)
  if(name==='check') assert.equal(b.preRoot,b.settledRoot)
  if(name==='withdraw'){
    const [x,y]=await rpc([balance(d.tokenB,wallet,b.block-1),balance(d.tokenB,wallet,b.block)])
    assert.equal(BigInt(y)-BigInt(x),unit)
    assert(b.supply.every(t=>t.before===t.settled))
  }
  if(process.argv.includes('--sourcify')){
    assert.equal(await verifiedFunction(b,run),compiled.input.stdJsonInput.sources['Function.sol'].content)
    const result=await fetch('https://sourcify.dev/server/v2/contract/10200/'+b.functionAccount,
      {signal:AbortSignal.timeout(20000),redirect:'error'})
    assert.equal(result.status,200)
    const row=await result.json()
    assert.equal(row.address.toLowerCase(),b.functionAccount.toLowerCase())
    assert.equal(Number(row.chainId),10200)
    assert.equal(row.runtimeMatch,'exact_match')
  }
  console.log('PASS ',name,'·',b.entries.length,'calls ·',b.program,'·',id)
}
