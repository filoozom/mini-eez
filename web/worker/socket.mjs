import {request} from 'node:http'

// Only the signer and the API share the socket directory. Neither the browser
// nor nginx can select its path, route, deployment or any RPC endpoint.
export const socketPath = '/run/mini/attest.sock'

export function askSigner({action,witness,intent,snapshot}) {
  const identity = action === 'identity'
  const body = identity ? '' : JSON.stringify({intent,witness,
    snapshot:{root:snapshot.root,quote:snapshot.quote,demo:snapshot.demo,wallet:snapshot.wallet}})
  return new Promise((resolve,reject) => {
    const req = request({
      socketPath, path:identity ? '/identity' : '/verify', method:identity ? 'GET' : 'POST',
      agent:false,signal:AbortSignal.timeout(6000),
      headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}
    },res=>{
      let raw = ''
      res.setEncoding('utf8')
      res.on('data',chunk=>{
        raw += chunk
        if (raw.length>1024) res.destroy(new Error('Invalid signer reply'))
      })
      res.on('error',reject)
      res.on('end',()=>{
        if (res.statusCode!==200) return reject(new Error('Attestation rejected'))
        try { resolve(JSON.parse(raw)) }
        catch { reject(new Error('Invalid signer reply')) }
      })
    })
    req.on('error',reject)
    req.end(body)
  })
}
