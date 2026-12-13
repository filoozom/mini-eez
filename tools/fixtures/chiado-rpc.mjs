// Static genesis snapshot for the isolated Docker smoke test. No upstream or write methods.
import {createServer} from 'node:http'
import d from '../dist/deployment.mjs'

const word = n => BigInt(n).toString(16).padStart(64,'0')
const block = {number:'0x'+d.registrationBlock.toString(16),hash:'0x'+word(321)}
const calls = {
  '0xef678d27':word(d.rollupManager)+d.initialRoot.slice(2)+word(0),
  '0x238ac933':word(d.proofSigner),
  '0x443cb4bc':word(10n**23n),'0x5a76f25e':word(10n**23n),
  '0x70a08231':word(0),'0xc995055d':word(42)
}
function result({method,params}) {
  if (method==='eth_chainId') return '0x27d8'
  if (method==='eth_getBlockByNumber') return block
  if (method==='eth_getLogs') return []
  if (method==='eth_call') return '0x'+calls[params[0].data.slice(0,10)]
  throw new Error('Unexpected request')
}
createServer(async(req,res)=>{
  if (req.url==='/healthz') return res.end('ok')
  let raw=''
  for await (const chunk of req) raw+=chunk
  res.setHeader('Content-Type','application/json')
  res.end(JSON.stringify(JSON.parse(raw).map(row=>({id:row.id,jsonrpc:'2.0',result:result(row)}))))
}).listen(8082,'0.0.0.0')
