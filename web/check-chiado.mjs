// Read-only Chiado checks. No browser wallet, posting account or transaction sender.
import assert from 'node:assert/strict'
import {readFileSync, lstatSync} from 'node:fs'
import {createHash,randomBytes} from 'node:crypto'
import d from './dist/deployment.mjs'
import {client, snapshot, handle} from './worker/chiado.mjs'
import {runtime} from './dist/runtime.mjs'
import {unit} from './dist/ui.mjs'

const load = name => readFileSync(new URL(name,import.meta.url))
const wasm = file => runtime(new WebAssembly.Module(load(file)))
const transport = client('https://rpc.chiadochain.net')
const rpc = calls => {
  for (const [method] of calls) assert(['eth_chainId','eth_getBlockByNumber','eth_getTransactionReceipt',
    'eth_getCode','eth_call','eth_getLogs'].includes(method))
  return transport(calls)
}
const manifest = JSON.parse(load('../contracts/deployments/chiado.json'))
for (const [k,v] of Object.entries(d)) assert.equal(manifest[k],v,k)
const receipts = JSON.parse(load('../docs/chiado-receipts.json'))
assert.equal(receipts.length,20)
assert.equal(new Set(receipts.map(r=>r.transactionHash)).size,receipts.length)
const [chain,finalized] = await rpc([['eth_chainId',[]],['eth_getBlockByNumber',['finalized',false]]])
assert.equal(Number(chain),10200)
let fees = 0n
for (let i=0; i<receipts.length; i+=4) {
  const expected = receipts.slice(i,i+4)
  const mined = await rpc(expected.map(r=>['eth_getTransactionReceipt',[r.transactionHash]]))
  const headers = await rpc(expected.map(r=>['eth_getBlockByNumber',[r.blockNumber,false]]))
  for (const [j,r] of mined.entries()) {
    for (const [key,value] of Object.entries(expected[j])) assert.equal(r[key],value,key)
    assert.equal(Number(r.status),1)
    assert.equal(r.from.toLowerCase(),manifest.deployer.toLowerCase())
    assert(Number(r.blockNumber)<=Number(finalized.number),'Waiting for Chiado finality')
    assert.equal(r.blockHash,headers[j].hash)
    if (i+j===13) {
      assert.equal(Number(r.blockNumber),d.registrationBlock)
      assert.equal(r.to.toLowerCase(),d.eez.toLowerCase())
    }
    if (i+j===15) assert.equal(r.contractAddress.toLowerCase(),d.gateway.toLowerCase())
    if (i+j===19) assert.equal(Number(r.blockNumber),d.accountsBlock)
    if (i+j>=16) assert.equal(r.to.toLowerCase(),'0x4e59b44847b379578588920ca78fbf26c0b4956c')
    fees += BigInt(r.gasUsed)*BigInt(r.effectiveGasPrice)
  }
}
console.log('PASS ',receipts.length,'receipts finalized at or before block',Number(finalized.number),'·',fees.toString(),'wei in test gas')
for (const addresses of [['eez','rollupManager','proofSystem','vault','amm','gateway','tokenA','tokenB'],
                          ['payments','builder','functions','accounts']]) {
  const codes = await rpc(addresses.map(key=>['eth_getCode',[d[key],finalized.number]]))
  for (const [i,code] of codes.entries()){
    const key=addresses[i]
    assert(code.length>4,key)
    if (d[key+'CodeSha256'])
      assert.equal(createHash('sha256').update(Buffer.from(code.slice(2),'hex')).digest('hex'),d[key+'CodeSha256'])
  }
}
const [accountHash,functionHash,persistentHash] = await rpc([[d.payments,'0x5b3fb82f'],[d.functions,'0xfcd985d7'],[d.accounts,'0x4d0c13c8']]
  .map(([to,data])=>['eth_call',[{to,data},finalized.number]]))
assert.equal(accountHash,d.accountInitCodeHash)
assert.equal(functionHash,d.functionAccountInitCodeHash)
assert.equal(persistentHash,d.persistentAccountInitCodeHash)
const wallet = '0x'+randomBytes(20).toString('hex')
const current = await snapshot(rpc,d,wallet)
const run = wasm('dist/mini.wasm')
const seed = '0x'+randomBytes(32).toString('hex')
const state = run({action:'live',deployment:d,snapshot:current,seed})
assert.equal(state.root,current.root)
assert.equal(state.proxy.address.toLowerCase(),current.proxy.toLowerCase())
assert.equal(state.account.address.toLowerCase(),current.account.toLowerCase())
assert(state.inventory.every(row=>row.covered))
console.log('PASS  Gateway history and vault balances match EEZ rollup',state.rollupId,'at block',state.l1Block,'·',state.batches.length,'batches')

if (process.argv.includes('--simulate')) {
  // The key stays inside this process. Only the final gateway calldata reaches eth_call.
  const key = new URL('../.chiado-attester.key',import.meta.url)
  const stat = lstatSync(key)
  assert(stat.isFile() && !(stat.mode & 0o077),'Protect the local attester key first')
  const sign = wasm('worker/attester.wasm')
  const secret = readFileSync(key,'utf8').trim()
  const intent = {kind:'deposit',amount:unit.toString(),root:state.root,user:state.user.address,quote:'0'}
  const input = {intent,snapshot:{root:state.root,demo:current.demo,quote:'0'}}
  const {witness} = run({action:'build',...input})
  const origin = 'http://127.0.0.1'
  const request = new Request(origin+'/api/attest?wallet='+wallet,{
    method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-EEZ-Mini':'1'},
    body:JSON.stringify({intent,witness})
  })
  const result = await handle(request,d,rpc,data=>sign({...data,secret}))
  assert.equal(result.status,200,'Attester rejected the simulated deposit')
  const {proof,digest} = await result.json()
  const tx = run({action:'finish',...input,witness,proof,digest})
  assert.equal(tx.to.toLowerCase(),d.gateway.toLowerCase())
  assert.notEqual(tx.root,state.root)
  const [out] = await rpc([['eth_call',[{from:wallet,to:tx.to,data:tx.data,value:'0x0'},{blockHash:current.blockHash}]]])
  assert.equal(out,'0x')
  console.log('PASS  Browser builder, local attester and signed 1 A gateway deposit simulated by Chiado eth_call. No broadcast.')
}
