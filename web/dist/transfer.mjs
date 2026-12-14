import {format} from './ui.mjs'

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
