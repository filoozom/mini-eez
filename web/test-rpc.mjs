// Test public RPC cooldown handling offline. No transaction or timer leaves this process.
import {mock} from 'node:test'
import assert from 'node:assert/strict'
import {client,handle} from './worker/chiado.mjs'
import deployment from './dist/deployment.mjs'

const rpc = client('https://unused.invalid')
const query = [['eth_chainId',[]]]
const responses = [], waits = []
const limited = seconds=>new Response(null,{status:429,headers:seconds ? {'Retry-After':seconds} : {}})
mock.method(globalThis,'fetch',async () => {
  assert(responses.length,'unexpected RPC request')
  return responses.shift()
})
mock.method(globalThis,'setTimeout',(resolve,ms)=>{ waits.push(ms); resolve() })
try {
  responses.push(limited('3'),Response.json([{id:0,result:'0x27d8'}]))
  assert.deepEqual(await rpc(query),['0x27d8'])
  assert.deepEqual(waits.splice(0),[3000])
  responses.push(limited(),limited(),limited())
  await assert.rejects(rpc(query),/rate limiting/)
  assert.deepEqual(waits.splice(0),[2000,4000])
  responses.push(limited(),limited('120'))
  await assert.rejects(rpc([...query,['eth_sendTransaction',[]]]),/rate limiting/)
  const outcome = await handle(new Request('https://unused.invalid/api/state'),deployment,rpc,null)
  assert.equal(outcome.status,503)
  const cooldown=await outcome.json()
  assert.match(cooldown.error,/rate limiting/)
  assert.equal(cooldown.retryAfter,120)
  assert.deepEqual(waits,[])
  assert.equal(responses.length,0)
  const hash='0x'+'01'.repeat(32)
  const receipt=(query,rpc)=>handle(new Request('https://unused.invalid/api/receipt?'+query),deployment,rpc,null)
  let queries=0
  const other=async calls=>{
    ++queries
    assert.deepEqual(calls,[['eth_chainId',[]],['eth_getTransactionReceipt',[hash]]])
    return ['0x27d8',{transactionHash:hash,status:'0x1',logs:[]}]
  }
  for(const q of ['', 'tx=0x1234','tx='+hash+'&tx='+hash,'tx='+hash+'&url=bad'])
    assert.equal((await receipt(q,other)).status,400)
  assert.equal(queries,0)
  assert.equal((await receipt('tx='+hash,other)).status,404)
  assert.equal(queries,1)
} finally {
  mock.restoreAll()
}
console.log('PASS  Bounded RPC retries for reads, no write retry, long cooldown reported to visitors')
