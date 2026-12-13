// Compose adapter. This process has no key and no direct Internet route.
import {createServer} from 'node:http'
import deployment from '../dist/deployment.mjs'
import {client,handle} from './chiado.mjs'
import {askSigner} from './socket.mjs'

const origin = new URL(process.env.MINI_PUBLIC_ORIGIN)
const local = ['127.0.0.1','localhost'].includes(origin.hostname)
if (origin.origin!==process.env.MINI_PUBLIC_ORIGIN ||
    !(origin.protocol==='https:' || (local && origin.protocol==='http:')))
  throw new Error('Set MINI_PUBLIC_ORIGIN to a single HTTPS origin or an HTTP loopback origin.')
const sign = process.env.MINI_SIGNING==='1' ? askSigner : null
const rpc = client('http://rpc:8082/')

const server = createServer({headersTimeout:5000,requestTimeout:12000},async(req,res)=>{
  const reject = (status,error) => {
    res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'})
    res.end(JSON.stringify({error}))
  }
  try {
    if (req.url==='/healthz' && req.method==='GET') {
      if (sign) {
        const {address} = await sign({action:'identity'})
        if (address.toLowerCase()!==deployment.proofSigner.toLowerCase())
          return reject(503,'Attester unavailable.')
      }
      res.writeHead(200)
      return res.end('ok\n')
    }
    if (!['GET','POST'].includes(req.method)) return reject(405,'Unsupported method.')
    if (req.headers.host!==origin.host || (req.headers.origin && req.headers.origin!==origin.origin))
      return reject(403,'Unexpected host or origin.')
    const url = new URL(req.url,origin)
    if (url.origin!==origin.origin) return reject(403,'Unexpected destination.')
    const request = new Request(url,{method:req.method,headers:req.headers,
      ...(req.method==='POST' && {body:req,duplex:'half'})})
    const response = await handle(request,deployment,rpc,sign)
    const body = Buffer.from(await response.arrayBuffer())
    res.writeHead(response.status,Object.fromEntries(response.headers))
    res.end(body)
  } catch { reject(503,'Chiado service unavailable.') }
})
server.maxConnections = 48
server.listen(8081,'0.0.0.0')
process.on('SIGTERM',()=>server.close())
