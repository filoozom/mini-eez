// Only this service needs Internet access. Never forward a URL, authentication
// header or arbitrary RPC method supplied by a caller.
import {createServer} from 'node:http'

const methods = new Set(['eth_chainId','eth_blockNumber','eth_getBlockByNumber','eth_getLogs',
  'eth_getTransactionByHash','eth_getTransactionReceipt','eth_getCode','eth_call'])
const valid = row => row?.jsonrpc==='2.0' && Number.isSafeInteger(row.id) &&
  methods.has(row.method) && Array.isArray(row.params)

async function bounded(stream,limit) {
  const chunks = []
  for await (const chunk of stream) {
    limit -= chunk.length
    if (limit<0) throw new Error('RPC message too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

const server = createServer({headersTimeout:5000,requestTimeout:12000},async(req,res)=>{
  const finish = (code,body) => {
    res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'})
    res.end(body)
  }
  if (req.url==='/healthz' && req.method==='GET') return finish(200,'{}')
  if (req.method!=='POST' || req.url!=='/') return finish(404)
  try {
    const input = JSON.parse((await bounded(req,128*1024)).toString('utf8'))
    const rows = Array.isArray(input) ? input : [input]
    if (!rows.length || rows.length>100 || !rows.every(valid)) return finish(400)
    const clean = rows.map(({id,method,params})=>({jsonrpc:'2.0',id,method,params}))
    const reply = await fetch('https://rpc.chiadochain.net/',{
      method:'POST',headers:{'Content-Type':'application/json'},redirect:'error',
      body:JSON.stringify(Array.isArray(input)?clean:clean[0]),signal:AbortSignal.timeout(16000)
    })
    if (!reply.ok) {
      await reply.body?.cancel()
      // Preserve the cooldown for both the browser API and the optional follower.
      // Never forward the provider's error body or arbitrary headers.
      if (reply.status===429) {
        const after = reply.headers.get('retry-after')
        if (after) {
          const seconds = /^\d+$/.test(after) ? Number(after) : Math.ceil((Date.parse(after)-Date.now())/1000)
          if (Number.isSafeInteger(seconds)) res.setHeader('Retry-After',String(Math.max(1,seconds)))
        }
        return finish(429,'{}')
      }
      return finish(502)
    }
    finish(200,await bounded(reply.body,4*1024*1024))
  } catch { finish(502) }
})
server.maxConnections = 16
server.listen(8082,'0.0.0.0')
process.on('SIGTERM',()=>server.close())
