import {$, $$, amount, format, node, press, show, unit} from './ui.mjs'

// Use the verified replay for the receipt, including after a tab reload.
export function transferOf(batch, history) {
  const [entry] = batch.entries
  if (entry?.kind === 'deferred' && [1,8].includes(batch.entries.length)) {
    const calls = batch.entries.map(e => e.steps[0]?.call)
    if (!batch.entries.every(e=>e.effective && e.success && e.consumer === batch.post)) return
    const pair = calls.length === 8
    const send = i=>!pair || i===3 || i===4
    if (!calls.every((c,i)=>c?.method === (send(i) ? 'transfer(address,address,uint256)' : 'balanceOf(address,address)')
        && c.source===calls[0].source && c.target===calls[0].target && c.args[0]===calls[0].args[0])) return
    const token = history.inventory.find(row => row.token.toLowerCase()===calls[0].args[0].toLowerCase())
    if (!token) return
    const label = n=>format(n,18)+' '+token.symbol
    const payouts = calls.filter((_,i)=>send(i)).map(c=>({to:c.args[1],amount:label(c.args[2])}))
    const total = calls.filter((_,i)=>send(i)).reduce((n,c)=>n+BigInt(c.args[2]),0n)
    return {from:calls[0].source,to:payouts[0].to,amount:label(total),payouts,calls,
      balances:calls.map((c,i)=>label(send(i) ? c.args[2] : c.result)),pair}
  }
  if (batch.entries.length !== 1 || entry.kind !== 'immediate' || entry.steps.length !== 1 ||
      !entry.success || !entry.effective) return
  const [step] = entry.steps
  if (step.op !== 'Transfer') return
  const token = history.inventory.find(row => row.token.toLowerCase() === step.token.toLowerCase())
  if (!token) return
  return {from:entry.sender,to:step.to,amount:format(step.amount,18) + ' ' + token.symbol}
}

export function setupTransfer(live, {connect, submit, preview}) {
  const dialog = $('#send')
  const form = $('#send-form')
  const input = $('#send-amount')
  const recipient = $('#send-to')
  const review = $('#review-transfer')
  const error = $('#send-error')
  const second = $('#send-second')
  const type = $('#send-type')
  const secondType = $('#second-type')
  const mine = $('#send-mine')
  let token = 'A', user, reviewed, checking = false, locked = false, from = 'user', pair = false, other
  const balance = () => BigInt(user[token.toLowerCase()])

  function showBalance() {
    const label = $('#send-balance')
    label.textContent = user ? 'Balance ' + format(balance()) + ' ' + token : 'Balance —'
    label.title = user ? format(balance(),18) + ' ' + token : ''
    $('#send-max').disabled = locked || !user || !balance()
    if (other) mine.textContent = (from === 'user' ? 'My Chiado wallet' : 'My browser account') +
      ' · ' + format(other[token.toLowerCase()]) + ' ' + token
  }
  function changed() {
    error.textContent = ''
    preview()
  }
  function reset() {
    reviewed = null
    if (dialog.open) dialog.close()
    form.reset()
    error.textContent = ''
  }
  function render({owner, source, multi, opposite, payments, busy, pending, readOnly, ready, keyProblem}) {
    // A disconnected visitor can draft a transfer. Never reuse an earlier sender’s draft.
    if ((user && user.address !== owner?.address) || pair !== multi || from !== source) {
      reset()
      if (user && !owner) {
        token = 'A'
        press('[data-token]','token',token)
      }
    }
    from = source
    pair = multi
    user = owner
    other = opposite
    locked = Boolean(busy || pending || keyProblem)
    for (const el of form.querySelectorAll('input, textarea, select, [data-token], #send-mine')) el.disabled = locked
    for (const el of $$('[data-source]')) el.disabled = busy || pending
    press('[data-source]','source',from)
    show($('#sources'),payments && !pair)
    show($('#second-destination'),pair)
    show($('#pair-intro'),pair)
    show($('#send-max'),!pair)
    show(mine,Boolean(payments && other))
    $('#send-heading').textContent = pair ? 'Top up two accounts' : 'Send on L2'
    $('label[for="send-amount"]').textContent = pair ? 'Target per account' : 'Amount'
    $('label[for="send-to"]').textContent = pair ? 'First recipient' : payments ? 'Recipient' : 'Recipient’s MinEEZ L2 address'
    $('#source-info').textContent = from==='proxy'
      ? 'This balance follows your Chiado wallet across browsers. Your wallet authorizes the transfer.'
      : 'Your browser signs with its local ML-DSA key. Your wallet posts the transfer on Chiado.'
    $('#send-tip').textContent = payments
      ? 'Choose Chiado wallet to credit its proxy on MinEEZ. The tokens stay on L2.'
      : 'Paste the address from the recipient’s MinEEZ account.'
    showBalance()
    review.disabled = locked || checking || !ready || readOnly
    review.textContent = !ready ? (busy ? 'Loading rollup…' : 'Rollup unavailable') :
      pending ? 'Transaction pending' : busy ? 'Processing…' : readOnly ? 'Sending disabled on this site' :
      keyProblem ? 'Check your L2 key' : !user ? 'Connect wallet' : pair ? 'Review multicall' : 'Review transfer'
    if (dialog.open && (form.hidden || review.disabled || !user)) dialog.close()
  }
  for (const button of $$('[data-token]')) button.onclick = () => {
    token = button.dataset.token
    press('[data-token]','token',token)
    showBalance()
    changed()
  }
  $('#send-max').onclick = () => {
    const max = 1_000_000n * unit
    input.value = format(balance() > max ? max : balance(),18)
    changed()
  }
  mine.onclick = () => {
    type.value = from === 'user' ? 'wallet' : 'l2'
    recipient.value = from === 'user' ? live.wallet : other.address
    changed()
  }
  form.oninput = changed
  form.onsubmit = async event => {
    event.preventDefault()
    if (form.hidden || review.disabled || checking) return
    if (!user) return connect()
    checking = true
    review.disabled = true
    try {
      const request = () => [from,pair,token,input.value,recipient.value,type.value,second.value,secondType.value]
      const draft = request()
      const intent = await live.reviewTransfer(amount(input.value),token,recipient.value.trim(),{
        from,wallet:type.value==='wallet',...(pair && {second:second.value.trim(),secondWallet:secondType.value==='wallet'})
      })
      if (form.hidden || locked || intent.user !== user?.address || intent.token !== token ||
          request().some((value,i)=>value!==draft[i])) return
      reviewed = intent
      const qty = n=>format(n,18)+' '+intent.token
      $('#send-title').textContent = pair ? 'Review multicall' : 'Review transfer'
      $('#send-total').textContent = qty(pair ? intent.maxSpend : intent.amount)
      $('#send-from-label').textContent = from==='proxy' ? 'From your wallet proxy on L2' : 'From your browser on L2'
      $('#send-from').textContent = intent.user
      $('#send-recipient-label').textContent = pair ? 'First payment · '+qty(intent.firstAmount) :
        intent.owner ? 'To this wallet proxy on L2' : 'To the recipient’s L2 account'
      $('#send-recipient').textContent = intent.to
      const add = (name,value) => {
        if (value) $('#send-review dl').append(node('dt','extra',name),node('dd','extra',value))
      }
      add('Controlled by Chiado wallet',intent.owner)
      if (pair) {
        add('Second payment · '+qty(intent.secondAmount),intent.second)
        add('Controlled by Chiado wallet',intent.secondOwner)
        add('Target balance for each',qty(intent.amount))
      }
      $('#send-check').textContent = pair
        ? 'Maximum total debit is '+qty(intent.maxSpend)+'. All eight calls must succeed in one transaction.'
        : 'Check the full address. Tokens stay on L2. There is no pool fee or token approval.'
      $('#send-method').textContent = 'Your wallet pays Chiado gas and sends 0 xDAI. ' + (from==='proxy'
        ? 'The router calls '+ (pair ? 'topUpPair' : 'pay') +' through your wallet proxy.'
        : 'The gateway calls this method postSwap even for a direct transfer.')
      $('#send-authorization').textContent = from==='proxy'
        ? 'Your Chiado wallet authorizes this spend from its L2 balance. No ML-DSA signature is needed.'
        : 'Signing sends the ML-DSA transfer to the attester before the wallet prompt. Declining that prompt cannot revoke the L2 signature.'
      $('#confirm-transfer').textContent = from==='proxy' ? 'Approve in wallet' : 'Sign & send'
      dialog.showModal()
      $('#send-title').focus({preventScroll:true})
      dialog.scrollTop = 0
    } catch (e) {
      error.textContent = e.message
    } finally {
      checking = false
      review.disabled = locked
    }
  }
  $('#edit-transfer').onclick = () => {
    dialog.close()
    recipient.focus()
  }
  $('#confirm-transfer').onclick = () => {
    if (!reviewed || !dialog.open || locked || form.hidden) return
    const intent = reviewed
    reset()
    submit(intent)
  }
  dialog.onclose = () => {
    reviewed = null
    for (const el of $$('#send-review .extra')) el.remove()
    for (const el of $$('#send-total, #send-from, #send-recipient')) el.textContent = ''
  }
  return {render}
}
