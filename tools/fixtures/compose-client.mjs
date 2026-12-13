// Run over the isolated frontend network, via the same nginx as the browser.
import assert from 'node:assert/strict'
import {request} from 'node:http'
import deployment from './dist/deployment.mjs'

const origin = 'http://127.0.0.1:8080'
const address = '0x'+'21'.repeat(20)
const signed = process.env.MINI_SIGNING==='1'
function send(path,status,body,overrides={}) {
  return new Promise((resolve,reject)=>{
    const req = request('http://web:8080'+path,{method:body?'POST':'GET',
      headers:{Host:new URL(origin).host,Origin:origin,'Content-Type':'application/json',
        'X-EEZ-Mini':'1',...overrides},signal:AbortSignal.timeout(6000)},res=>{
      const chunks = []
      res.on('data',chunk=>chunks.push(chunk))
      res.on('error',reject)
      res.on('end',()=>{
        try {
          assert.equal(res.statusCode,status,path+' status '+res.statusCode)
          assert.equal(res.headers['x-content-type-options'],'nosniff')
          assert.match(res.headers['content-security-policy'],/frame-ancestors 'none'/)
          const bytes = Buffer.concat(chunks)
          resolve(path.endsWith('.wasm') ? bytes : JSON.parse(bytes.toString('utf8')))
        } catch (e) { reject(e) }
      })
    })
    req.on('error',reject)
    req.end(body && JSON.stringify(body))
  })
}

const snapshot = await send('/api/state?wallet='+address,200)
assert.equal(snapshot.readOnly,!signed)
assert.equal(snapshot.root,deployment.initialRoot)
const url = '/api/attest?wallet='+address
const identity = await send('/api/attester',signed?200:503)
await send('/api/state',403,null,{Host:'other.invalid'})
await send(url,403,{},{Origin:'https://other.invalid'})
await send(url,403,{}, {'X-EEZ-Mini':'0'})
if (!signed) {
  await send(url,503,{})
  console.log('PASS  Keyless mode, read-only snapshot, origin and header checks')
} else {
  assert.equal(identity.address.toLowerCase(),deployment.proofSigner.toLowerCase())
  // The runner supplies the public runtime.mjs function on stdin.
  const run = runtime(new WebAssembly.Module(await send('/mini.wasm',200)))
  const state = run({action:'live',deployment,snapshot,seed:'0x'+'13'.repeat(32)})
  const intent = {kind:'deposit',amount:'1000000000000000000',root:state.root,user:state.user.address,quote:'0'}
  const input = {intent,snapshot:{root:state.root,demo:snapshot.demo,quote:'0'}}
  const {witness} = run({action:'build',...input})
  await send(url,409,{witness,intent:{...intent,root:'0x'+'00'.repeat(32)}})
  await send(url,422,{witness,intent:{...intent,amount:'1'}})
  const result = await send(url,200,{intent,witness})
  assert.deepEqual(Object.keys(result).sort(),['digest','proof'])
  const tx = run({action:'finish',...input,witness,...result})
  assert.equal(tx.to.toLowerCase(),deployment.gateway.toLowerCase())
  assert.notEqual(tx.root,state.root)
  console.log('PASS  Stale and mismatched requests rejected, dummy attestation verified by browser WASM')
}
