import {$, format, numbered, node, short} from './ui.mjs'
import {transferOf} from './transfer.mjs'
import {liveExample} from './solidity.mjs'
import {verifiedFunction} from './verification.mjs'

const sig = step => step?.call?.method?.split('(')[0] || step?.op
function title(batch) {
  if (batch.functionAccount) return 'Solidity function'
  if (batch.program) return 'Transaction builder'
  const entries = batch.entries
  const ops = entries.flatMap(e => e.steps)
  if (entries.length===8 && ops.filter(s=>sig(s)==='transfer').length===2 &&
      ops.filter(s=>sig(s)==='balanceOf').length===6) return 'L1 multicall'
  if (entries.length===1 && entries[0].kind==='deferred' && sig(ops[0])==='transfer') return 'Wallet proxy transfer'
  if (ops.length===1 && ops[0].op==='BridgeOut') return 'L2 to Chiado proxy'
  if (ops.length===2 && ops[1].op==='BridgeIn') return 'Chiado proxy to L2'
  if (ops.length === 1 && ops[0].op === 'Transfer') return 'L2 transfer'
  if (entries.length > 1 && entries[0].kind !== entries.at(-1).kind) return 'Mixed batch'
  if (entries.length === 5 && ops.some(op => sig(op) === 'burn')) return 'Deposit and swap'
  if (entries.length === 4 && sig(ops[0]) === 'balanceOf') return 'L1 contract swap'
  if (ops.some(op => sig(op) === 'swapExactIn')) return 'L2 account swap'
  if (ops.every(op => sig(op) === 'mint')) return ops.length === 1 ? 'Deposit' : 'Deposits'
  return 'Rollup batch'
}

function fields(data) {
  const dl = node('dl', 'wire')
  for (const [label, value] of Object.entries(data)) {
    if (value !== undefined && value !== null) dl.append(node('dt', '', label), node('dd', '', value))
  }
  return dl
}

function section(label, content, status) {
  const detail = node('details')
  const summary = node('summary')
  summary.append(node('span', '', label))
  if (status) summary.append(status)
  detail.append(summary, content)
  return detail
}

function functionSource(batch,run) {
  const content=node('div','verified-function')
  const details=section('View Function.sol from Sourcify',content)
  let loading=false,loaded=false
  details.ontoggle=async()=>{
    if (!details.open || loading || loaded) return
    loading=true
    content.textContent='Checking the source against the deployed code…'
    try {
      const source=await verifiedFunction(batch,run)
      content.replaceChildren(node('pre','',source),node('p','good','Sourcify verified the source. The runtime hash matches the Chiado receipt.'))
      loaded=true
    } catch {
      content.textContent='Matching source unavailable. Reopen this section to retry or check the contract on Sourcify.'
    } finally { loading=false }
  }
  return details
}

function inspect(batch, history, run) {
  const body = node('div', 'batch-body')
  const [a,b] = batch.supply
  const n = batch.entries.filter(e => e.effective).length
  const amount = (change, symbol) => format(change.before,18) + ' to ' + format(change.settled,18) + ' ' + symbol
  const transfer = transferOf(batch, history)
  if (batch.program) {
    const compiled=Boolean(batch.functionAccount)
    const what=compiled?'This transaction deployed a Solidity function and a single-use account. The function made ':
      'This transaction deployed a fixed plan and made '
    const example=batch.post===liveExample
    body.append(node('p','',example?
      'Check funds ran on Chiado. The wallet proxy held less than 1 A, so the function also read the browser balance. Together the two accounts met the 1 A minimum.':
      what+n+' synchronous L2 call'+(n===1?'':'s')+' through EEZ.'))
    let index=0
    const lines=node('ol','function-trace')
    for (const step of batch.plan) {
      const entry=step.op===0?null:batch.entries[index++]
      const result=entry?.steps[0]?.call?.result
      const value=format(step.op===2?result:step.amount,18)+' '+step.token
      const owner=example?(index===1?'wallet proxy':'browser account'):
        BigInt(step.account)===0n?'this run’s account':short(step.account)
      const action=['Faucet minted '+value+' on Chiado','Vault credited '+value+' on L2',
        'L2 balance returned '+value+' for '+owner,'L2 sent '+value+' to '+short(step.account),'Vault released '+value+' on Chiado'][step.op]
      const line=node('li')
      if (compiled) line.append(node('code','',['l1.mint','l1.deposit','l2.balanceOf','l2.transfer','l1.withdraw'][step.op]+'() '))
      line.append(action+(entry?.consumptionLog==null?'':' · EEZ log '+entry.consumptionLog))
      lines.append(line)
    }
    body.append(lines)
    if (compiled && !history.localTest) body.append(functionSource(batch,run))
    body.append(fields({'New contract':batch.program,'Call account':batch.functionAccount}))
    if (!history.localTest) {
      const source=node('a','text','Inspect contract on Sourcify ↗')
      source.href='https://repo.sourcify.dev/10200/'+batch.program
      source.target='_blank'
      source.rel='noopener noreferrer'
      body.append(source,node('br'))
    }
  } else if (transfer?.pair) {
    const t = transfer.balances
    body.append(node('p','', 'A single Chiado transaction consumed all eight ledger calls. The proxy spent ' +
      transfer.amount + ' to bring both accounts to ' + t[5] + '.'),
      fields({'Wallet proxy':transfer.from,'Proxy balance':t[0]+' → '+t[7],
        'First recipient':transfer.payouts[0].to,'First payment':t[1]+' + '+t[3]+' → '+t[5],
        'Second recipient':transfer.payouts[1].to,'Second payment':t[2]+' + '+t[4]+' → '+t[6]}))
  } else if (transfer) {
    body.append(node('p','',transfer.amount + ' moved between two L2 accounts. The pool and vault balances stayed the same.'),
      fields({'From L2':transfer.from,'To L2':transfer.to}))
  } else if (batch.entries.length === 4 && n === 4) {
    body.append(node('p','','One L1 transaction consumed all four prepared L2 calls in this block.'))
  } else if (batch.entries[0].steps.length === 5 && n === 1) {
    const out = batch.entries[0].steps[2].call.result
    body.append(node('p','','The pool returned ' + format(out,18) + ' B. The last call pulled that exact amount into the vault.'))
  }
  const link = node('a','text','View on Chiado Blockscout')
  if (!history.localTest) {
    link.href = 'https://gnosis-chiado.blockscout.com/tx/' + batch.post
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    body.append(link)
  }
  body.append(fields({
    'L1 post':batch.post,'Wallet':batch.wallet,
    'Block':numbered(batch.block),
    'Root before':batch.preRoot,
    'Proposed root':batch.proposedRoot,
    'Settled root':batch.settledRoot,
    'Token A supply':amount(a,'A'),
    'Token B supply':amount(b,'B')
  }))
  for (const [i,entry] of batch.entries.entries()) {
    const method = entry.kind === 'immediate' ? 'Immediate · signed on L2' : 'Deferred · prepared for L1'
    body.append(node('h3','','Entry ' + (i+1) + ' · ' + method))
    for (const [j,step] of entry.steps.entries()) {
      const call = step.call || {}
      const name = step.op === 'L1Call' ? sig(step) : step.op + (step.call ? ' · ' + sig(step) : '')
      const status = node('span','tag ' + (entry.effective ? 'good' : 'note'), entry.effective ? 'Applied' : 'Skipped')
      const detail = fields({
        'Signed L2 tx':entry.tx,'L2 sender':entry.sender,'Nonce':entry.nonce,
        'Consumer':entry.kind === 'deferred' ? (entry.consumer || 'None') : undefined,
        'EEZ event':entry.consumptionLog == null ? undefined : 'ExecutionConsumed · log ' + entry.consumptionLog,
        'Function':call.method,'From':call.source,'To':call.target || step.to,
        'Amount':step.amount,'Token':step.token,'Arguments':call.args?.join('\n'),
        'Return value':call.result, 'Input bytes':call.data,'Output bytes':call.returnData,
        'Proposed root':entry.after,'Call hash':entry.proxyEntryHash || entry.rollingHash
      })
      body.append(section((j+1) + '. ' + name, detail, status))
    }
  }
  body.append(section('Verification details', fields({
    'Chain ID':batch.chainId, 'Registry':batch.registry, 'Rollup ID':batch.rollupId,
    'Attester':batch.attester, 'Poster':batch.poster, 'Vault':batch.vault,
    'Creation code hash':batch.creationHash,'Runtime code hash':batch.runtimeHash,'Plan hash':batch.planHash,
    'Batch digest':batch.publicInputsHash, 'Witness':numbered(batch.witnessBytes) + ' bytes',
    'Trie paths':numbered(batch.trieBytes) + ' bytes', 'Keys touched':batch.keysTouched,
    'Gas used':batch.gasUsed == null ? undefined : numbered(batch.gasUsed)
  })))
  return body
}

function card(batch, index, history, target, run) {
  const detail = node('details','batch')
  const n = batch.entries.filter(row => row.effective).length
  const total = batch.entries.length
  const all = n === total
  const status = all ? 'Settled' : n ? 'Partial' : 'Unused'
  const summary = node('summary')
  const transfer = transferOf(batch,history)
  const caption = node('span','summary-label', title(batch) + (transfer ? ' · ' + transfer.amount : ''))
  caption.append(node('small','', 'Batch ' + (index + 1) + ' · ' + n + ' of ' + total + ' applied'))
  summary.append(caption, node('span','summary-id mono',short(batch.post)),
    node('span','summary-block','Block ' + numbered(batch.block)),
    node('span','tag ' + (all ? 'good' : 'note'),status))
  detail.append(summary)
  function populate() {
    if (detail.open && !detail.querySelector('.batch-body')) detail.append(inspect(batch, history, run))
  }
  detail.ontoggle = populate
  if (target === index + 1 || target === batch.post) {
    detail.open = true
    populate()
    requestAnimationFrame(() => detail.scrollIntoView({block:'start'}))
  }
  return detail
}

export function explorer(history, target, run) {
  const complete = history.batches.length
  const effective = history.batches.flatMap(b => b.entries).filter(e => e.effective).length
  const intro = history.localTest ? 'Local Anvil · Wallet activity. ' : 'Gnosis Chiado · Rollup ' + history.rollupId + '. '
  const summary = $('#activity-intro')
  summary.textContent = intro + complete + (complete === 1 ? ' batch' : ' batches') +
    ' through block ' + numbered(history.l1Block) + '.'
  if (complete) summary.append(' ' + effective + (effective === 1 ? ' entry' : ' entries') + ' took effect.')
  if (typeof target==='string' && !history.batches.some(b=>b.post===target))
    summary.append(' The requested transaction is absent from the replay. Refresh to check for newer blocks.')
  if (!history.localTest) {
    const registration = node('a','text','Registered in block ' + numbered(history.registrationBlock))
    registration.href = 'https://gnosis-chiado.blockscout.com/block/' + history.registrationBlock
    registration.target = '_blank'
    registration.rel = 'noopener noreferrer'
    summary.append(' ',registration)
  }
  const line = (label, value, note, ok=true) => {
    const div = node('div')
    div.append(node('small','',label),node('b','mono',value),node('span',ok ? 'good' : '',note))
    return div
  }
  $('#inventory').replaceChildren(
    line('Last settled root', short(history.root),'Checked against EEZ'),
    ...history.inventory.map(row => line('Vault · Token ' + row.symbol, format(row.vault) + ' ' + row.symbol,
      row.equal ? 'Matches L2 supply' : row.covered ? 'Surplus in vault' : 'Below L2 supply', row.covered))
  )
  const search = $('#search')
  search.value = ''
  const records = history.batches.map((batch,i) => {
    const text = [batch.block, batch.post, batch.settledRoot, batch.preRoot, batch.publicInputsHash, title(batch),
      batch.wallet,batch.program,batch.functionAccount,batch.creationHash,batch.runtimeHash,...batch.entries.flatMap(e => [e.tx,e.sender,e.consumer,
        ...e.steps.flatMap(step => [step.to,step.call?.source,step.call?.target,...(step.call?.args || [])])])].join(' ').toLowerCase()
    return {batch,i,text}
  }).reverse()
  function filter(focus) {
    const q = search.value.toLowerCase().trim()
    const matches = records.filter(r => r.text.includes(q))
    $('#batches').replaceChildren(...matches.map(r => card(r.batch, r.i, history, focus, run)))
    if (!matches.length) {
      const empty = node('p','empty',q ? 'No matching batches.' : 'No batches yet. ')
      if (!q) {
        const deposit = node('a','text','Deposit test A to get started')
        deposit.href = '#swap'
        empty.append(deposit)
      }
      $('#batches').append(empty)
    }
  }
  search.oninput = () => filter()
  filter(target)
  const download = $('#download')
  download.disabled = false
  download.onclick = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(history,null,2)], {type:'application/json'}))
    const link = node('a')
    link.href = url
    link.download = history.localTest ? 'mineez-anvil.json' : 'mineez-chiado.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  }
}

export function loadingExplorer() {
  $('#download').disabled = true
  $('#download').onclick = null
  $('#activity-intro').textContent = 'Loading verified batches…'
  $('#batches').replaceChildren()
  $('#inventory').replaceChildren()
  $('#search').value = ''
  $('#search').oninput = null
}
