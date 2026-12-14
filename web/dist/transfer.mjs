import {$, $$, amount, format, press, show, unit} from './ui.mjs'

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

export function setupTransfer(live, getState, submit) {
  const dialog = $('#send')
  const form = $('#send-form')
  const input = $('#send-amount')
  const recipient = $('#send-to')
  const error = $('#send-error')
  let token, reviewed
  const balance = () => getState().user[token.toLowerCase()]

  function choose(symbol) {
    token = symbol
    press('[data-token]','token',symbol)
    $('#send-balance').textContent = 'Available ' + format(balance(),18) + ' ' + token
    error.textContent = ''
  }
  function edit() {
    reviewed = null
    $('#send-title').textContent = 'Send on L2'
    show(form,true)
    show($('#send-review'),false)
    if (dialog.open) recipient.focus()
  }
  $('#send-tokens').onclick = () => {
    form.reset()
    edit()
    choose(BigInt(getState().user.a) ? 'A' : BigInt(getState().user.b) ? 'B' : 'A')
    dialog.showModal()
    recipient.focus()
  }
  for (const button of $$('[data-token]')) button.onclick = () => choose(button.dataset.token)
  $('#send-max').onclick = () => {
    const max = 1_000_000n * unit
    input.value = format(BigInt(balance()) > max ? max : balance(),18)
    error.textContent = ''
  }
  form.oninput = () => { error.textContent = '' }
  form.onsubmit = async event => {
    event.preventDefault()
    const review = $('#review-transfer')
    if (review.disabled) return
    review.disabled = true
    try {
      const intent = await live.reviewTransfer(amount(input.value),token,recipient.value.trim())
      if (!dialog.open || intent.token !== token || intent.amount !== String(amount(input.value)) ||
          intent.to.toLowerCase() !== recipient.value.trim().toLowerCase()) return
      reviewed = intent
      $('#send-title').textContent = 'Review transfer'
      $('#send-total').textContent = format(intent.amount,18) + ' ' + intent.token
      $('#send-from').textContent = intent.user
      $('#send-recipient').textContent = intent.to
      show(form,false)
      show($('#send-review'),true)
      $('#send-title').focus({preventScroll:true})
      dialog.scrollTop = 0
    } catch (e) {
      error.textContent = e.message
    } finally { review.disabled = false }
  }
  $('#edit-transfer').onclick = edit
  $('#confirm-transfer').onclick = () => {
    if (!reviewed || !dialog.open) return
    const intent = reviewed
    reviewed = null
    dialog.close()
    submit(intent)
  }
  dialog.onclose = () => {
    reviewed = null
    form.reset()
    for (const el of $$('#send-total, #send-from, #send-recipient, #send-balance')) el.textContent = ''
  }
}
