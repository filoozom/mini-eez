// One fixed registry and allowlisted gateways. The browser pays gas. This server has no posting key and
// cannot forward arbitrary RPC, accept a caller's deployment or sign an arbitrary digest.
const topic = '0xdde7ee78c68677e0267cd245020f3c334b842c9b03a282260e162b1310732a93'
const executed = '0xc5c2f776f28b49f033ae85d2587d9482f37236c6f58e5ef2d08ab62927b8a486'
const functionExecuted = '0x13117df1bfa4031c50e736b6a42314ca762d41a74c700783dfa2651c18f32ce0'
const consumed = '0xa17dc82da628b280737819918ee433b966773121ff974c081d8cbac4c6199d7d'
const word = n => BigInt(n).toString(16).padStart(64, '0')
const quantity = n => '0x' + BigInt(n).toString(16)
const addr = s => typeof s === 'string' && /^0x[0-9a-f]{40}$/i.test(s)
const hash = s => typeof s === 'string' && /^0x[0-9a-f]{64}$/i.test(s)
const decimal = s => typeof s === 'string' && /^[1-9][0-9]{0,24}$/.test(s) && BigInt(s) <= 10n ** 24n

function reply(data, status=200) {
  return Response.json(data, {status, headers: {
    'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff',
    'Cross-Origin-Resource-Policy':'same-origin'
  }})
}

const reads = new Set(['eth_chainId','eth_blockNumber','eth_getBlockByNumber','eth_getLogs',
  'eth_getTransactionByHash','eth_getTransactionReceipt','eth_getCode','eth_call'])
class RateLimited extends Error {
  constructor(after) {
    super('Chiado is rate limiting requests. Wait a moment and refresh.')
    this.retryAfter=Number.isSafeInteger(after)?Math.max(1,after):30
  }
}

export function client(endpoint, timeoutMs=18000) {
  return async calls => {
    const body = calls.map(([method,params],id) => ({jsonrpc:'2.0',id,method,params}))
    const request = {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body), signal:AbortSignal.timeout(timeoutMs), redirect:'manual'}
    let r
    for (let attempt=0; ; attempt++) {
      r = await fetch(endpoint,request)
      if (r.ok) break
      await r.body?.cancel()
      if (r.status!==429) throw new Error('RPC unavailable')
      // Retry reads only. Keep the original deadline, respect the provider's
      // cooldown and leave long waits to an explicit refresh.
      const after = r.headers.get('retry-after')
      const delay = !after ? 2*(attempt+1) : /^\d+$/.test(after) ? Number(after) :
        Math.ceil((Date.parse(after)-Date.now())/1000)
      if (attempt>=2 || !Number.isFinite(delay) || delay>6 || !body.every(row=>reads.has(row.method)))
        throw new RateLimited(after?delay:30)
      await new Promise(resolve=>setTimeout(resolve,1000*Math.max(1,delay)))
    }
    const replies = await r.json()
    if (!Array.isArray(replies) || replies.length !== body.length) throw new Error('invalid RPC batch')
    const ordered = new Map(replies.map(row => [row.id,row]))
    return calls.map((_,i) => {
      const row = ordered.get(i)
      if (!row || row.error || row.result == null) throw new Error('RPC response missing')
      return row.result
    })
  }
}

// Pin all reads to one L1 block, including inventory, pool quote and the wallet's smart account.
export async function snapshot(rpc, d, wallet, intent, tag='latest') {
  const [chain, head] = await rpc([['eth_chainId',[]],['eth_getBlockByNumber',[tag,false]]])
  if (Number(chain) !== 10200 || d.chainId !== 10200 || !hash(head.hash) || Number(head.number) < d.registrationBlock)
    throw new Error('wrong chain')
  const view = (to,data) => ['eth_call',[{to,data},{blockHash:head.hash}]]
  const isSwap = ['swap','demo'].includes(intent?.kind)
  // Historical receipts can predate the introduction of reusable accounts.
  const accounts = d.accounts && wallet && Number(head.number)>=(d.accountsBlock || 0)
  const [row, signer, r0, r1, va, vb, app, ...extras] = await rpc([
    view(d.eez,'0xef678d27' + word(d.rollupId)),
    view(d.proofSystem,'0x238ac933'),
    view(d.amm,'0x443cb4bc'),view(d.amm,'0x5a76f25e'),
    view(d.tokenA,'0x70a08231'+word(d.vault)),view(d.tokenB,'0x70a08231'+word(d.vault)),
    view(d.gateway,'0xc995055d'+word(wallet || 0)),
    ...(d.payments ? [view(d.payments,'0x7ce38c39'+word(wallet || 0))] : []),
    ...(accounts ? [view(d.accounts,'0x7ce38c39'+word(wallet))] : []),
    ...(isSwap ? [view(d.amm,'0xca706bcf'+word(d.tokenA)+word(intent.amount))] : [])
  ])
  const proxy = d.payments ? extras.shift() : null
  const account = accounts ? extras.shift() : null
  if(accounts && !hash(account)) throw new Error('Builder account unavailable at this block')
  const quoted = isSwap ? extras.shift() : null
  if (!/^0x[0-9a-f]{192}$/i.test(row) || BigInt('0x'+row.slice(2,66)) !== BigInt(d.rollupManager) ||
      ![signer,r0,r1,va,vb,app].every(hash) || (d.payments && !hash(proxy)) || BigInt(signer) !== BigInt(d.proofSigner))
    throw new Error('registration mismatch')
  const [a,b] = BigInt(d.tokenA)<BigInt(d.tokenB) ? [r0,r1] : [r1,r0]
  const data = {
    l1Block:Number(head.number),blockHash:head.hash,root:'0x'+row.slice(66,130),
    pool:{address:d.amm,a:String(BigInt(a)),b:String(BigInt(b))},held:{A:String(BigInt(va)),B:String(BigInt(vb))},
    wallet:wallet || null,demo:wallet ? '0x'+app.slice(-40) : null,
    proxy:d.payments && wallet ? '0x'+proxy.slice(-40) : null,
    account:account ? '0x'+account.slice(-40) : null,
    quote:isSwap ? String(BigInt(quoted)) : null
  }
  if (!intent) {
    const ranges = []
    const gateways = [d.gateway,d.payments,d.builder,d.functions,d.accounts].filter(Boolean)
    const factories = new Map()
    if (d.builder) factories.set(d.builder.toLowerCase(),executed)
    if (d.functions) factories.set(d.functions.toLowerCase(),functionExecuted)
    if (d.accounts) factories.set(d.accounts.toLowerCase(),functionExecuted)
    const topics = factories.size ? [topic,...new Set(factories.values())] : topic
    for (let from = Number(d.registrationBlock); from <= data.l1Block; from += 5000) {
      const to = Math.min(from + 4999,data.l1Block)
      const blocks = {fromBlock:quantity(from),toBlock:quantity(to)}
      ranges.push(['eth_getLogs',[{...blocks,address:gateways,topics:[topics]}]],
        ['eth_getLogs',[{...blocks,address:d.eez,topics:[consumed,null,'0x'+word(d.rollupId)]}]])
    }
    const events = []
    for (let i=0; i<ranges.length; i+=10) {
      const pages = await rpc(ranges.slice(i,i+10))
      for (const page of pages) for (const log of page) events.push(log)
    }
    // logIndex orders the entire block. A smart wallet can submit multiple
    // batches in one transaction. Each BrowserBatch ends its own sequence.
    events.sort((x,y) => Number(x.blockNumber)-Number(y.blockNumber) || Number(x.logIndex)-Number(y.logIndex))
    const logs = []
    let tx, program, calls=[]
    for (const log of events) {
      if (log.transactionHash!==tx) {
        if (program) throw new Error('Missing gateway event.')
        tx=log.transactionHash
        calls=[]
      }
      const signature=log.topics[0], address=log.address.toLowerCase()
      if (signature===consumed && address===d.eez.toLowerCase()) {
        calls.push(log)
      } else if (signature===topic) {
        if (factories.has(address)!==Boolean(program)) throw new Error('Missing or unexpected deployment event.')
        logs.push({...log,consumed:calls,program})
        calls=[]
        program=undefined
      } else if (signature && signature===factories.get(address) && !program) {
        program=log
      } else throw new Error('Unexpected deployment event.')
    }
    if (program) throw new Error('Missing gateway event.')
    data.logs = logs
  }
  const [check] = await rpc([['eth_getBlockByNumber',[head.number,false]]])
  if (check.hash !== head.hash) throw new Error('reorg')
  return data
}

// An explorer detail request reads one canonical Chiado transaction. Only
// receipts carrying a BrowserBatch from this deployment may leave the API.
// The browser binds the returned logs to the batch it replayed separately.
async function batchReceipt(rpc,d,id) {
  const [chain,receipt]=await rpc([['eth_chainId',[]],['eth_getTransactionReceipt',[id]]])
  const gateways=[d.gateway,d.payments,d.builder,d.functions,d.accounts].filter(Boolean).map(s=>s.toLowerCase())
  if(Number(chain)!==10200 || d.chainId!==10200) throw new Error('Wrong chain.')
  if(receipt.transactionHash!==id || Number(receipt.status)!==1 || !Array.isArray(receipt.logs) ||
     !receipt.logs.some(l=>l.topics[0]===topic && gateways.includes(l.address.toLowerCase()) && !l.removed))
    return reply({error:'No MinEEZ batch in this receipt.'},404)
  const block=Number(receipt.blockNumber)
  if(!Number.isSafeInteger(block) || block<d.registrationBlock || !hash(receipt.blockHash))
    throw new Error('Invalid block.')
  const [tx,header]=await rpc([
    ['eth_getTransactionByHash',[id]],['eth_getBlockByNumber',[quantity(block),false]]
  ])
  const bytes=s=>typeof s==='string' && /^0x(?:[\da-f]{2})*$/i.test(s)
  const number=s=>typeof s==='string' && /^0x[\da-f]{1,64}$/i.test(s)
  if(tx.hash!==id || header.hash!==receipt.blockHash || tx.blockHash!==header.hash ||
     Number(header.number)!==block || Number(tx.blockNumber)!==block ||
     !addr(tx.from) || !addr(tx.to) || tx.from!==receipt.from || tx.to!==receipt.to ||
     ![header.timestamp,tx.value,tx.nonce,receipt.gasUsed,receipt.effectiveGasPrice].every(number) ||
     !bytes(tx.input) || tx.transactionIndex!==receipt.transactionIndex ||
     header.transactions[Number(tx.transactionIndex)]!==id) throw new Error('Transaction mismatch.')
  let previous=-1
  const logs=receipt.logs.map(l=>{
    const index=Number(l.logIndex)
    if(l.removed || !addr(l.address) || l.transactionHash!==id || l.blockHash!==header.hash ||
       Number(l.blockNumber)!==block || !Number.isSafeInteger(index) || index<=previous ||
       !Array.isArray(l.topics) || !l.topics.every(hash) || !bytes(l.data)) throw new Error('Log mismatch.')
    previous=index
    return {index,address:l.address,topics:l.topics,data:l.data}
  })
  return reply({chainId:10200,hash:id,block,blockHash:header.hash,timestamp:Number(header.timestamp),
    from:tx.from,to:tx.to,nonce:Number(tx.nonce),method:tx.input.slice(0,10),inputBytes:(tx.input.length-2)/2,
    value:String(BigInt(tx.value)),gasUsed:String(BigInt(receipt.gasUsed)),
    gasPrice:String(BigInt(receipt.effectiveGasPrice)),logs})
}

export async function handle(request, deployment, rpc, sign) {
  const url = new URL(request.url)
  if (!deployment) return reply({error:'Chiado is not configured.'},503)
  const wallet = url.searchParams.get('wallet')
  if (wallet !== null && !addr(wallet)) return reply({error:'Invalid wallet address.'},400)
  try {
    if (url.pathname==='/api/receipt' && request.method==='GET'){
      const id=url.searchParams.get('tx')
      if(url.searchParams.size!==1 || !hash(id)) return reply({error:'Expected one transaction hash.'},400)
      return await batchReceipt(rpc,deployment,id.toLowerCase())
    }
    if (url.pathname === '/api/attester' && request.method === 'GET') {
      if (!sign) return reply({error:'Read-only. Signing is disabled on this server.'},503)
      // Check the configured attester without signing a message.
      try {
        const {address} = await sign({action:'identity',deployment})
        if (addr(address) && address.toLowerCase() === deployment.proofSigner.toLowerCase())
          return reply({address,rollupId:deployment.rollupId,chainId:deployment.chainId})
      } catch {}
      return reply({error:'The test attester is unavailable.'},503)
    }
    if (url.pathname === '/api/state' && request.method === 'GET') {
      return reply({...await snapshot(rpc, deployment, wallet), readOnly:!sign})
    }
    if (url.pathname !== '/api/attest' || request.method !== 'POST') return reply({error:'Unknown route.'},404)
    if (request.headers.get('origin') !== url.origin || request.headers.get('x-eez-mini') !== '1' ||
        request.headers.get('content-type') !== 'application/json')
      return reply({error:'A same-origin signing request is required.'},403)
    if (!sign) return reply({error:'Read-only. Signing is disabled on this server.'},503)
    // Reject oversized submissions even with no Content-Length. Never log the body.
    const reader = request.body?.getReader()
    if (!reader) return reply({error:'Missing batch.'},400)
    const limit = 68 * 1024
    let size = 0
    const chunks = []
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > limit) { await reader.cancel(); return reply({error:'Batch too large.'},413) }
      chunks.push(part.value)
    }
    let body
    try { body = JSON.parse(await new Blob(chunks).text()) } catch { return reply({error:'Invalid JSON.'},400) }
    const {witness,intent} = body || {}
    const program = ['builder','solidity','persistent'].includes(intent?.kind)
    if (!wallet || !addr(intent?.user) || (!program && !decimal(intent.amount)) ||
        (!program && !['deposit','fund','swap','demo','transfer','pay','topup','release','return','withdraw'].includes(intent?.kind)) || typeof witness !== 'string' ||
        witness.length > 65538 || !/^0x(?:[\da-f]{2})+$/i.test(witness))
      return reply({error:'Invalid action or witness.'},400)
    if(intent.kind==='withdraw' && (!addr(intent.to) || intent.to.toLowerCase()!==wallet.toLowerCase() ||
        !['A','B'].includes(intent.token))) return reply({error:'Withdraw only to your connected wallet.'},400)
    if (program && (intent.user.toLowerCase()!==wallet.toLowerCase() || !hash(intent.nonce) ||
        !Array.isArray(intent.steps) || !intent.steps.length || intent.steps.length>8 ||
        (intent.kind==='builder' ? !deployment.builder :
          !hash(intent.creationHash) || !(intent.kind==='persistent'?deployment.accounts:deployment.functions))))
      return reply({error:'Invalid contract or calls.'},400)
    if (['pay','topup'].includes(intent.kind) && (!deployment.payments || (intent.kind === 'topup' && !addr(intent.second))))
      return reply({error:'Invalid wallet payment.'},400)
    if (['transfer','pay','topup'].includes(intent.kind) && (!['A','B'].includes(intent.token) ||
        typeof intent.to !== 'string' || !addr(intent.to) || intent.to.toLowerCase() === wallet.toLowerCase()))
      return reply({error:'Invalid L2 recipient or token.'},400)
    const current = await snapshot(rpc,deployment,wallet,intent)
    if (intent.root !== current.root || (current.quote !== null && current.quote !== intent.quote))
      return reply({error:'State or price changed. Refresh balances and try again.'},409)
    let verdict
    try { verdict = await sign({witness,intent,deployment,snapshot:current}) }
    catch { return reply({error:'The signer could not verify this batch. Refresh balances and try again.'},422) }
    if (!hash(verdict.digest) || !/^0x[\da-f]{130}$/i.test(verdict.proof)) throw new Error('bad proof')
    return reply({proof:verdict.proof,digest:verdict.digest})
  } catch (error) {
    if (error instanceof RateLimited) return reply({error:error.message,retryAfter:error.retryAfter},503)
    return reply({error:'Unable to verify Chiado state. Please retry.'},503)
  }
}
