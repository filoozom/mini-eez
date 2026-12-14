// Read-only Chiado preview. Only --anvil enables a signer, against the local test chain.
import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {runtime} from './dist/runtime.mjs'
import {client,handle} from './worker/chiado.mjs'
import chiado from './dist/deployment.mjs'
import {compiler} from './solc.mjs'

const test = process.argv.includes('--anvil')
const deployment = test ? JSON.parse(readFileSync(new URL('../contracts/deployments/web.json',import.meta.url))) : chiado
const address = '127.0.0.1'
const port = test ? 4189 : 4188
const origin = 'http://' + address + ':' + port
const rpc = client(test ? 'http://127.0.0.1:18845' : 'https://rpc.chiadochain.net')
const module = test && new WebAssembly.Module(readFileSync(new URL('worker/attester.wasm',import.meta.url)))
const types = {html:'text/html',css:'text/css',js:'text/javascript',mjs:'text/javascript',json:'application/json',svg:'image/svg+xml',
  txt:'text/plain',woff2:'font/woff2',wasm:'application/wasm'}
const server = createServer(async (req,res) => {
  const close = status => { res.writeHead(status); res.end() }
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self' https://sourcify.dev; script-src 'self' 'wasm-unsafe-eval'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
  if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) return close(403)
  try {
    const url = new URL(req.url,origin)
    if (url.origin !== origin) return close(403)
    if (url.pathname.startsWith('/api/')) {
      const request = new Request(url, {method:req.method,headers:req.headers,
        ...(req.method === 'POST' && {body:req,duplex:'half'})})
      const sign = data => runtime(module)({...data,secret:process.env.MINI_WEB_TEST_KEY})
      const reply = await handle(request,deployment,rpc,test ? sign : null)
      res.writeHead(reply.status,Object.fromEntries(reply.headers))
      return res.end(Buffer.from(await reply.arrayBuffer()))
    }
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
    if (file==='solc-0.8.34.js' && req.method==='GET') {
      const source=await compiler()
      res.writeHead(200,{'Content-Type':'text/javascript'})
      return res.end(source)
    }
    const type = types[file.split('.').at(-1)]
    if (req.method !== 'GET' || !/^[a-z0-9-]+\.[a-z0-9]+$/i.test(file) || !type) return close(404)
    let data
    if (test && file === 'deployment.mjs') data = 'export default ' + JSON.stringify({...deployment,localTest:true})
    else data = readFileSync(new URL('dist/'+file,import.meta.url))
    res.writeHead(200,{'Content-Type':type})
    res.end(data)
  } catch { close(404) }
})
server.listen(port,address,() => console.log('MinEEZ · ' + (test ? 'local Anvil' : 'Chiado read-only') + ' · ' + origin))
