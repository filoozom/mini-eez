// Read-only acceptance check for the current Builder. No wallet or local
// key is needed. The batch replay verifies the signatures and L2 outcomes.
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {client,handle,snapshot} from './worker/chiado.mjs'
import {runtime} from './dist/runtime.mjs'
import {unit,format} from './dist/ui.mjs'
import {examples} from './dist/solidity.mjs'
import {demos} from './dist/guides.mjs'
import {verifiedReceipt} from './dist/receipt.mjs'
import {verifiedFunction} from './dist/verification.mjs'
import {compile} from './test-compiler.mjs'
import d from './dist/deployment.mjs'

const read=file=>readFileSync(new URL(file,import.meta.url))
const {runs,wallet,browser,account,legacyProxy}=JSON.parse(read('../docs/chiado-accounts.json'))
const raw=client(process.env.MINI_L1_RPC || 'https://rpc.chiadochain.net')
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const rpc=async calls=>{
  for(let n=0;;n++){
    try {return await raw(calls)}
    catch(e){
      if(n>=2 || !e.message.includes('rate limiting')) throw e
      console.warn('Cooling down after an RPC rate limit. Only reads will be retried.')
      await wait(60000)
    }
  }
}
const run=runtime(new WebAssembly.Module(read('dist/mini.wasm')))
const block=n=>'0x'+n.toString(16)
const word=n=>BigInt(n).toString(16).padStart(64,'0')
const call=(to,data,n)=>['eth_call',[{to,data},block(n)]]
const balance=(token,who,n)=>call(token,'0x70a08231'+word(who),n)
const root=n=>call(d.eez,'0xef678d27'+word(d.rollupId),n)
const address=word=>'0x'+word.slice(-40)
const sha=code=>createHash('sha256').update(Buffer.from(code.slice(2),'hex')).digest('hex')
const [final]=await rpc([['eth_getBlockByNumber',['finalized',false]]])
assert.ok(Number(final.number)>=runs.transfer.block,'The last demo must be finalized on Chiado first.')
// Pin the complete replay to this series. Later transfers may change the
// user's balance and must have no effect on a historical verification.
const replay=async n=>run({action:'live',deployment:d,snapshot:await snapshot(rpc,d,wallet,null,block(n))})
const before=await replay(runs.send.block-1)
const state=await replay(runs.transfer.block)
assert.equal(before.root,runs.send.preRoot)
assert.equal(state.root,runs.transfer.settledRoot)
assert.deepEqual(before.proxy,state.proxy)
assert.equal(state.proxy.address,legacyProxy)
assert.equal(state.account.address,account)
assert.equal(before.account.a,'0')
assert.equal(state.account.a,String(3n*unit))
assert.equal(state.account.b,'0')
assert.ok(state.inventory.every(t=>t.equal))
assert.equal(new Set([account,browser,wallet,legacyProxy].map(a=>a.toLowerCase())).size,4)
const [owner,factory,original,actual,onChain,accountCode,oldCode,derived]=await rpc([
  call(account,'0x521eb273',state.l1Block),call(account,'0xc45a0155',state.l1Block),
  call(d.payments,'0x7ce38c39'+word(wallet),state.l1Block),call(d.accounts,'0x7ce38c39'+word(wallet),state.l1Block),
  ['eth_getCode',[d.accounts,block(state.l1Block)]],['eth_getCode',[account,block(state.l1Block)]],
  ['eth_getCode',[account,block(before.l1Block)]],call(d.eez,'0xeb20c0aa'+word(browser)+word(d.rollupId),state.l1Block)
])
assert.equal(address(owner),wallet)
assert.equal(address(factory),d.accounts.toLowerCase())
assert.equal(address(actual),account.toLowerCase())
assert.equal(address(original),legacyProxy.toLowerCase())
assert.equal(sha(onChain),d.accountsCodeSha256)
assert.equal(sha(accountCode),d.persistentAccountCodeSha256)
assert.equal(oldCode,'0x')
const custody=address(derived)
const sources=process.argv.includes('--sourcify')
if(sources) for(const contract of [account,d.accounts]){
  const response=await fetch('https://sourcify.dev/server/v2/contract/10200/'+contract,
    {signal:AbortSignal.timeout(20000),redirect:'error'})
  assert.equal(response.status,200)
  const row=await response.json()
  assert.equal(row.address.toLowerCase(),contract.toLowerCase())
  assert.equal(Number(row.chainId),10200)
  assert.equal(row.runtimeMatch,'exact_match')
}
console.log('PASS  Wallet owns the reusable account. The older proxy balance stayed unchanged.')

// The signing account starts empty. All 12 transactions spend only the
// tokens minted during this demonstration. Changes below are in base units.
const q=unit/4n
const actions={
  // Ordered helper calls, balanceOf results, change for each holder.
  send:     ['20123', [0n,unit], 0n,unit],
  check:    ['22', [0n,unit], 0n,0n],
  proxy:    ['2012', [0n,unit], unit,0n],
  spend:    ['23', [unit], -2n*q,2n*q],
  redeem:   ['24', [2n*q], -2n*q,0n],
  split:    ['201232', [0n,2n*unit,unit], unit,unit],
  withdraw: ['201242', [0n,unit,0n], 0n,0n]
}
const native={
  release:  ['releaseToProxy'],
  return:   ['approve','pull'],
  swap:     ['releaseToProxy','approve','swapExactIn','approve','pull'],
  direct:   ['release'],
  transfer: []
}
const names=[...Object.keys(actions),...Object.keys(native)]
assert.deepEqual(Object.keys(runs),names)
assert.deepEqual(Object.keys(demos).sort(),[...names].sort())
const batches=state.batches.slice(before.batches.length)
assert.deepEqual(batches.map(b=>b.post),names.map(name=>runs[name].post))
const programs=new Set()
let nonce=0,fee=0n,output=0n,logs=0
for(const [i,name] of names.entries()){
  const b=batches[i], recorded=runs[name]
  const id=demos[name]
  assert.equal(id,b.post)
  for(const key of ['block','blockHash','preRoot','settledRoot','program','runtimeHash','creationHash'])
    assert.equal(b[key],recorded[key],name+' '+key)
  assert.equal(b.wallet,wallet)
  assert.equal(b.builderAccount,account.toLowerCase())
  assert.equal(b.walletProxy,legacyProxy.toLowerCase())
  const response=await handle(new Request('https://localhost/api/receipt?tx='+id),d,rpc,null)
  assert.equal(response.status,200)
  const receipt=await verifiedReceipt(await response.json(),b,state.inventory,run)
  assert.equal(receipt.from,wallet)
  assert.equal(receipt.value,'0')
  assert.equal(Number(receipt.gasUsed),recorded.gasUsed)
  assert.equal(receipt.gasPrice,recorded.price)
  assert.equal(BigInt(receipt.gasUsed)*BigInt(receipt.gasPrice),BigInt(recorded.fee))
  logs+=receipt.logs.length
  fee+=BigInt(recorded.fee)
  assert.ok(b.entries.every(e=>e.effective && e.success))
  const change=row=>BigInt(row.settled)-BigInt(row.before)
  const delta=(who,token=d.tokenA)=>{
    const row=b.balances.find(t=>t.token===token.toLowerCase() && t.address===who.toLowerCase())
    return row?change(row):0n
  }
  let held=0n,local=0n,localB=0n
  if(actions[name]){
    const [shape,answers,accountA,browserA]=actions[name]
    held=accountA
    local=browserA
    assert.ok(b.persistent && !programs.has(b.program))
    programs.add(b.program)
    assert.equal(b.functionAccount,account)
    assert.equal(receipt.to,d.accounts.toLowerCase())
    assert.equal(receipt.method,'0xec2c0c4e')
    assert.equal(b.plan.map(s=>s.op).join(''),shape)
    assert.equal(b.entries.length,shape.replaceAll('0','').length)
    assert.ok(b.entries.every(e=>e.kind==='deferred' && e.consumer===id))
    const reads=receipt.events.filter(e=>e.readLog!=null).map(e=>b.entries[e.entry].steps[0].call.result)
    assert.deepEqual(reads,answers.map(String))
    if(name==='check') assert.equal(b.preRoot,b.settledRoot)
    const [tx,code,executed]=await rpc([['eth_getTransactionByHash',[id]],
      ['eth_getCode',[b.program,block(b.block)]],call(b.program,'0x31a38c89',b.block)])
    assert.equal(BigInt(executed),1n)
    const compiled=compile(examples[name],d,{user:{address:browser},account:{address:account}})
    const offset=10+Number('0x'+tx.input.slice(138,202))*2
    const size=Number('0x'+tx.input.slice(offset,offset+64))*2
    assert.equal('0x'+tx.input.slice(offset+64,offset+64+size),compiled.creation)
    assert.equal(code,compiled.runtime)
    assert.equal(run({action:'codeHash',code}),b.runtimeHash)
    assert.equal(run({action:'codeHash',code:compiled.creation}),b.creationHash)
    if(sources) assert.equal(await verifiedFunction(b,run),compiled.input.stdJsonInput.sources['Function.sol'].content)
  }else{
    assert.equal(receipt.to,d.gateway.toLowerCase())
    assert.equal(receipt.method,'0x68c2a86f')
    assert.equal(b.entries.length,1)
    const [e]=b.entries, steps=e.steps
    assert.equal(e.kind,'immediate')
    assert.equal(e.sender,browser.toLowerCase())
    assert.equal(e.nonce,nonce++)
    assert.equal(e.tx,recorded.entry)
    assert.equal(e.signingDigest,recorded.digest)
    assert.deepEqual(steps.flatMap(s=>s.call?[s.call.method.split('(')[0]]:[]),native[name])
    if(name==='release' || name==='return'){
      local=name==='release'?-q:q
      const [x,y]=await rpc([balance(d.tokenA,custody,b.block-1),balance(d.tokenA,custody,b.block)])
      assert.equal(BigInt(y)-BigInt(x),-local)
      assert.equal(BigInt(y),name==='release'?q:0n)
    }else if(name==='swap'){
      assert.deepEqual(steps.map(s=>s.op),['BridgeOut','L1Call','L1Call','L1Call','BridgeIn'])
      assert.equal(steps[0].to,'OwnProxy')
      assert.equal(steps[2].target,d.amm.toLowerCase())
      assert.equal(steps[4].amount,'op 2 result word 0')
      output=BigInt(steps[2].call.result)
      assert.ok(output>0n)
      assert.equal(BigInt(steps[4].call.args[2]),output)
      local=-2n*q
      localB=output
    }else if(name==='direct'){
      assert.equal(steps[0].to.toLowerCase(),wallet)
      assert.equal(steps[0].token,d.tokenB.toLowerCase())
      localB=-output
    }else{
      assert.equal(steps[0].op,'Transfer')
      assert.equal(steps[0].to,account.toLowerCase())
      local=-2n*unit
      held=-local
    }
  }
  assert.equal(delta(legacyProxy),0n)
  assert.equal(delta(account),held)
  assert.equal(delta(browser),local)
  assert.equal(delta(browser,d.tokenB),localB)
  assert.equal(delta(account,d.tokenB),0n)
  // These examples are isolated in their respective blocks. Compare the
  // ledger with the historical registry and ERC-20 balances independently.
  const [pre,post,...balances]=await rpc([root(b.block-1),root(b.block),
    ...[d.tokenA,d.tokenB].flatMap(t=>[d.vault,wallet].flatMap(w=>[balance(t,w,b.block-1),balance(t,w,b.block)]))])
  assert.equal('0x'+pre.slice(66,130),b.preRoot)
  assert.equal('0x'+post.slice(66,130),b.settledRoot)
  const diff=i=>BigInt(balances[i+1])-BigInt(balances[i])
  for(const [t,index,n] of [[d.tokenA,0,held+local],[d.tokenB,4,localB]]){
    const row=b.supply.find(r=>r.token===t.toLowerCase())
    assert.equal(change(row),n)
    assert.equal(diff(index),n)
    assert.equal(BigInt(balances[index+1]),BigInt(row.settled))
  }
  assert.equal(diff(2),name==='redeem'?2n*q:0n)
  assert.equal(diff(6),name==='withdraw'?unit:name==='direct'?output:0n)
  console.log('PASS ',name,'·',b.block,'·',b.entries.length,b.entries.length===1?'L2 entry ·':'L2 entries ·',id)
}
console.log('Verified',programs.size,'functions,',nonce,'signed L2 transactions and',logs,'logs.')
console.log('Exchange received',format(output,18),'B · total fees',format(fee,18),'test xDAI.')
