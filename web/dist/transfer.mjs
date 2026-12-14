import {$, $$, amount, format, press, unit} from './ui.mjs'

// Use the verified replay for the receipt, including after a tab reload.
export function transferOf(batch, history) {
  const [entry] = batch.entries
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
  let token = 'A', user, reviewed, checking = false, locked = false
  const balance = () => BigInt(user[token.toLowerCase()])

  function showBalance() {
    const label = $('#send-balance')
    label.textContent = user ? 'Balance ' + format(balance()) + ' ' + token : 'Balance —'
    label.title = user ? format(balance(),18) + ' ' + token : ''
    $('#send-max').disabled = locked || !user || !balance()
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
  function render({owner, busy, pending, readOnly, ready, keyProblem}) {
    // A disconnected visitor can draft a transfer. Never reuse an earlier sender’s draft.
    if (user && user.address !== owner?.address) {
      reset()
      token = 'A'
      press('[data-token]','token',token)
    }
    user = owner
    locked = Boolean(busy || pending || keyProblem)
    for (const el of form.querySelectorAll('input, textarea, [data-token]')) el.disabled = locked
    showBalance()
    review.disabled = locked || checking || !ready || readOnly
    review.textContent = !ready ? (busy ? 'Loading rollup…' : 'Rollup unavailable') :
      pending ? 'Transaction pending' : busy ? 'Processing…' : readOnly ? 'Sending disabled on this site' :
      keyProblem ? 'Check your L2 key' : !user ? 'Connect wallet' : 'Review transfer'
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
  form.oninput = changed
  form.onsubmit = async event => {
    event.preventDefault()
    if (form.hidden || review.disabled || checking) return
    if (!user) return connect()
    checking = true
    review.disabled = true
    try {
      const intent = await live.reviewTransfer(amount(input.value),token,recipient.value.trim())
      if (form.hidden || locked || intent.user !== user?.address || intent.token !== token ||
          intent.amount !== String(amount(input.value)) ||
          intent.to.toLowerCase() !== recipient.value.trim().toLowerCase()) return
      reviewed = intent
      $('#send-total').textContent = format(intent.amount,18) + ' ' + intent.token
      $('#send-from').textContent = intent.user
      $('#send-recipient').textContent = intent.to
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
    for (const el of $$('#send-total, #send-from, #send-recipient')) el.textContent = ''
  }
  return {render}
}
