import {$, $$, amount, unit, quote, format, numbered, short, show, node, icon, press, copyButton} from './ui.mjs'
import {routes, setupArchitecture} from './architecture.mjs'
import {explorer, loadingExplorer} from './explorer.mjs'
import {networkSession} from './wallet.mjs'
import {setupTransfer, transferOf} from './transfer.mjs'
import {setupBuilder} from './builder.mjs'
import {setupLayers} from './layers.mjs'
import deployment from './deployment.mjs'

const payments = Boolean(deployment.payments)
for (const el of $$('.has-payments')) show(el,payments)
for (const el of $$('.has-builder')) show(el,Boolean(deployment.functions))
const special = () => page==='builder' || page==='layers'
const pages = {layers:$('#swap'),...(deployment.functions && {builder:$('#swap')}),swap:$('#swap'), transfer:$('#swap'), ...(payments && {multicall:$('#swap')}), activity:$('#activity')}
let page, account = 'user', source = 'user', state, last, operation, busy = false, selectedBatch
const live = networkSession(deployment, run)
const active = () => Boolean(live.wallet && state?.user)
const isTransfer = () => page === 'transfer' || page === 'multicall'
const visibleAccount = () => page === 'multicall' ? 'proxy' : page === 'transfer' ? source : account
const isDeposit = kind => ['deposit','fund','proxyFund'].includes(kind)
const keyProblem = () => active() && visibleAccount() === 'user' && live.keyProblem()
const readOnly = () => state?.readOnly
const pending = () => Boolean(live.pending)
const textError = e => e.code === 4001 ? 'Wallet request declined.' : (e.message || 'Please try again.').slice(0,240)

// The worker replays Chiado events, builds the L2 batch and verifies the attestation.
let worker, sequence = 0
const waiting = new Map()
function run(command) {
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
      for (const job of waiting.values()) job.reject(new Error('The rollup worker stopped. Reload the page to retry.'))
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
  // Keep old Chiado bookmarks working. Every route uses the same deployment.
  const parts = location.hash.slice(1).split('/')
  if (parts[0] === 'chiado') {
    parts.shift()
    if (!parts[0]) parts[0] = 'swap'
  }
  const [route, number] = parts
  selectedBatch = /^0x[0-9a-f]{64}$/i.test(number) ? number.toLowerCase() : Number(number)
  const previous = page
  page = Object.hasOwn(pages,route) || route === 'architecture' ? route : 'overview'
  if (previous !== page) {
    for (const dialog of $$('dialog[open]')) dialog.close()
    if (!busy && !pending() && (isTransfer() || ['transfer','multicall'].includes(previous))) preview()
  }
  for (const section of [$('#home'),$('#swap'),$('#activity')]) show(section,section === (pages[page] || $('#home')))
  current('nav a, .app-actions a', page)
  document.title = 'MinEEZ · ' + ({builder:'Solidity builder',layers:'Move between layers',swap:'Swap',transfer:'Transfer',multicall:'Multicall',activity:'Activity',architecture:'Architecture',overview:'Synchronous rollup'})[page]
  const inApp = page === 'swap' || isTransfer() || special()
  $('#open-app').href = inApp ? '#activity' : '#swap'
  $('#open-app').textContent = inApp ? 'Batches' : 'Open dApp'
  if (page === 'architecture') $('#architecture').scrollIntoView()
  else if (route !== 'content') window.scrollTo(0,0)
  show($('#failure'), false)
  if (!pages[page]) return
  if (page === 'activity') {
    if (state) explorer(state,selectedBatch,run)
    else loadingExplorer()
  } else render()
  if (!state && !busy) await perform('start')
}

function updateQuote() {
  $('#receive-label').textContent = last ? 'Next quote' : 'You receive'
  const n = amount($('#amount').value)
  const balance = state && active() ? BigInt(state[account].a) : 0n
  const calculated = state && n && n <= unit * 1_000_000n ? quote(n,state.pool) : 0n
  const min = calculated * 99n / 100n
  const issue = !state || !active() ? '' : !n || n > unit * 1_000_000n ? 'Enter a positive amount up to 1,000,000 A with at most 18 decimals.'
    : n > balance ? 'Insufficient A. Add test tokens or reduce the amount.'
    : !calculated ? 'This amount would yield zero B. Increase the amount.' : ''
  $('#quote').textContent = calculated ? format(calculated) : '—'
  $('#quote').classList.toggle('long-quote',$('#quote').textContent.length > 9)
  $('#quote').title = calculated ? format(calculated,18) : ''
  $('#fee').textContent = n ? format(n * 3n / 1000n) + ' A' : '—'
  $('#min-out').textContent = calculated ? format(min) + ' B' : '—'
  $('#min-out').title = calculated ? format(min,18) : ''
  const user = account === 'user'
  show($('#signing-notice'),user && active() && !readOnly() && !pending())
  $('#authorization-summary').textContent = user
    ? 'Your browser signs the swap locally with ML-DSA-44. The test attester checks and signs the batch.'
    : 'Your L1 contract uses its own balance. The test attester signs the batch. No ML-DSA signature is needed.'
  $('#allowances').textContent = calculated
    ? (user ? 'Your L2 proxy' : 'Your contract') + ' approves exactly ' + format(n,18) +
      ' A for the pool and ' + format(calculated,18) + ' B for the vault. The pool minimum is ' +
      format(min,18) + ' B. Your wallet grants no token allowances.'
    : ''
  $('#wallet-call').textContent = 'Your Ethereum wallet signs ' + (user ? 'postSwap' : 'postAndSwap') +
    ' on the Chiado gateway for 0 xDAI plus gas. A changed quote can still cause a revert.'
  $('#gateway-address').textContent = deployment.gateway
  $('#validation').textContent = issue
  $('#amount').setAttribute('aria-invalid', String(Boolean(issue)))
  $('#submit-swap').disabled = Boolean(busy || issue || !state || pending() || readOnly() || keyProblem())
  $('#submit-swap').textContent = busy ? (state ? 'Processing…' : 'Loading rollup…') : !state ? 'Rollup unavailable' :
    pending() ? 'Transaction pending' : readOnly() ? 'Chiado is read-only' : !active() ? 'Connect wallet' :
    keyProblem() ? 'Check your L2 key' : 'Swap A for B'
}

function preview() {
  last = null
  $('#last-result').replaceChildren()
  $('#progress').textContent = ''
  trace()
}

// Only the transaction identifier is a bookmark. All amounts and call results
// come from the browser's verified replay, even on a read-only installation.
const chiadoExample = '0x53d3224d8c6dc0419a2d6dc456c3c1ab274b2aa9618b19ef013550bd0ff0eb6e'
function example(enabled) {
  const section = $('#example')
  const batch = enabled && state && !state.localTest &&
    state.batches.find(b=>b.post===chiadoExample && b.poster===deployment.payments.toLowerCase())
  const transfer = batch && transferOf(batch,state)
  show(section,transfer?.pair)
  if (!transfer?.pair) return
  const values = transfer.balances
  const row = (label,before,change,after) => {
    const tr = node('tr')
    const account = node('th','',label)
    account.scope = 'row'
    tr.append(account,node('td','',before),node('td',change.startsWith('+') ? 'good' : '',change),node('td','',after))
    return tr
  }
  $('#example tbody').replaceChildren(
    row('Wallet proxy',values[0],'−'+transfer.amount,values[7]),
    row('Recipient 1',values[1],'+'+values[3],values[5]),
    row('Recipient 2',values[2],'+'+values[4],values[6]))
  $('#example-inspect').href = '#activity/'+batch.post
  const link = $('#example-block')
  link.textContent = 'Block '+numbered(batch.block)+' ↗'
  link.href = 'https://gnosis-chiado.blockscout.com/tx/'+batch.post
  link.title = 'View the transaction on Chiado Blockscout'
}

function trace() {
  const running = operation || pending()
  const action = operation || live.pendingAction?.action || last?.action
  const deposit = isDeposit(action)
  const pair = action === 'topup' || (!action && page === 'multicall')
  const pay = action === 'pay' || (!action && page === 'transfer' && source === 'proxy')
  const transfer = pay || pair || action === 'transfer' || (!action && page === 'transfer')
  const settled = last && !running
  example(page==='multicall' && !settled && !running)
  $('#trace-title').textContent = pair ? (settled ? 'Multicall receipt' : 'Eight calls from L1') :
    transfer ? (settled ? 'Transfer receipt' : 'Transfer path') :
    settled ? (deposit ? 'Deposit receipt' : 'Swap receipt') : deposit ? 'Deposit path' : 'Transaction path'
  const tag = $('#trace-status')
  tag.className = settled ? 'tag good' : 'tag'
  tag.textContent = settled ? 'Settled' : running ? 'Pending' : 'Preview'
  $('#trace-description').textContent = settled
    ? (transfer ? last.transfer.amount + ' sent' : deposit ? format(last.added,18) + ' A deposited' :
        format(last.paid,18) + ' A swapped for ' + format(last.added,18) + ' B') +
      ' in block ' + numbered(last.block) + '.'
    : pair ? 'The Chiado contract uses the balances returned by EEZ to decide both payments. If any check fails, the whole transaction reverts.'
    : pay ? 'One Chiado transaction spends from your proxy’s L2 balance. Your browser key is not needed.'
    : transfer ? 'Send test A or B directly between MinEEZ accounts. No swap, pool fee or token approval is involved.'
    : deposit ? 'The faucet supplies test A to the vault. Your selected account receives the same amount on L2.'
    : account === 'user'
      ? 'Your browser signs five calls with ML-DSA-44. Your wallet posts the batch and pays Chiado gas.'
      : 'The L1 contract uses its own L2 balance. It consumes four prepared calls in a single transaction.'
  const steps = pair ? [
    ['read','Read three balances','','','','','Get the proxy balance and both recipient balances from the L2 ledger.'],
    ['ledger','Pay two shortfalls','','','','','Subtract each balance from the target. Check the combined cost against your cap and transfer twice.'],
    ['approve','Check three balances','','','','','Read both recipients and the proxy again. Verify both targets and the exact debit.']
  ] : pay ? [
    ['approve','Authorize on Chiado','','','','','Your wallet calls the payment router. The router selects your proxy.'],
    ['read','Post the batch','','','','','EEZ verifies the attestation and prepares the ledger call.'],
    ['ledger','Transfer on L2','','','','','Your proxy calls the L2 ledger and checks that the transfer succeeded.']
  ] : transfer ? [
    ['approve','Sign on L2','','','','','The browser signs the token, amount, recipient and nonce.'],
    ['read','Post on Chiado','','','','','The attester checks the transfer. Your wallet pays the gas.'],
    ['ledger','Update balances','','','','','The L2 ledger debits the sender and credits the recipient.']
  ] : deposit ? [['mint','Mint A','','','','','The L1 faucet issues test tokens.'],
    ['vault','Deposit A','','','','','The vault holds the tokens as backing.'],
    ['ledger','Credit A','','','','','The L2 ledger records the new balance.']] : routes[account]
  const actual = settled && last.transfer?.calls
  const displayed = actual ? actual.map((call,i) => {
    const names = ['Proxy before','First balance','Second balance','First transfer','Second transfer','First after','Second after','Proxy after']
    const method = call.method.split('(')[0]
    return ['done',pair ? (i+1) + '. ' + names[i] : 'L2 transfer', '', '', '', '',
      method + '() · ' + last.transfer.balances[i] + ' · EEZ log ' + last.logs[i]]
  }) : steps
  $('#trace').replaceChildren(...displayed.map(([symbol,name,,,,,desc], i) => {
    const li = node('li',settled ? 'done' : '')
    const pic = node('span','icon')
    pic.append(icon(settled ? 'done' : symbol,20))
    const text = node('div')
    const result = settled && last.calls?.[i]?.method?.split('(')[0]
    text.append(node('b','',name),node('span','',result ? result + '() · ' + desc : desc))
    li.append(pic,text)
    return li
  }))
  const receipt = $('#last-result')
  receipt.replaceChildren()
  if (!settled) return
  if (transfer) {
    for (const payout of last.transfer.payouts || [last.transfer]) {
      receipt.append(node('b','',pair ? payout.amount + ' to' : 'Recipient on L2'),node('code','recipient-id',payout.to))
    }
  }
  const row = node('div','row')
  row.append('Transaction',copyButton(node('button','hash-button'),last.receipt.hash,'Transaction hash'))
  receipt.append(row)
  if (!deployment.localTest) {
    const onchain = node('a','text','View transaction on Blockscout')
    onchain.href = 'https://gnosis-chiado.blockscout.com/tx/' + last.receipt.hash
    onchain.target = '_blank'
    onchain.rel = 'noopener noreferrer'
    receipt.append(onchain)
  }
  const link = node('a','text','Inspect batch ' + last.batch)
  link.href = '#activity/' + last.receipt.hash
  receipt.append(link)
}

function identity() {
  const owner = active() && state[visibleAccount()]
  const user = visibleAccount() === 'user'
  const address = owner?.address || ''
  if ($('#account-id').textContent !== address) $('#key-result').textContent = ''
  $('#account-id').textContent = $('#account-id').title = address
  show($('#identity'), Boolean(owner))
  if (!owner) {
    $('#identity-origin').textContent = ''
    $('#copy-address').onclick = null
    $('#copy-address').title = ''
    $('#copy-address').removeAttribute('aria-label')
    return
  }
  $('#identity-title').textContent = user ? 'Your L2 address' :
    visibleAccount()==='proxy' ? 'Your wallet proxy on L2' : 'Your L1 contract address'
  const problem = keyProblem()
  if (problem) {
    $('#key-result').className = 'key-error'
    $('#key-result').textContent = problem
  }
  $('#identity-origin').textContent = user
    ? 'ML-DSA-44 · ' + (problem ? 'Key unavailable' : live.newKey ? 'Created in this session' : 'Saved in this browser')
    : 'Controlled by ' + short(live.wallet)
  copyButton($('#copy-address'),address,user ? 'L2 address' : 'contract address','Copy address')
  show($('#check-key'),user)
  $('#check-key').disabled = busy
}

function render() {
  show($('#workshop'),page==='layers')
  show($('#code-lab'),page==='builder')
  show($('#usual'),!special())
  show($('#open-cross'),page==='transfer' && source==='user')
  const sending = isTransfer()
  const multi = page === 'multicall'
  const sender = multi ? 'proxy' : source
  show($('#trade'),!sending)
  show($('#send-form'),sending)
  show($('#receive-tip'),sending && !multi)
  show($('#multi-tip'),multi)
  transferForm.render({owner:active() ? state[sender] : null, source:sender, multi, payments,
    opposite:active() ? state[sender==='proxy' ? 'user' : 'proxy'] : null, busy, pending:pending(),
    readOnly:readOnly(), ready:Boolean(state), keyProblem:keyProblem()})
  press('[data-account]', 'account', account)
  identity()
  if (special()) show($('#identity'),false)
  builder.render({page,state,busy})
  layers.render({page,state,busy})
  $('#account-note').textContent = visibleAccount() === 'user'
    ? 'Your ML-DSA key stays in this browser for this site. Another browser gets a different L2 account. If you clear site data, your wallet cannot recover the key.'
    : visibleAccount()==='proxy'
      ? 'This L2 balance belongs to your wallet proxy. Reconnect the same Chiado wallet from any browser to use it.'
      : 'This contract has its own L2 balance. The same Ethereum wallet can use it in another browser without an ML-DSA signature.'
  show($('#check-pending'), pending())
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
    const contract = (label,address) => {
      const caption = label+' '+short(address)
      info.append(deployment.localTest ? caption : external(caption,'https://gnosis-chiado.blockscout.com/address/'+address),' · ')
    }
    contract('Gateway',deployment.gateway)
    if (payments) contract('Payment router',deployment.payments)
    if (deployment.functions) contract('Solidity factory',deployment.functions)
    if (deployment.localTest) info.append('Local test')
    else info.append(external('Get test xDAI for gas','https://faucet.gnosischain.com/?chain=chiado'))
    show(info,true)
  }
  $('#session-description').textContent = readOnly()
    ? (sending ? 'This site is read-only. You can check your balance and L2 address. Sending requires the Chiado test attester.' :
      active() ? 'Read-only on Chiado. You can check your key and refresh balances.' :
      'Read-only on Chiado. Connect your wallet to view your L2 address and check the local key.')
    : (deployment.localTest ? 'Local Anvil · Disposable accounts only.' :
      multi ? 'One Chiado transaction makes eight synchronous calls to the MinEEZ ledger.' :
      sending ? 'Tokens stay on L2. Your Ethereum wallet pays the gas on Chiado.' :
        'Gnosis Chiado · Approve each post in your wallet. Transactions use test xDAI for gas.')
  if (page==='builder') $('#session-description').textContent=readOnly() ?
    'Write and compile Solidity in your browser. This host has signing disabled.' :
    'Deploy a function on Chiado that reads and updates MinEEZ in one transaction.'
  if (page==='layers' && !readOnly()) $('#session-description').textContent=
    'Your L2 key controls an ERC-20 balance on Chiado through its EEZ proxy. Your connected wallet only pays gas.'
  for (const el of $$('[data-account], #amount, #wallet, #refresh, #refresh-activity'))
    el.disabled = busy || pending()
  $('#check-pending').disabled = busy
  for (const el of $$('#trade .max, #faucet, #transfer-faucet'))
    el.disabled = Boolean(busy || !state || !active() || pending() || readOnly() || keyProblem())
  if (state && active()) {
    const owner = state[account]
    $('#account-state').textContent = account === 'user' ? 'Your L2 balance' : 'Contract balance'
    for (const key of ['a','b']) {
      const el = $('#balance-' + key)
      el.textContent = format(owner[key])
      el.title = format(owner[key],18)
    }
  } else {
    $('#account-state').textContent = state ? 'Wallet disconnected' : 'Loading account…'
    for (const el of $$('#balance-a,#balance-b')) el.title = ''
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
  // Keep recovery near the address on reload and ongoing progress by the submit button.
  const target = page==='builder' ? $('#function-status') : page==='layers' ? $('#build-status') : !operation && pending() ? $('#identity') : $('#trade').parentElement
  const status = $('#transaction-status')
  if (status.parentElement !== target) target.append(status)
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

async function perform(action, n, transfer) {
  if (busy) return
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
    if (action === 'disconnect') { live.disconnect(); state = null }
    const data = action === 'connect' ? await live.connect() : reading ? await live.refresh() : await live.post(action,n,progress,transfer)
    state = data
    if (!reading) {
      const index = data.index
      const latest = state.batches[index]
      const receipt = {action,batch:index+1,block:latest.block,receipt:data.receipt}
      if (['builder','solidity','release','return'].includes(action)) {
        if (action==='solidity') builder.settled(latest,data,transfer)
        else if (action!=='builder') layers.settled(latest,action)
        progress('Settled in block '+numbered(latest.block)+'.',latest.post)
      } else if (['transfer','pay','topup'].includes(action)) {
        const sent = transferOf(latest,state)
        if (!sent) throw new Error('Expected an L2 transfer. Inspect the batch in Activity.')
        last = {...receipt,transfer:sent,logs:latest.entries.map(e=>e.consumptionLog)}
        progress(sent.pair ? 'Multicall settled. Sent ' + sent.amount + ' across two accounts.' :
          'Transfer settled. Sent ' + sent.amount + '. Refresh the receiving browser to see the balance.')
      } else {
        const calls = latest.entries.flatMap(e => e.steps.map(s => s.call))
        const deposit = isDeposit(action)
        const added = deposit ? n : BigInt(action === 'demo' ? calls[2].args[2] : calls[2].result)
        last = {...receipt,paid:n,added,calls:deposit ? null : calls}
        progress((deposit ? 'Deposit' : 'Swap') + ' settled. Balances updated.')
      }
    } else if (pending()) {
      account = ['fund','demo'].includes(live.pendingAction.action) ? 'demo' : 'user'
      progress('A prior transaction needs a receipt check. This will not send another transaction.', live.pending)
    } else progress('')
    $('#network').dataset.state = 'ready'
    if (page === 'activity') explorer(state,selectedBatch,run)
  } catch (error) {
    progress(textError(error),pending() ? live.pending : null)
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
for (const el of $$('[data-source]')) el.onclick = () => {
  source = el.dataset.source
  preview()
  render()
}
$('#amount').oninput = () => { preview(); updateQuote() }
$('#trade .max').onclick = () => {
  $('#amount').value = format(state[account].a,18)
  preview()
  updateQuote()
}
$('#trade').onsubmit = event => {
  event.preventDefault()
  if ($('#submit-swap').disabled) return
  if (!active()) return perform('connect')
  perform(account === 'demo' ? 'demo' : 'swap',amount($('#amount').value))
}
$('#faucet').onclick = $('#transfer-faucet').onclick = () => {
  $('#fund-validation').textContent = ''
  const source = visibleAccount()
  $('#fund-description').textContent = ({user:'L2 account ',proxy:'Wallet proxy ',demo:'L1 contract '})[source] + state[source].address
  $('#fund-note').textContent = $('#account-note').textContent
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
  perform(({user:'deposit',proxy:'proxyFund',demo:'fund'})[visibleAccount()],n)
}
for (const el of $$('.close,.cancel')) el.onclick = () => el.closest('dialog').close()
const builder=setupBuilder(live,perform)
const layers=setupLayers(live,perform)
const transferForm = setupTransfer(live, {
  connect: () => perform('connect'),
  submit: intent => perform(intent.kind,BigInt(intent.amount),intent),
  preview
})
if (deployment.localTest) $('#network-name').textContent = 'Local Anvil'
// Switch back to a read-only view if the extension changes the active account or chain.
const invalidate = async () => {
  if (busy || !live.wallet) return
  for (const dialog of $$('dialog[open]')) dialog.close()
  await perform('disconnect')
  if (!live.wallet && state) progress('Wallet changed. Connect again to use the selected account.')
}
window.ethereum?.on?.('accountsChanged',accounts => {
  if (accounts?.[0]?.toLowerCase() !== live.wallet?.toLowerCase()) invalidate()
})
window.ethereum?.on?.('chainChanged',chain => { if (Number(chain) !== 10200) invalidate() })
window.ethereum?.on?.('disconnect',invalidate)
$('#wallet').onclick = () => perform(live.wallet ? 'disconnect' : 'connect')
$('#check-key').onclick = async () => {
  const address = $('#account-id').textContent
  const result = $('#key-result')
  $('#check-key').disabled = true
  result.className = ''
  result.textContent = 'Checking your saved ML-DSA key…'
  try {
    const checked = await live.checkKey()
    if (checked !== address || $('#account-id').textContent !== address) return
    result.className = 'good'
    result.textContent = 'Key verified locally. No gas used. Compare this address with the one you saved to confirm it’s the same account.'
  } catch (error) {
    if ($('#account-id').textContent !== address) return
    result.className = 'key-error'
    result.textContent = textError(error)
  } finally { render() }
}
// A second tab or browser settings can clear the saved key while this page is open.
function checkStorage() {
  if (!keyProblem()) return
  for (const dialog of $$('dialog[open]')) dialog.close()
  render()
}
window.addEventListener('storage',checkStorage)
window.addEventListener('focus',checkStorage)
$('#refresh').onclick = $('#refresh-activity').onclick = () => perform('refresh')
$('#check-pending').onclick = () => perform('resume')
$('.skip').onclick = event => {
  event.preventDefault()
  $('#content').focus()
  $('#content').scrollIntoView()
}
$('#retry').onclick = () => {
  if (!state) { worker?.terminate(); worker = null }
  perform('start')
}
setupArchitecture()
window.addEventListener('hashchange', navigate)
navigate()
