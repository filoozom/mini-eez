import {$, $$, amount, unit, quote, format, numbered, short, show, node, icon, press, copyButton} from './ui.mjs'
import {routes, setupArchitecture} from './architecture.mjs'
import {explorer, loadingExplorer} from './explorer.mjs'
import {networkSession} from './wallet.mjs'
import deployment from './deployment.mjs'

const pages = {swap:$('#swap'), activity:$('#activity'), example:$('#activity')}
let page, account = 'user', network = 'browser'
let state, browserState, last, operation, busy = false, sample, view = 0, selectedBatch
const live = deployment && networkSession(deployment, sandbox)
const liveName = deployment?.localTest ? 'Local Anvil' : 'Chiado'
const active = () => network === 'browser' || Boolean(live?.wallet && state?.user)
const readOnly = () => network === 'chiado' && state?.readOnly
const pending = () => network === 'chiado' && Boolean(live?.pending)
const textError = e => e.code === 4001 ? 'Wallet request declined.' : (e.message || 'Please try again.').slice(0,240)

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
  if (parts[0] === 'chiado' && live) {
    parts.shift()
    if (!parts[0]) parts[0] = 'swap'
    if (network !== 'chiado') {
      if (busy) return
      network = 'chiado'
      state = last = null
      account = 'user'
      $('#network-name').textContent = liveName
      $('#stale').checked = false
    }
  }
  const [route, number] = parts
  selectedBatch = Number(number)
  page = Object.hasOwn(pages,route) || route === 'architecture' ? route : 'overview'
  // Keep the selected chain in activity links and on reload. A reload never connects a wallet.
  if (network === 'chiado' && (page === 'swap' || page === 'activity')) {
    const anchor = page === 'swap' ? '#chiado' : '#chiado/activity' + (selectedBatch > 0 ? '/' + selectedBatch : '')
    if (location.hash !== anchor) history.replaceState(null,'',anchor)
  }
  for (const section of [$('#home'),$('#swap'),$('#activity')]) show(section,section === (pages[page] || $('#home')))
  current('nav a', page === 'example' ? 'activity' : page)
  current('#activity .tabs a', page)
  document.title = 'EEZ Mini · ' + ({swap:'Swap tokens',activity:'Activity',example:'Recorded run',architecture:'Architecture',overview:'Synchronous rollup'})[page]
  $('#open-app').href = page === 'swap' ? (network === 'chiado' ? '#chiado/activity' : '#activity') :
    (network === 'chiado' ? '#chiado' : '#swap')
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
  const balance = state && active() ? BigInt(state[account].a) : 0n
  const stale = $('#stale').checked
  const calculated = state && n && n <= unit * 1_000_000n ? quote(n,state.pool) : 0n
  const min = calculated * (stale ? 90n : 99n) / 100n
  const issue = !state || !active() ? '' : !n || n > unit * 1_000_000n ? 'Enter a positive amount up to 1,000,000 A with at most 18 decimals.'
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
  $('#submit-swap').disabled = Boolean(busy || issue || !state || pending() || readOnly())
  $('#submit-swap').textContent = busy ? (state ? 'Processing…' : 'Loading rollup…') : !state ? 'Rollup unavailable' :
    pending() ? 'Transaction pending' : readOnly() ? 'Chiado is read-only' : !active() ? 'Connect wallet' : 'Swap A for B'
  show($('#stale-note'),stale)
}

function preview() {
  last = null
  $('#last-result').replaceChildren()
  $('#progress').textContent = ''
  trace()
}

function trace() {
  const running = operation || pending()
  const deposit = ['deposit','fund'].includes(operation || live?.pendingAction?.action || last?.action)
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
  if (network === 'chiado' && !deployment.localTest) {
    const onchain = node('a','text','View transaction on Blockscout')
    onchain.href = 'https://gnosis-chiado.blockscout.com/tx/' + last.receipt.hash
    onchain.target = '_blank'
    onchain.rel = 'noopener noreferrer'
    receipt.append(onchain)
  }
  if (attempted) receipt.append(node('p','','The first post reverted at block ' + last.receipt.failedAttempts[0].l1Block +
    ' after a price change. The same signed swap settled on retry.'))
  const link = node('a','text','Inspect batch ' + last.batch)
  link.href = (network === 'chiado' ? '#chiado/activity/' : '#activity/') + last.batch
  receipt.append(link)
}

function render() {
  press('[data-account]', 'account', account)
  const browser = network === 'browser'
  show($('#reset-session'), browser)
  show($('#wallet-tools'), !browser)
  show($('#wallet-info'), !browser && !readOnly())
  show($('#wallet'), !readOnly())
  show($('#check-pending'), pending())
  if (!browser) {
    $('#wallet').textContent = live.wallet ? 'Disconnect ' + short(live.wallet) : 'Connect wallet'
    const info = $('#wallet-info')
    if (!info.childNodes.length) {
      const external = (label,url) => {
        const link = node('a','text',label)
        link.href = url
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        return link
      }
      info.append('Rollup ' + deployment.rollupId + ' · ')
      const gateway = 'Gateway ' + short(deployment.gateway)
      if (deployment.localTest) info.append(gateway)
      else info.append(external(gateway,'https://gnosis-chiado.blockscout.com/address/' + deployment.gateway),
        ' · ',external('Get test xDAI for gas','https://faucet.gnosischain.com/?chain=chiado'))
      info.append(document.createElement('br'),'Your L2 key stays in this browser. Clearing site data removes access to that account. Your wallet controls the separate L1 contract account.')
    }
  }
  show($('#stale-option'), browser && account === 'user')
  if (!browser || account !== 'user') $('#stale').checked = false
  $('#session-description').textContent = browser
    ? 'Browser sandbox · Try either account with test tokens. Reloading resets this session.'
    : readOnly() ? 'Chiado · View live quotes and activity. Switch to Browser for practice swaps.'
    : (deployment.localTest ? 'Local Anvil · Disposable accounts only.' :
      'Gnosis Chiado · Approve each post in your wallet. Transactions use test xDAI for gas.')
  for (const el of $$('[data-account], #stale, #amount, #reset-session, #network, #wallet, #refresh'))
    el.disabled = busy || pending()
  $('#check-pending').disabled = busy
  for (const el of $$('.max, #faucet')) el.disabled = busy || !state || !active() || pending() || readOnly()
  if (state && active()) {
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
    $('#account-id').textContent = readOnly() ? 'Read-only' : state ? 'Wallet disconnected' : 'Loading account…'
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

function progress(text,hash) {
  $('#progress').textContent = text
  if (hash) {
    const link = node('a','text',' ' + short(hash))
    if (!deployment.localTest) {
      link.href = 'https://gnosis-chiado.blockscout.com/tx/' + hash
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
    }
    $('#progress').append(link)
  }
}

async function perform(action, n) {
  if (busy) return
  const browser = network === 'browser'
  const reading = ['start','connect','refresh','disconnect'].includes(action)
  if (pending() && !reading) ({action,n} = live.pendingAction)
  busy = true
  last = null
  operation = reading ? null : action
  show($('#failure'),false)
  $('#network').dataset.state = 'loading'
  progress(reading ? (action === 'connect' ? 'Connect your wallet to continue.' : 'Loading rollup state…') : 'Building and checking the batch…')
  render()
  try {
    let data
    if (browser) {
      data = await sandbox({action, amount:n?.toString()})
      const batches = reading ? data.batches : [...state.batches,...data.batches]
      if (data.receipt?.failedAttempts) batches.at(-1).failedAttempts = data.receipt.failedAttempts
      state = browserState = {...data,batches}
    } else {
      if (action === 'disconnect') { live.disconnect(); state = null }
      data = action === 'connect' ? await live.connect() : reading ? await live.refresh() : await live.post(action,n,progress)
      state = data
    }
    if (!reading) {
      const index = data.index ?? state.batches.length - 1
      const latest = state.batches[index]
      const calls = latest.entries.flatMap(e => e.steps.map(s => s.call))
      const deposit = ['deposit','fund'].includes(action)
      const added = deposit ? n : BigInt(action === 'demo' ? calls[2].args[2] : calls[2].result)
      last = {action,batch:index+1,block:latest.block,receipt:data.receipt,paid:n,added,calls}
      progress((deposit ? 'Deposit' : 'Swap') + ' settled. Balances updated.')
    } else if (pending()) {
      account = ['fund','demo'].includes(live.pendingAction.action) ? 'demo' : 'user'
      progress('A prior transaction needs a receipt check. This will not send another transaction.', live.pending)
    } else progress('')
    $('#network').dataset.state = 'ready'
    if (page === 'activity') explorer(state,false,selectedBatch)
  } catch (error) {
    progress(textError(error),pending() ? live.pending : null)
    if (!state || page === 'activity') failure(error)
    else $('#network').dataset.state = 'ready'
  } finally {
    busy = false
    operation = null
    render()
    if (live && network === 'browser' && location.hash.split('/')[0] === '#chiado') navigate()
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
  if (!active()) return perform('connect')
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
if (live) {
  show($('.try-live'),true)
  $('.try-live').textContent = 'Use ' + liveName + ' · Rollup ' + deployment.rollupId
  show($('[data-network=chiado]'), true)
  $('#live-description').textContent = 'Rollup ' + deployment.rollupId +
    ' · Inspect live batches. When signing is enabled, your wallet pays the test gas.'
  if (deployment.localTest) $('#chiado-name').textContent = 'Local Anvil'
  // Switch back to a read-only view if the extension changes the active account or chain.
  const invalidate = async () => {
    if (busy || network !== 'chiado' || !live.wallet) return
    if ($('#fund').open) $('#fund').close()
    await perform('disconnect')
    if (!live.wallet && state) progress('Wallet changed. Connect again to use the selected account.')
  }
  window.ethereum?.on?.('accountsChanged',accounts => {
    if (accounts?.[0]?.toLowerCase() !== live.wallet?.toLowerCase()) invalidate()
  })
  window.ethereum?.on?.('chainChanged',chain => { if (Number(chain) !== 10200) invalidate() })
  window.ethereum?.on?.('disconnect',invalidate)
}
$('#wallet').onclick = () => perform(live.wallet ? 'disconnect' : 'connect')
$('#refresh').onclick = () => perform('refresh')
$('#check-pending').onclick = () => perform('resume')
for (const el of $$('[data-network]')) el.onclick = async () => {
  $('#networks').close()
  if (el.dataset.network === network || busy || pending()) return
  network = el.dataset.network
  if (network === 'browser') live.disconnect()
  state = network === 'browser' ? browserState : null
  $('#network-name').textContent = network === 'browser' ? 'Browser' : liveName
  $('#network').dataset.state = 'ready'
  $('#stale').checked = false
  account = 'user'
  preview()
  const target = page === 'activity' ? '#activity' : '#swap'
  if (location.hash !== target) location.hash = target
  else await navigate()
}
$('#retry').onclick = () => {
  if (page === 'example') return navigate()
  if (!state && network === 'browser') { worker?.terminate(); worker = null }
  perform('start')
}
setupArchitecture()
window.addEventListener('hashchange', navigate)
navigate()
