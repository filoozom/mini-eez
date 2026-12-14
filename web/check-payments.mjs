// Re-read the finalized Chiado payment example without a wallet, signing key or writes.
// Run from any directory with Node 22+. MINI_L1_RPC may name another Chiado archive node.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import d from './dist/deployment.mjs'
import {runtime} from './dist/runtime.mjs'
import {client, snapshot} from './worker/chiado.mjs'

const load = name => readFileSync(new URL(name,import.meta.url))
const {accounts,actions} = JSON.parse(load('../docs/chiado-payments.json'))
const manifest = JSON.parse(load('../contracts/deployments/chiado.json'))
const owner = manifest.deployer.toLowerCase()
const [first,second,proxy] = [accounts.first,accounts.second,accounts.proxy].map(a=>a.toLowerCase())
const token = d.tokenA.toLowerCase()
const unit = 10n**18n
const word = n => BigInt(n).toString(16).padStart(64,'0')
const topic = n => '0x'+word(n)
const events = {
  executed:'0xad4275800b3b34f59dea39a4bd58ae171a852e3555a2ed1a6f9bad83eb6fb598',
  consumed:'0xa17dc82da628b280737819918ee433b966773121ff974c081d8cbac4c6199d7d',
  payment:'0x8ed7db30df47fbd87811a5e8a95a94838f0c0241263d9a1865d6a2a3e10516e2',
  topped:'0xf3edc1e93d0c36c5583529beaed1de757c7cc2524014b1b97cdee207395b4eb3',
  created:'0xac631f3001b55ea1509cf3d7e74898f85392a61a76e8149181ae1259622dabc8'
}
const logs = (receipt,address,name) => receipt.logs.filter(l=>
  l.address.toLowerCase()===address.toLowerCase() && l.topics[0]===events[name])
const rpc = client(process.env.MINI_L1_RPC || 'https://rpc.chiado.gnosis.gateway.fm')
const names = ['deposit','transfer','pay','topup']
const expected = names.map(k=>actions[k])
const [finalized,...headers] = await rpc(['finalized',...expected.map(r=>r.blockNumber)]
  .map(tag=>['eth_getBlockByNumber',[tag,false]]))
const receipts = await rpc(expected.map(r=>['eth_getTransactionReceipt',[r.transactionHash]]))
const txs = await rpc(expected.map(r=>['eth_getTransactionByHash',[r.transactionHash]]))
const state = await snapshot(rpc,d,owner,undefined,actions.topup.blockNumber)
const run = runtime(new WebAssembly.Module(load('dist/mini.wasm')))
const history = run({action:'live',deployment:d,snapshot:state})
assert.equal(state.blockHash,headers[3].hash)
assert.equal(history.root,actions.topup.settledRoot)
assert.equal(history.proxy.address.toLowerCase(),proxy)
assert(history.inventory.every(row=>row.covered && row.equal))

// Check the state at each transaction's own canonical block, including before first proxy use.
let reserves, fees = 0n
const batches = []
for (const [i,r] of receipts.entries()) {
  const {settledRoot,...fields} = expected[i]
  for (const [k,v] of Object.entries(fields)) assert.equal(r[k],v,k)
  assert.equal(Number(r.status),1)
  assert(Number(r.blockNumber)<=Number(finalized.number),'Waiting for Chiado finality')
  assert.equal(r.blockHash,headers[i].hash)
  const tx = txs[i]
  assert.equal(tx.hash,r.transactionHash)
  assert.equal(tx.blockHash,r.blockHash)
  assert.equal(tx.from.toLowerCase(),owner)
  assert.equal(tx.to.toLowerCase(),(i<2 ? d.gateway : d.payments).toLowerCase())
  assert.equal(tx.to,r.to)
  assert.equal(BigInt(tx.value),0n)
  assert.equal(tx.input.slice(0,10),['0xf66e9ca3','0x68c2a86f','0xee0e0134','0x3641e660'][i])
  fees += BigInt(r.gasUsed)*BigInt(r.effectiveGasPrice)
  const b = history.batches.find(b=>b.post===r.transactionHash)
  assert.equal(b.blockHash,r.blockHash)
  assert.equal(b.attester,d.proofSigner.toLowerCase())
  assert.equal(b.wallet,owner)
  assert.equal(b.poster,tx.to.toLowerCase())
  assert.equal(b.settledRoot,settledRoot)
  assert.equal(b.entries.length,i===3 ? 8 : 1)
  assert(b.entries.every(e=>e.effective && e.success))
  if (i) {
    assert.equal(b.preRoot,batches.at(-1).settledRoot)
    assert(b.supply.every(row=>row.before===row.settled))
    assert(!r.logs.some(l=>[d.tokenA,d.tokenB,d.vault,d.amm].some(a=>l.address.toLowerCase()===a.toLowerCase())))
  }
  batches.push(b)
  const block = {blockHash:r.blockHash}
  const view = (to,data)=>['eth_call',[{to,data},block]]
  const [row,a,balanceB,r0,r1,code] = await rpc([
    view(d.eez,'0xef678d27'+word(d.rollupId)),
    view(d.tokenA,'0x70a08231'+word(d.vault)),view(d.tokenB,'0x70a08231'+word(d.vault)),
    view(d.amm,'0x443cb4bc'),view(d.amm,'0x5a76f25e'),['eth_getCode',[proxy,block]]
  ])
  assert.equal('0x'+row.slice(66,130),settledRoot)
  assert.equal(code==='0x',i<2)
  assert.deepEqual([BigInt(a),BigInt(balanceB)],[101n*unit,0n])
  assert.deepEqual(b.supply.map(x=>BigInt(x.settled)),[BigInt(a),BigInt(balanceB)])
  reserves ??= [r0,r1]
  assert.deepEqual([r0,r1],reserves)
  console.log('PASS ',names[i],Number(r.blockNumber),r.transactionHash)
}
const [router] = await rpc([['eth_getCode',[d.payments,{blockHash:state.blockHash}]]])
assert.equal(createHash('sha256').update(Buffer.from(router.slice(2),'hex')).digest('hex'),d.paymentsCodeSha256)
const mint = batches[0].entries[0].steps[0].call
assert.equal(mint.method,'mint(address,address,uint256)')
assert.equal(mint.source,d.vault.toLowerCase())
assert.deepEqual(mint.args,[token,first,String(unit)])
const transfer = batches[1].entries[0]
assert.equal(transfer.sender,first)
assert.equal(transfer.kind,'immediate')
assert.deepEqual(transfer.steps,[{op:'Transfer',to:proxy,token,amount:String(unit*8n/10n)}])
assert.deepEqual(logs(receipts[2],d.payments,'created').map(l=>l.topics),
  [[events.created,topic(owner),topic(proxy)]])

// Check both the EEZ proxy's ABI bytes and queue positions against the replayed entries.
function ledger(i,expectedCalls) {
  const receipt = receipts[i]
  const executed = logs(receipt,d.eez,'executed')
  const consumed = logs(receipt,d.eez,'consumed')
  const payments = logs(receipt,proxy,'payment')
  assert.equal(executed.length,expectedCalls.length)
  assert.equal(consumed.length,expectedCalls.length)
  for (const [j,[address,value,send]] of expectedCalls.entries()) {
    const entry = batches[i].entries[j]
    const call = entry.steps[0].call
    assert.equal(entry.consumer,receipt.transactionHash)
    assert.equal(entry.consumptionLog,Number(consumed[j].logIndex))
    assert.equal(entry.queueIndex,j)
    assert.equal(call.source,proxy)
    assert.equal(call.target,manifest.ledgerModule.toLowerCase())
    assert.equal(call.method,send ? 'transfer(address,address,uint256)' : 'balanceOf(address,address)')
    assert.deepEqual(call.args,[token,address,...(send ? [String(value)] : [])])
    assert.equal(call.returnData,topic(send ? 1 : value))
    assert.deepEqual(consumed[j].topics,[events.consumed,entry.proxyEntryHash,topic(d.rollupId),topic(j)])
    assert.deepEqual(executed[j].topics,[events.executed,entry.proxyEntryHash,topic(d.ledgerProxy)])
    const data = call.data.slice(2)
    assert.equal(executed[j].data,topic(proxy)+word(96)+word(0)+word(data.length/2)+data.padEnd(Math.ceil(data.length/64)*64,'0'))
    assert(Number(executed[j].logIndex)<entry.consumptionLog)
    if (send) {
      const payment = payments.shift()
      assert.deepEqual(payment.topics,[events.payment,topic(token),topic(address)])
      assert.equal(payment.data,topic(value))
      assert.notEqual(entry.before,entry.after)
    } else assert.equal(entry.before,entry.after)
  }
  assert.equal(payments.length,0)
}
const quarter = unit/4n, half = unit/2n, spend = quarter+half
ledger(2,[[first,unit/20n,true]])
ledger(3,[
  [proxy,spend],[first,quarter],[second,0n],
  [first,quarter,true],[second,half,true],
  [first,half],[second,half],[proxy,0n]
])
// The signed L1 parameters set the target and a hard limit on the combined debit.
assert.equal(txs[3].input.slice(10,10+6*64),[192,token,first,second,half,spend].map(word).join(''))
const topped = logs(receipts[3],proxy,'topped')
assert.equal(topped.length,1)
assert.deepEqual(topped[0].topics,[events.topped,topic(token)])
assert.equal(topped[0].data,topic(spend)+word(0)+word(half))
console.log('PASS  Eight calls consumed. Proxy 0.75 → 0 A. Recipients 0.25 → 0.5 A and 0 → 0.5 A.')
console.log('PASS  Vault, L2 supply and pool reserves unchanged across payments. Test gas (wei)',String(fees))
console.log('PASS  Finalized rollup',d.rollupId,'root at multicall',history.root)
