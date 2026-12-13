import {$, format, numbered, node, short} from './ui.mjs'

const sig = step => step?.call?.method?.split('(')[0] || step?.op
function title(batch) {
  const entries = batch.entries
  const ops = entries.flatMap(e => e.steps)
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

function inspect(batch, history) {
  const body = node('div', 'batch-body')
  const [a,b] = batch.supply
  const n = batch.entries.filter(e => e.effective).length
  const amount = (change, symbol) => format(change.before,18) + ' to ' + format(change.settled,18) + ' ' + symbol
  if (history.retry?.includedPost === batch.post || batch.failedAttempts?.length) {
    body.append(node('p','','The first post reverted after a price change. The node replayed the same signed transaction against fresh reserves. Only the successful post changed the balance.'))
  } else if (history.partial?.post === batch.post) {
    body.append(node('p','','The deposit settled. The other transaction reverted and all four of its calls rolled back.'))
  } else if (!n) {
    body.append(node('p','','No entry took effect. The batch was posted but the consuming transaction did not arrive in the same block.'))
  } else if (batch.entries.length === 4 && n === 4) {
    body.append(node('p','','One L1 transaction consumed all four prepared L2 calls in this block.'))
  } else if (batch.entries[0].steps.length === 5 && n === 1) {
    const out = batch.entries[0].steps[2].call.result
    body.append(node('p','','The pool returned ' + format(out,18) + ' B. The last call pulled that exact amount into the vault.'))
  }
  const link = node('a','text','View on Chiado Blockscout')
  if (history.live && !history.localTest) {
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
    'Batch digest':batch.publicInputsHash, 'Witness':numbered(batch.witnessBytes) + ' bytes',
    'Trie paths':numbered(batch.trieBytes) + ' bytes', 'Keys touched':batch.keysTouched,
    'Gas used':batch.gasUsed == null ? undefined : numbered(batch.gasUsed),
    'Earlier post':history.retry?.includedPost === batch.post ? history.retry.failedPost : batch.failedAttempts?.[0]?.l1Tx,
    'Reverted consumer':history.partial?.post === batch.post ? history.partial.reverted : undefined
  })))
  return body
}

function card(batch, index, history, target) {
  const detail = node('details','batch')
  const n = batch.entries.filter(row => row.effective).length
  const total = batch.entries.length
  const all = n === total
  const status = all ? 'Settled' : n ? 'Partial' : 'Unused'
  const summary = node('summary')
  const caption = node('span','summary-label', title(batch))
  caption.append(node('small','', 'Batch ' + (index + 1) + ' · ' + n + ' of ' + total + ' applied'))
  summary.append(caption, node('span','summary-id mono',short(batch.post)),
    node('span','summary-block','Block ' + numbered(batch.block)),
    node('span','tag ' + (all ? 'good' : 'note'),status))
  detail.append(summary)
  function populate() {
    if (detail.open && !detail.querySelector('.batch-body')) detail.append(inspect(batch, history))
  }
  detail.ontoggle = populate
  if (target === index + 1) {
    detail.open = true
    populate()
    requestAnimationFrame(() => detail.scrollIntoView({block:'start'}))
  }
  return detail
}

export function explorer(history, example, target) {
  const complete = history.batches.length
  const effective = history.batches.flatMap(b => b.entries).filter(e => e.effective).length
  const intro = example ? 'Recorded run · Offline EVM. ' : history.localTest ? 'Local Anvil · Wallet activity. ' :
    history.live ? 'Gnosis Chiado · Rollup ' + history.rollupId + '. ' : 'Browser sandbox · This tab only. '
  const summary = $('#activity-intro')
  summary.textContent = intro + complete + (complete === 1 ? ' batch' : ' batches') +
    ' through block ' + numbered(history.l1Block) + '.'
  if (complete) summary.append(' ' + effective + (effective === 1 ? ' entry' : ' entries') + ' took effect.')
  if (history.live && !history.localTest) {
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
      ...batch.entries.flatMap(e => [e.tx,e.sender,e.consumer]), batch.failedAttempts?.[0]?.l1Tx,
      history.retry?.includedPost === batch.post ? history.retry.failedPost : '',
      history.partial?.post === batch.post ? history.partial.reverted : ''].join(' ').toLowerCase()
    return {batch,i,text}
  }).reverse()
  function filter(focus) {
    const q = search.value.toLowerCase().trim()
    const matches = records.filter(r => r.text.includes(q))
    $('#batches').replaceChildren(...matches.map(r => card(r.batch, r.i, history, focus)))
    if (!matches.length) {
      const empty = node('p','empty',q ? 'No matching batches.' : 'No batches yet. ')
      if (!q) {
        const deposit = node('a','text','Deposit test A to get started')
        deposit.href = history.live ? '#chiado' : '#swap'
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
    link.download = 'eez-mini-' + (example ? 'example' : history.live ? 'chiado' : 'sandbox') + '.json'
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
