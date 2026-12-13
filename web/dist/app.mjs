import {$, $$, amount, unit, quote, format, numbered, short, show, node, icon, press, copyButton} from './ui.mjs'
import {routes, setupArchitecture} from './architecture.mjs'
import {explorer, loadingExplorer} from './explorer.mjs'

const pages = {swap:$('#swap'), activity:$('#activity'), example:$('#activity')}
let page, account = 'user', network = 'browser'
let state, last, operation, busy = false, sample, view = 0, selectedBatch
const textError = e => (e.message || 'Please try again.').slice(0,240)

// A worker owns the EVM and all state. Keep the receipt and exact wire trace for each action.
let worker, sequence = 0
const waiting = new Map()
function sandbox(command) {
  if (!worker) {
    worker = new Worker(new URL('./rollup.mjs', import.meta.url), {type:'module'})
    worker.onmessage = ({data}) => {
      const job = waiting.get(data.id)
      if (!job) return
      if (data.error) job.reject(new Error(data.error))
      else job.resolve(data.value)
      waiting.delete(data.id)
    }
    worker.onerror = () => {
      for (const job of waiting.values()) job.reject(new Error('The rollup worker stopped. Reset the browser session to retry.'))
      waiting.clear()
    }
  }
  return new Promise((resolve,reject) => {
    const id = ++sequence
    waiting.set(id, {resolve,reject})
    worker.postMessage({id, command})
  })
}

function current(selector, active) {
  for (const a of $$(selector)) {
    if (a.hash === '#' + active) a.setAttribute('aria-current','page')
    else a.removeAttribute('aria-current')
  }
}
function failure(error) {
  $('#failure p').textContent = error.message
  show($('#failure'),true)
  $('#network').dataset.state = 'failed'
}
async function navigate() {
  const request = ++view
  const parts = location.hash.slice(1).split('/')
  const [route, number] = parts
  selectedBatch = Number(number)
  page = Object.hasOwn(pages,route) || route === 'architecture' ? route : 'overview'
  for (const section of [$('#home'),$('#swap'),$('#activity')]) show(section,section === (pages[page] || $('#home')))
  current('nav a', page === 'example' ? 'activity' : page)
  current('#activity .tabs a', page)
  document.title = 'EEZ Mini · ' + ({swap:'Swap tokens',activity:'Activity',example:'Recorded run',architecture:'Architecture',overview:'Synchronous rollup'})[page]
  $('#open-app').href = page === 'swap' ? '#activity' : '#swap'
  $('#open-app').textContent = page === 'swap' ? 'Batches' : 'Open dApp'
  if (page === 'architecture') $('#architecture').scrollIntoView()
  else if (route !== 'content') window.scrollTo(0,0)
  show($('#failure'), false)
  if (page === 'example' || page === 'activity') loadingExplorer()
  if (page === 'example') {
    try {
      if (!sample) {
        const response = await fetch('./example.json')
        if (!response.ok) throw new Error('Unable to open the recorded run.')
        sample = await response.json()
      }
      if (request === view) explorer(sample,true,Number(number))
    } catch (e) { if (request === view) failure(e) }
  } else if (pages[page]) {
    if (page === 'swap') render()
    if (!state && !busy) await perform('start')
    else if (state && page === 'activity') explorer(state,false,Number(number))
  }
}

function updateQuote() {
  $('#receive-label').textContent = last ? 'Next quote' : 'You receive'
  const n = amount($('#amount').value)
  const balance = state ? BigInt(state[account].a) : 0n
  const stale = $('#stale').checked
  const calculated = state && n && n <= unit * 1_000_000n ? quote(n,state.pool) : 0n
  const min = calculated * (stale ? 90n : 99n) / 100n
  const issue = !state ? '' : !n || n > unit * 1_000_000n ? 'Enter a positive amount up to 1,000,000 A with at most 18 decimals.'
    : n > balance ? 'Insufficient A. Add test tokens or reduce the amount.'
    : !calculated ? 'This amount would yield zero B. Increase the amount.' : ''
  $('#quote').textContent = calculated ? format(calculated) : '—'
  $('#quote').classList.toggle('long-quote',$('#quote').textContent.length > 9)
  $('#quote').title = calculated ? format(calculated,18) : ''
  $('#fee').textContent = n ? format(n * 3n / 1000n) + ' A' : '—'
  $('#min-label').textContent = 'Minimum received (' + (stale ? 10 : 1) + '% limit)'
  $('#min-out').textContent = calculated ? format(min) + ' B' : '—'
  $('#min-out').title = calculated ? format(min,18) : ''
  $('#validation').textContent = issue
  $('#amount').setAttribute('aria-invalid', String(Boolean(issue)))
  $('#submit-swap').disabled = Boolean(busy || issue || !state)
  $('#submit-swap').textContent = busy ? (state ? 'Processing…' : 'Loading rollup…') : !state ? 'Rollup unavailable' :
    'Swap A for B'
  show($('#stale-note'),stale)
}

function preview() {
  last = null
  $('#last-result').replaceChildren()
  $('#progress').textContent = ''
  trace()
}

function trace() {
  const running = operation
  const deposit = ['deposit','fund'].includes(operation || last?.action)
  const settled = last && !running
  const attempted = settled && last.receipt.failedAttempts?.length
  $('#trace-title').textContent = settled ? (deposit ? 'Deposit receipt' : 'Swap receipt') :
    deposit ? 'Deposit path' : 'Transaction path'
  const tag = $('#trace-status')
  tag.className = settled ? 'tag good' : 'tag'
  tag.textContent = settled ? 'Settled' : running ? 'Pending' : 'Preview'
  $('#trace-description').textContent = settled
    ? (deposit ? format(last.added,18) + ' A deposited' : format(last.paid,18) + ' A swapped for ' + format(last.added,18) + ' B') +
      ' in block ' + numbered(last.block) + '.'
    : deposit ? 'The faucet supplies test A to the vault. Your selected account receives the same amount on L2.'
    : account === 'user'
      ? 'One ML-DSA-44 signature authorizes five calls on L1.'
      : 'The L1 contract uses its own L2 balance. It consumes four prepared calls in a single transaction.'
  const steps = deposit ? [['mint','Mint A','','','','','The L1 faucet issues test tokens.'],
    ['vault','Deposit A','','','','','The vault holds the tokens as backing.'],
    ['ledger','Credit A','','','','','The L2 ledger records the new balance.']] : routes[account]
  $('#trace').replaceChildren(...steps.map(([symbol,name,,,,,desc], i) => {
    const li = node('li',settled ? 'done' : '')
    const pic = node('span','icon')
    pic.append(icon(settled ? 'done' : symbol,20))
    const text = node('div')
    const result = settled && !deposit ? last.calls[i]?.method?.split('(')[0] : null
    text.append(node('b','',name),node('span','',result ? result + '() · ' + desc : desc))
    li.append(pic,text)
    return li
  }))
  const receipt = $('#last-result')
  receipt.replaceChildren()
  if (!settled) return
  const row = node('div','row')
  row.append('Transaction',copyButton(node('button','hash-button'),last.receipt.hash,'Transaction hash'))
  receipt.append(row)
  if (attempted) receipt.append(node('p','','The first post reverted at block ' + last.receipt.failedAttempts[0].l1Block +
    ' after a price change. The same signed swap settled on retry.'))
  const link = node('a','text','Inspect batch ' + last.batch)
  link.href = '#activity/' + last.batch
  receipt.append(link)
}

function render() {
  press('[data-account]', 'account', account)
  show($('#stale-option'), account === 'user')
  if (account !== 'user') $('#stale').checked = false
  $('#session-description').textContent = 'Browser sandbox · Try either account with test tokens. Reloading resets this session.'
  for (const el of $$('[data-account], #stale, #amount, #reset-session, #network'))
    el.disabled = busy
  for (const el of $$('.max, #faucet')) el.disabled = busy || !state
  if (state) {
    const owner = state[account]
    copyButton($('#account-id'),owner.address,'L2 address')
    for (const key of ['a','b']) {
      const el = $('#balance-' + key)
      el.textContent = format(owner[key])
      el.title = format(owner[key],18)
    }
  } else {
    $('#account-id').disabled = true
    $('#account-id').removeAttribute('aria-label')
    $('#account-id').textContent = 'Loading account…'
    for (const el of $$('#account-id,#balance-a,#balance-b')) el.title = ''
    $('#balance-a').textContent = $('#balance-b').textContent = '—'
  }
  if (state) {
    copyButton($('#state-root'),state.root,'State root')
    $('#block-number').textContent = numbered(state.l1Block)
    $('#batch-count').textContent = state.batches.length
    const exact = state.inventory.every(t => t.equal)
    const covered = state.inventory.every(t => t.covered)
    $('#backing').textContent = exact ? 'Matched' : covered ? 'Surplus' : 'Shortfall'
    $('#backing').className = covered ? 'good' : ''
  } else {
    $('#state-root').disabled = true
    $('#state-root').removeAttribute('aria-label')
    $('#state-root').title = ''
    for (const el of $$('#state-root,#block-number,#batch-count,#backing')) el.textContent = '—'
  }
  trace()
  updateQuote()
}

function progress(text) {
  $('#progress').textContent = text
}

async function perform(action, n) {
  if (busy) return
  const reading = action === 'start'
  busy = true
  last = null
  operation = reading ? null : action
  show($('#failure'),false)
  $('#network').dataset.state = 'loading'
  progress(reading ? 'Loading rollup state…' : 'Building and checking the batch…')
  render()
  try {
    const data = await sandbox({action, amount:n?.toString()})
    const batches = reading ? data.batches : [...state.batches,...data.batches]
    if (data.receipt?.failedAttempts) batches.at(-1).failedAttempts = data.receipt.failedAttempts
    state = {...data,batches}
    if (!reading) {
      const index = data.index ?? state.batches.length - 1
      const latest = state.batches[index]
      const calls = latest.entries.flatMap(e => e.steps.map(s => s.call))
      const deposit = ['deposit','fund'].includes(action)
      const added = deposit ? n : BigInt(action === 'demo' ? calls[2].args[2] : calls[2].result)
      last = {action,batch:index+1,block:latest.block,receipt:data.receipt,paid:n,added,calls}
      progress((deposit ? 'Deposit' : 'Swap') + ' settled. Balances updated.')
    } else progress('')
    $('#network').dataset.state = 'ready'
    if (page === 'activity') explorer(state,false,selectedBatch)
  } catch (error) {
    progress(textError(error))
    if (!state || page === 'activity') failure(error)
    else $('#network').dataset.state = 'ready'
  } finally {
    busy = false
    operation = null
    render()
  }
}

for (const el of $$('[data-account]')) el.onclick = () => {
  account = el.dataset.account
  preview()
  render()
}
$('#amount').oninput = $('#stale').onchange = () => { preview(); updateQuote() }
$('.max').onclick = () => {
  $('#amount').value = format(state[account].a,18)
  preview()
  updateQuote()
}
$('#trade').onsubmit = event => {
  event.preventDefault()
  if ($('#submit-swap').disabled) return
  perform(account === 'demo' ? 'demo' : $('#stale').checked ? 'stale' : 'swap',amount($('#amount').value))
}
$('#faucet').onclick = () => {
  $('#fund-validation').textContent = ''
  $('#fund-description').textContent = 'Deposit from the test faucet into ' + (account === 'user' ? 'your L2 account.' : 'the L1 contract’s L2 balance.')
  $('#fund').showModal()
  $('#fund-amount').select()
}
$('#fund-form').onsubmit = event => {
  event.preventDefault()
  const n = amount($('#fund-amount').value)
  if (!n || n > 1_000_000n * unit) {
    $('#fund-validation').textContent = 'Enter a positive amount up to 1,000,000 with at most 18 decimals.'
    return
  }
  $('#fund').close()
  perform(account === 'user' ? 'deposit' : 'fund',n)
}
for (const el of $$('.close,.cancel')) el.onclick = () => el.closest('dialog').close()
$('#reset-session').onclick = () => $('#reset').showModal()
$('#reset-confirm').onclick = () => {
  $('#reset').close()
  account = 'user'
  $('#amount').value = '100'
  $('#stale').checked = false
  perform('start')
}
$('#network').onclick = () => {
  press('[data-network]', 'network', network)
  $('#networks').showModal()
}
$('[data-network=browser]').onclick = () => $('#networks').close()
$('#retry').onclick = () => {
  if (page === 'example') return navigate()
  if (!state && network === 'browser') { worker?.terminate(); worker = null }
  perform('start')
}
setupArchitecture()
window.addEventListener('hashchange', navigate)
navigate()
