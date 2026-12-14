// Run over the isolated frontend network, via the same nginx as the browser.
import assert from 'node:assert/strict'
import {request} from 'node:http'
import {createHash} from 'node:crypto'
import deployment from './dist/deployment.mjs'

const address = deployment.payments ? '0x15d34aaf54267db7d7c367839aaf71a00a2c6a65' : '0x'+'21'.repeat(20)
const signed = process.env.MINI_SIGNING==='1'
const origin = signed ? 'https://mineez.gcd.ovh' : 'http://127.0.0.1:8080'
assert.equal(process.env.MINI_PUBLIC_ORIGIN,origin)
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
          if (path.endsWith('.wasm')) return resolve(bytes)
          const text = bytes.toString('utf8')
          resolve(path.startsWith('/api/') ? JSON.parse(text) : text)
        } catch (e) { reject(e) }
      })
    })
    req.on('error',reject)
    req.end(body && JSON.stringify(body))
  })
}

const home = await send('/',200)
assert.match(home,/<title>MinEEZ/)
assert.ok(home.includes('https://github.com/filoozom/mini-eez'))
assert.doesNotMatch(home,/Browser sandbox/)
assert.match(await send('/app.mjs',200),/networkSession/)
assert.match(await send('/transfer.mjs',200),/transferOf/)
assert.doesNotMatch(home,/href="#(?:swap|transfer|multicall)"/)
assert.match(home,/id="function-signature"/)
assert.match(home,/id="function-end"/)
assert.match(await send('/guides.mjs',200),/Spend existing A/)
assert.match(await send('/receipt.mjs',200),/verifiedReceipt/)
assert.match(await send('/explorer.mjs',200),/Execution order/)
assert.match(await send('/stf.mjs',200),/renderSTF/)
assert.match(await send('/native.mjs',200),/reviewNative/)
assert.match(await send('/builder.mjs',200),/setupBuilder/)
assert.match(await send('/editor.mjs',200),/createBodyEditor/)
assert.match(await send('/prism-editor.mjs',200),/createEditor/)
assert.match(await send('/prism-editor.css',200),/\.pce-textarea/)
assert.match(await send('/solidity.mjs',200),/interface IMiniLedger/)
assert.match(await send('/compiler.js',200),/solidity_compile/)
assert.equal(createHash('sha256').update(await send('/solc-0.8.34.js',200)).digest('hex'),
  'c8649f8d57f81b3244c7d2dd662efc0620d1ae296f623b347a2c616a6cfd11d8')
assert.equal(JSON.parse(await send('/function-account.json',200)).contractIdentifier,'src/MiniFunctionAccount.sol:MiniFunctionAccount')
assert.equal(JSON.parse(await send('/persistent-account.json',200)).contractIdentifier,'src/MiniAccount.sol:MiniAccount')
await send('/example.json',404)
const snapshot = await send('/api/state?wallet='+address,200)
assert.equal(snapshot.readOnly,!signed)
await send('/api/receipt?tx=bad',400)
if(deployment.payments){
  const post=snapshot.logs.find(l=>l.program)
  const receipt=await send('/api/receipt?tx='+post.transactionHash,200)
  assert.equal(receipt.hash,post.transactionHash)
  assert.equal(receipt.blockHash,post.blockHash)
  assert.equal(receipt.logs.at(-1).data,post.data)
  console.log('PASS  Nginx serves the matching Anvil transaction and L1 receipt')
}
if (!deployment.payments) assert.equal(snapshot.root,deployment.initialRoot)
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
  if (deployment.payments) {
    // Let one write slot refill under the unchanged nginx limit of 12 per minute.
    await new Promise(resolve=>setTimeout(resolve,5200))
    assert.ok(BigInt(state.proxy.a)>=2n)
    const request = {intent:{kind:'topup',user:state.proxy.address,root:state.root,
      to:'0x'+'24'.repeat(20),second:'0x'+'25'.repeat(20),token:'A',amount:'1'},
      snapshot:{root:state.root,wallet:address,demo:snapshot.demo}}
    const preview = run({action:'reviewTransfer',...request})
    assert.equal(preview.maxSpend,'2')
    const {witness} = run({action:'build',...request})
    await send(url,422,{witness,intent:{...request.intent,second:request.intent.to}})
    const attestation = await send(url,200,{intent:request.intent,witness})
    const tx = run({action:'finish',...request,witness,...attestation})
    assert.equal(tx.to.toLowerCase(),deployment.payments.toLowerCase())
    assert.notEqual(tx.root,state.root)
    console.log('PASS  Eight-call witness signed through the isolated socket, changed recipient rejected')
    await new Promise(resolve=>setTimeout(resolve,5200))
    const example=state.batches.find(b=>b.functionAccount)
    assert.ok(example && example.entries.every(e=>e.effective && e.consumptionLog!=null))
    const call={kind:'solidity',root:state.root,user:address,nonce:'0x'+'61'.repeat(32),
      creationHash:example.creationHash,steps:[{op:2,token:'B',amount:'0',to:state.user.address}]}
    const review={intent:call,snapshot:{wallet:address,root:state.root}}
    const proof=await send(url,200,{intent:call,...run({action:'build',...review})})
    assert.deepEqual(Object.keys(proof).sort(),['digest','proof'])
    console.log('PASS  Compiled function history replayed and a Solidity balance read attested via the socket')
    if (deployment.accounts) {
      await new Promise(resolve=>setTimeout(resolve,5200))
      const previous=state.batches.find(b=>b.persistent && b.functionAccount===state.account.address &&
        b.entries.length===2 && b.entries[1].steps[0].call.method.startsWith('transfer('))
      assert.ok(previous && BigInt(state.account.a)>=500000000000000000n)
      const spend={...call,kind:'persistent',creationHash:previous.creationHash,
        steps:[{op:2,token:'A',amount:'0'},{op:3,token:'A',to:state.user.address,amount:'500000000000000000'}]}
      const prepared={...review,intent:spend}
      const {witness}=run({action:'build',...prepared})
      const result=await send(url,200,{intent:spend,witness})
      assert.deepEqual(Object.keys(result).sort(),['digest','proof'])
      console.log('PASS  Isolated signer approved a spend from the wallet’s existing L2 balance')
    }
  }
}
