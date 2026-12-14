import {$, $$, node, format, numbered, short} from './ui.mjs'
import {receipts} from './guides.mjs'
import deployment from './deployment.mjs'

// The narrative belongs only to these five public transactions. Read every
// amount, address, return value and root from the browser's settled replay.
const examples={
  native:{
    title:'An L2 key signed a transfer',
    rule:'MinEEZ checked the ML-DSA signature, transaction number and funds. The recipient was a wallet proxy. The tokens stayed on L2 and a publisher paid Chiado gas.',
    result:'The sender’s next number (nonce) advanced once. The new owner needs a Chiado wallet call to spend.'
  },
  pay:{
    title:'A Chiado wallet paid from its proxy',
    rule:'The wallet called the payment router on Chiado. MinEEZ debited the proxy’s L2 balance and credited the recipient. No tokens left the vault.',
    result:'Only the two balances changed. This call came from Chiado, so it used no L2 signing nonce.'
  },
  send:{
    title:'A deposit created an L2 balance',
    rule:'The vault locked the tokens on Chiado. Solidity read the new balance and sent it all to the ML-DSA account.',
    result:'This earlier run used a single-use account. It started and ended empty. Only the deposit increased supply.'
  },
  check:{
    title:'Solidity checked two balances',
    rule:'The proxy held too little, so the function checked the ML-DSA account next. Both reads returned a value to Solidity in the same Chiado transaction.',
    result:'A new batch recorded both reads. Neither read wrote to the ledger.'
  },
  withdraw:{
    title:'A deposit was withdrawn in full',
    rule:'The vault locked the tokens, then released them on Chiado after the L2 balance was burned.',
    result:'Supply returned to its starting value. The ledger now records an explicit zero for the new account, which changes the state root.'
  }
}

export function transitionCase(hash){
  return Object.keys(examples).find(name=>receipts[name]===hash)
}

function link(text,href){
  const a=node('a','text',text)
  a.href=href
  return a
}

function trace(name,batch,inventory){
  const entries=batch.entries
  const steps=entries.flatMap(e=>e.steps)
  const first=steps[0]
  const token=first.call?.args[0] ?? first.token
  const symbol=inventory.find(t=>t.token===token)?.symbol || short(token)
  const amount=n=>format(n,18)+' '+symbol
  const balance=address=>batch.balances.find(b=>b.address===address && b.token===token)
  const supply=batch.supply.find(t=>t.token===token)
  const rows=[]
  function asset(label,item){
    rows.push([label,amount(item.before),amount(item.settled),item.address])
  }
  if(name==='native'){
    const {sender,nonce}=entries[0]
    asset('ML-DSA account',balance(sender))
    asset('Wallet proxy',balance(first.to))
    // A settled native transaction consumes its signed nonce exactly once.
    rows.push(['Sender nonce',String(nonce),String(BigInt(nonce)+1n)])
  }else if(name==='pay'){
    asset('Wallet proxy',balance(first.call.source))
    asset('Recipient',balance(first.call.args[1]))
  }else if(name==='check'){
    asset('Wallet proxy',balance(first.call.args[1]))
    asset('ML-DSA account',balance(steps[1].call.args[1]))
  }else{
    asset('Run account',balance(first.call.args[1]))
    if(name==='send') asset('ML-DSA account',balance(steps[2].call.args[1]))
  }
  asset('L2 supply',supply)
  const actions=steps.map(({call,amount:value})=>{
    if(!call) return 'Transfer '+amount(value)+' on L2'
    const method=call.method.split('(')[0]
    if(method==='balanceOf') return 'Read balance → '+amount(call.result)
    const verb={mint:'Credit',transfer:'Transfer',burn:'Burn'}[method]
    return verb+' '+amount(call.args[2])
  })
  return {rows,actions}
}

function comparison(rows){
  const table=node('table')
  table.setAttribute('aria-label','L2 state before and after the batch')
  const header=table.createTHead().insertRow()
  for(const heading of ['L2 state','Before','After']){
    const th=node('th','',heading)
    th.scope='col'
    header.append(th)
  }
  const body=table.createTBody()
  for(const [label,before,after,address] of rows){
    const tr=body.insertRow(),th=node('th')
    th.scope='row'
    if(address){
      const a=link(label,'#explorer/address/'+address)
      a.title='View '+address+' in Explorer'
      th.append(a)
    }else th.textContent=label
    tr.append(th,node('td','',before),node('td',before===after?'':'good',after))
  }
  return table
}

export function renderSTF(state,id,failed){
  const name=Object.hasOwn(examples,id)?id:'native'
  for(const a of $$('#stf-choices a')){
    if(a.hash==='#stf/'+name) a.setAttribute('aria-current','page')
    else a.removeAttribute('aria-current')
  }
  const box=$('#stf-example')
  const hash=receipts[name]
  const batch=state?.batches.find(b=>b.post===hash)
  const {title,rule,result}=examples[name]
  const intro=node('div','stf-rule')
  intro.append(node('h3','',title),node('p','',rule))
  const traceLink=link('View on Blockscout ↗','https://gnosis-chiado.blockscout.com/tx/'+hash)
  traceLink.target='_blank'
  traceLink.rel='noopener noreferrer'
  if(!batch || !batch.entries.every(e=>e.effective && e.success)){
    const info=node('div','stf-unavailable')
    const message=deployment.localTest?'This local network has no Chiado history.':
      failed?'Couldn’t load the Chiado replay.':state?'This transaction is missing from the settled replay.':
      'Replaying the Chiado batch in your browser…'
    info.append(node('p','',message),traceLink)
    if(failed){
      const again=node('button','text','Retry replay')
      again.onclick=()=>$('#retry').click()
      info.append(again)
    }
    box.replaceChildren(intro,info)
    return
  }
  const {actions,rows}=trace(name,batch,state.inventory)
  const list=node('ol')
  for(const action of actions) list.append(node('li','',action))
  intro.append(list)
  const values=node('div','stf-values')
  const changed=batch.preRoot!==batch.settledRoot
  const root=node('div','stf-root')
  const hashes=node('code','',short(batch.preRoot)+(changed?' → '+short(batch.settledRoot):''))
  hashes.title=batch.preRoot+(changed?' → '+batch.settledRoot:'')
  root.append(node('strong','',changed?'State root changed':'State root unchanged'),hashes)
  values.append(comparison(rows),root,node('p','',result))
  const links=node('div','stf-links')
  links.append(node('span','','Chiado block '+numbered(batch.block)),traceLink,
    link('Inspect in Explorer →','#explorer/'+hash))
  box.replaceChildren(intro,values,links)
}
