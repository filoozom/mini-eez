// Static genesis snapshot for the isolated Docker smoke test. No upstream or write methods.
import {createServer} from 'node:http'
import d from '../dist/deployment.mjs'

const word = n => BigInt(n).toString(16).padStart(64,'0')
const block = {number:'0x'+(capture?.l1Block || d.registrationBlock).toString(16),hash:capture?.blockHash || '0x'+word(321)}
const calls = {
  '0xef678d27':word(d.rollupManager)+(capture?.root || d.initialRoot).slice(2)+word(0),
  '0x238ac933':word(d.proofSigner),
  '0x443cb4bc':word(10n**23n),'0x5a76f25e':word(10n**23n),
  '0x70a08231':word(0),'0xc995055d':word(capture?.demo || 42),'0x7ce38c39':word(capture?.proxy || 0)
}
if (capture) {
  const {a,b} = capture.pool
  const [x,y] = BigInt(d.tokenA)<BigInt(d.tokenB) ? [a,b] : [b,a]
  calls['0x443cb4bc'] = word(x)
  calls['0x5a76f25e'] = word(y)
}
function result({method,params}) {
  if (method==='eth_chainId') return '0x27d8'
  if (capture && method==='eth_getTransactionReceipt' && params[0]===capture.transaction.hash) return capture.receipt
  if (capture && method==='eth_getTransactionByHash' && params[0]===capture.transaction.hash) return capture.transaction
  if (capture && method==='eth_getBlockByNumber' && params[0]===capture.header.number) return capture.header
  if (method==='eth_getBlockByNumber') return block
  if (method==='eth_getLogs') return !capture ? [] : params[0].address===d.eez ?
    capture.logs.flatMap(l=>l.consumed) : capture.logs.flatMap(({consumed,program,...l})=>program?[program,l]:[l])
  if (capture && method==='eth_call' && params[0].data.startsWith('0x70a08231'))
    return '0x'+word(params[0].to===d.tokenA ? capture.held.A : capture.held.B)
  if (capture && method==='eth_call' && params[0].to===d.accounts && params[0].data.startsWith('0x7ce38c39'))
    return '0x'+word(capture.account)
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
