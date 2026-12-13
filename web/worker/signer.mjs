// No TCP listener and no RPC client. The signing key only enters this process.
import {createServer} from 'node:http'
import {chmodSync,lstatSync,readFileSync,unlinkSync} from 'node:fs'
import deployment from '../dist/deployment.mjs'
import {runtime} from '../dist/runtime.mjs'
import {socketPath} from './socket.mjs'

if (process.getuid()===0) throw new Error('Run the signer as an unprivileged user.')
const keyFile = '/run/secrets/mini_attester'
const keyStat = lstatSync(keyFile)
if (!keyStat.isFile() || keyStat.uid!==process.getuid() ||
    ![0o400,0o600].includes(keyStat.mode & 0o7777) || keyStat.size>128)
  throw new Error('The attester key must belong to the signer UID and have mode 0400 or 0600.')
const secret = readFileSync(keyFile,'utf8').trim()
if (!/^(?:0x)?[0-9a-f]{64}$/i.test(secret)) throw new Error('Invalid attester key format.')
const program = new WebAssembly.Module(readFileSync(new URL('./attester.wasm',import.meta.url)))
const invoke = data => runtime(program)({...data,deployment,secret})
let identity
try {
  const {address} = invoke({action:'identity'})
  if (address.toLowerCase() !== deployment.proofSigner.toLowerCase()) throw new Error()
  identity = {address}
} catch { throw new Error('The key does not match the rollup attester.') }

const server = createServer({requestTimeout:5000,headersTimeout:3000}, async (req,res)=>{
  const finish = (status,result={})=>{
    res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'})
    res.end(JSON.stringify(result))
  }
  if (req.method==='GET' && req.url==='/identity') return finish(200,identity)
  if (req.method!=='POST' || req.url!=='/verify') return finish(404)
  const size = Number(req.headers['content-length'])
  if (!Number.isSafeInteger(size) || size<=0 || size>68*1024 || req.headers['content-type']!=='application/json')
    return finish(400)
  try {
    const chunks=[]
    for await (const chunk of req) chunks.push(chunk)
    const {witness,intent,snapshot} = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    // Rust checks the rollup, root, account authority, operations, quote and witness.
    const {digest,proof} = invoke({witness,intent,snapshot})
    finish(200,{digest,proof})
  } catch { finish(422) }
})
server.maxConnections = 16
process.umask(0o117)
try {
  if (lstatSync(socketPath).isSocket()) unlinkSync(socketPath)
} catch (e) { if (e.code!=='ENOENT') throw e }
server.listen(socketPath,()=>{
  chmodSync(socketPath,0o660)
  console.log('Attester ready for rollup',deployment.rollupId)
})
process.on('SIGTERM',()=>server.close())
