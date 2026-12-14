import {$,format,numbered,node,short,show,copyButton} from './ui.mjs'
import {transferOf} from './transfer.mjs'
import {verifiedFunction} from './verification.mjs'
import {fetchReceipt,methods} from './receipt.mjs'
import {guides,receipts,spending,demos} from './guides.mjs'
import {transitionCase} from './stf.mjs'
import deployment from './deployment.mjs'

const same=(a,b)=>a && b && a.toLowerCase()===b.toLowerCase()
const address=s=>/^0x[0-9a-f]{40}$/i.test(s)
const zero='0x'+'0'.repeat(40)
const blockscout='https://gnosis-chiado.blockscout.com/'
const route=b=>'#explorer/'+b.post+(b.previousGatewayLog==null?'':'@'+b.gatewayLog)
const count=(n,label,plural=label+'s')=>n+' '+(n===1?label:plural)
const sig=step=>step?.call?.method?.split('(')[0] || step?.op
const amount=(n,symbol)=>format(n,18)+' '+symbol
const token=(state,t)=>state.inventory.find(row=>same(t,row.token))?.symbol || short(t)
const runAccount=b=>b.functionAccount || b.program
const targetName=b=>['accounts','functions','payments','builder','gateway'].find(key=>same(b.poster,deployment[key]))
const gatewayName=b=>({accounts:'Account factory',functions:'Function factory',payments:'Payment router',builder:'Program factory',gateway:'Gateway'}[targetName(b)] || 'MinEEZ')
const link=(text,href,cls='text')=>{
  const a=node('a',cls,text)
  a.href=href
  if(href.startsWith('https://')){
    a.target='_blank'
    a.rel='noopener noreferrer'
  }
  return a
}
const badge=(label,kind)=>node('span','tag '+kind,label)
function save(data,name){
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
  const a=link('',url)
  a.download=name+'.json'
  a.click()
  setTimeout(()=>URL.revokeObjectURL(url),5000)
}

// Recipient addresses carry no key type. Only identify a key when the
// connected browser or a signature in the verified history establishes it.
function accounts(state){
  const keys=new Set(),proxies=new Set(),accounts=new Set()
  if(state.user) keys.add(state.user.address.toLowerCase())
  if(state.proxy) proxies.add(state.proxy.address.toLowerCase())
  for(const b of state.batches){
    if(b.builderAccount) accounts.add(b.builderAccount.toLowerCase())
    if(b.walletProxy) proxies.add(b.walletProxy.toLowerCase())
    for(const e of b.entries) if(e.sender) keys.add(e.sender.toLowerCase())
  }
  return (addr,b)=>{
    if(!addr) return ''
    if(same(addr,state.account?.address)) return 'Your wallet proxy'
    if(accounts.has(addr.toLowerCase())) return 'Wallet proxy'
    if(same(addr,runAccount(b))) return 'Run account'
    if(same(addr,state.user?.address)) return 'Your ML-DSA account'
    if(same(addr,state.proxy?.address)) return 'Your older wallet proxy'
    if(keys.has(addr.toLowerCase())) return 'ML-DSA account'
    if(proxies.has(addr.toLowerCase())) return 'Wallet proxy'
    if(same(addr,b.wallet)) return 'Chiado wallet'
    if(same(addr,b.vault)) return 'Token vault'
    if(same(addr,b.poster)) return gatewayName(b)
    if(same(addr,deployment.amm)) return 'Liquidity pool'
    return 'L2 account'
  }
}

function title(b,state,who){
  if(b.program) {
    const example=Object.keys(guides).find(key=>demos[key]===b.post)
    if(example) return guides[example].title
    const sends=b.plan.filter(s=>s.op===3)
    const shape=b.plan.map(s=>s.op).join('')
    if(b.plan.every(s=>s.op===2)) return 'Check '+(b.entries.length>1?'balances':'a balance')
    if(shape==='0123' || shape==='013' || shape==='20123' || shape==='23'){
      const [s]=sends
      const dest=who(s.account,b)
      const to=dest.includes('ML-DSA')?'an ML-DSA account':dest.includes('proxy')?'a wallet proxy':short(s.account)
      return 'Send '+amount(s.amount,s.token)+' to '+to
    }
    if(shape==='012332' && sends[0].token===sends[1].token && !same(sends[0].account,sends[1].account))
      return 'Split '+amount(BigInt(sends[0].amount)+BigInt(sends[1].amount),sends[0].token)+' between two accounts'
    if(shape==='01242' || shape==='014' || shape==='201242' || shape==='24') {
      const w=b.plan.find(s=>s.op===4)
      return 'Withdraw '+amount(w.amount,w.token)+' to Chiado'
    }
    if(b.persistent && shape==='2012') return 'Deposit to the wallet on L2'
    if(b.persistent && shape==='201232') return 'Deposit and send part of the balance'
    return b.functionAccount?'Solidity function':'L1 program'
  }
  const transfer=transferOf(b,state)
  if(transfer?.pair) return 'Top up two L2 accounts'
  if(transfer) return (b.entries[0].sender?'ML-DSA transfer':'Wallet proxy transfer')+' · '+transfer.amount
  const ops=b.entries.flatMap(e=>e.steps)
  if(ops.length===1 && ops[0].op==='BridgeOut') return ops[0].to==='OwnProxy'?
    'Withdraw to a Chiado proxy':same(ops[0].to,b.wallet)?'Withdraw to the Chiado wallet':'Withdraw to Chiado'
  if(ops.length===2 && ops[1].op==='BridgeIn') return 'Return proxy funds to L2'
  if(ops.every(op=>sig(op)==='mint')) return 'Deposit to L2'
  if(ops.some(op=>sig(op)==='swapExactIn') || (ops.length===4 && sig(ops[0])==='balanceOf'))
    return b.entries[0].sender?'L2 account swap':'L1 contract swap'
  return 'Rollup batch'
}

function entryText(e,b,state,who){
  const s=e.steps[0]
  if(!e.effective || !e.success) return [e.effective?'Call failed':'Entry skipped','See the execution details below.']
  if(e.kind==='immediate') {
    const action=e.steps.some(s=>sig(s)==='swapExactIn') && e.steps.at(-1).op==='BridgeIn'?'Exchanged tokens and deposited the result':
      s.op==='Transfer'? 'Sent '+amount(s.amount,token(state,s.token))+' to '+short(s.to):
      s.op==='BridgeOut'?'Released tokens to Chiado':e.steps.at(-1).op==='BridgeIn'?'Returned tokens to L2':'Ran an L2 transaction'
    return [action,'An ML-DSA signature from '+short(e.sender)+' authorized '+count(e.steps.length,'operation')+' on L2.']
  }
  const {call}=s, [t,account,n]=call.args || []
  const symbol=token(state,t)
  const name=who(account,b)
  const to=/^(ML-DSA|L2)/.test(name)?name:name[0]?.toLowerCase()+name.slice(1)
  const owner=to.startsWith('your ')?to:'the '+to
  const label=owner+' ('+short(account)+')'
  switch(sig(s)){
    case 'mint':return ['Credited '+amount(n,symbol)+' on L2','The bridge added the deposit to '+label+'.']
    case 'burn':return ['Burned '+amount(n,symbol)+' on L2','The bridge removed the credit from '+label+' so the vault could release the tokens on L1.']
    case 'balanceOf':return ['Read '+amount(call.result,symbol)+' on L2','The ledger returned the balance of '+label+' to the L1 contract.']
    case 'transfer':return ['Sent '+amount(n,symbol)+' on L2',who(call.source,b)+' '+short(call.source)+' paid '+label+'. The tokens stayed on MinEEZ.']
    default:return [sig(s) || 'L2 call','The Chiado contract consumed this prepared result through EEZ.']
  }
}

// Describe the decoded calls and their actual return words, independent of which
// Builder example (if any) produced the signed transaction.
function signedCalls(e,state){
  const section=node('section','signed-calls')
  const list=node('ol')
  const value=(n,asset)=>amount(n,token(state,asset))
  for(const s of e.steps){
    const c=s.call
    const [a,b,n]=c?.args || []
    let text
    if(s.op==='BridgeOut' && n && same(c.target,deployment.vault))
      text='Release '+value(n,a)+' to '+(s.to==='OwnProxy'?'the ML-DSA account’s Chiado proxy':short(b))
    else if(sig(s)==='approve' && b)
      text='Approve '+(same(a,deployment.vault)?'the vault':same(a,deployment.amm)?'the exchange':short(a))+' for '+value(b,c.target)
    else if(sig(s)==='swapExactIn' && b && same(c.target,deployment.amm) && /^\d+$/.test(c.result))
      text='Exchange '+value(b,a)+' for '+value(c.result,same(a,deployment.tokenA)?deployment.tokenB:deployment.tokenA)
    else if(s.op==='BridgeIn' && n && same(c.target,deployment.vault)){
      const word=/^op (\d+) result word 0$/.exec(s.amount)
      text='Credit '+value(n,a)+' on L2'+(word?' using the amount returned by step '+(Number(word[1])+1):'')
    }else if(s.op==='Transfer') text='Transfer on L2 to '+short(s.to)
    else text=sig(s)+(c?.target?' on '+short(c.target):'')
    const item=node('li')
    item.append(node('code','',sig(s)),node('span','',text))
    list.append(item)
  }
  section.append(node('h3','','Inside the signed L2 transaction'),list,
    node('p','',count(e.steps.filter(s=>s.call).length,'call')+' to Chiado in one L2 entry. Expand the entry below for addresses and return data.'))
  return section
}

function fields(data){
  const dl=node('dl','wire')
  for(const [label,value] of Object.entries(data)) {
    if(value!=null) dl.append(node('dt','',label),node('dd','',value))
  }
  return dl
}
function section(label,content,cls=''){
  const detail=node('details',cls)
  detail.append(node('summary','',label),content)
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

function indexPage(state,who,path){
  const search=$('#search')
  const view=['l1','l2'].includes(path[0])?path[0]:'batches'
  const scope=address(path[1])?path[1]:null
  const area=$('#batches')
  const network=state.localTest?'Local Anvil':'Chiado'
  $('#explorer-nav').className='eyebrow'
  $('#explorer-nav').replaceChildren(node('span','slashes'),network+' · Rollup '+state.rollupId)
  document.title='MinEEZ · Explorer'
  const intro=$('#activity-intro')
  intro.textContent='Follow one '+network+' transaction through EEZ to see each L2 call and how balances changed.'
  const line=(label,value,note,ok=true)=>{
    const div=node('div')
    div.append(node('small','',label),node('b','mono',value),node('span',ok?'good':'',note))
    return div
  }
  const snapshot=line('Synced through L1 block',numbered(state.l1Block),'L2 state matches EEZ')
  snapshot.title=state.root
  $('#inventory').replaceChildren(snapshot,...state.inventory.map(row=>
    line('Vault · Token '+row.symbol,amount(row.vault,row.symbol),
      row.equal?'Matches L2 supply':row.covered?'Surplus in vault':'Below L2 supply',row.covered)))
  const download=$('#download')
  download.disabled=false
  download.onclick=()=>save(state,state.localTest?'mineez-anvil':'mineez-chiado')
  const base=state.batches.map((b,i)=>{
    const name=title(b,state,who)
    const common=[b.post,b.block,numbered(b.block),b.blockHash,b.settledRoot,b.preRoot,b.publicInputsHash,
      b.sharedPublicInput,b.wallet,b.program,b.functionAccount,b.creationHash,b.runtimeHash,b.poster,
      'batch '+(i+1),'#'+(i+1),gatewayName(b),name,b.functionAccount?'deployFunction':''].join(' ')
    const entries=b.entries.map((e,j)=>{
      const [caption]=entryText(e,b,state,who)
      const kind=e.sender?'ML-DSA signature':'Call from L1'
      const text=[caption,kind,e.tx,e.signingDigest,e.sender,e.consumer,e.proxyEntryHash,e.rollingHash,e.before,e.after,
        ...e.steps.flatMap(s=>[s.op,s.to,s.token,s.call?.source,s.call?.target,s.call?.method,...(s.call?.args||[])])]
        .join(' ').toLowerCase()
      return {b,i,e,j,caption,kind,text:(common+' '+text).toLowerCase()}
    })
    return {b,i,name,entries,text:entries.map(e=>e.text).join(' ')}
  }).reverse()
  const entries=base.flatMap(record=>record.entries)
  // A smart wallet can submit several batches in one transaction. Keep
  // every batch searchable, but count the outer receipt only once on L1.
  const transactions=new Map()
  for (const row of base){
    const group=transactions.get(row.b.post)
    if(!group) transactions.set(row.b.post,{...row,posts:1,items:row.entries.length})
    else {
      group.b=row.b // newest first, so the final link opens the first batch
      group.posts++
      group.items+=row.entries.length
      group.text+=' '+row.text
    }
  }
  const rows=view==='l2'?entries:view==='l1'?[...transactions.values()]:base
  const views=$('#explorer-views')
  views.replaceChildren()
  for(const [key,text] of [['batches','Batches'],['l1','L1 transactions'],['l2','L2 entries']]){
    const a=link(text,'','')
    a.dataset.view=key
    if(view===key) a.setAttribute('aria-current','page')
    a.append(node('span','mono',key==='l2'?entries.length:key==='l1'?transactions.size:base.length))
    views.append(a)
  }
  function card({b,i,e,j,name,caption,kind,posts,items}){
    const l1=view==='l1'
    const row=link('',route(b)+(e?'/'+(j+1):''),'explore-row')
    const thumb=node('span','row-type mono '+(e?'on-l2':l1?'on-l1':'on-eez'),e?'L2':l1?'L1':'#'+(i+1))
    const label=node('span','row-purpose')
    const context=e?'Batch '+(i+1)+' · Entry '+(j+1)+' · '+kind:
      l1 && posts>1?count(items,'L2 entry','L2 entries')+' · Open the first batch':
      l1?gatewayName(b)+' · Wallet '+short(b.wallet):
      '1 L1 transaction · '+count(b.entries.length,'L2 entry','L2 entries')
    label.append(node('strong','',posts>1?count(posts,'batch','batches')+' in one transaction':caption||name),node('small','',context))
    const id=e?.tx || e?.proxyEntryHash || b.post
    const reference=node('span','row-ref')
    const prefix=e?(e.sender?'L2 tx':'Call hash'):'L1 tx'
    reference.append(node('span','mono',prefix+' '+short(id)),node('small','','Block '+numbered(b.block)))
    reference.title=id
    const status=e?(e.success && e.effective?'Applied':'Failed'):l1?'Included':'Settled'
    row.append(thumb,label,reference,badge(status,status==='Failed'?'note':'good'),node('span','next-arrow','→'))
    return row
  }
  const hint=$('#explorer-hint')
  const step=24
  let limit=step
  function filter(){
    const query=search.value.trim().toLowerCase()
    const matches=rows.filter(r=>r.text.includes(query))
    for(const a of views.children){
      const suffix=address(query)?'/'+query:''
      a.href='#explorer'+(a.dataset.view==='batches'?(suffix?'/address':''):'/'+a.dataset.view)+suffix
    }
    const label=view==='l2'?'L2 entries include signed L2 transactions and calls made from L1. A call hash identifies a request inside the L1 transaction.':
      view==='l1'?'Each row is one Chiado transaction. A transaction can post several batches. Open it to see the receipt.':
      'Each row is one posted batch. Open it for the L1 receipt and the L2 results.'
    hint.textContent=query?count(matches.length,'match','matches')+' · '+label:label
    area.replaceChildren(...matches.slice(0,limit).map(card))
    if(matches.length>limit){
      const more=node('button','button small light more-rows','Show more')
      more.onclick=()=>{const last=limit;limit+=step;filter();area.children[last].focus()}
      area.append(more)
    }else if(!matches.length){
      const empty=node('p','empty',query?'No matches in the replayed history. ':'No MinEEZ batches yet. ')
      if(query) {
        const clear=node('button','text','Clear search')
        clear.onclick=()=>{search.value='';search.oninput();search.focus()}
        empty.append(clear)
      } else empty.append(link('Try an example →','#builder'))
      area.append(empty)
    }
  }
  search.value=scope || ''
  search.oninput=()=>{
    if(scope && search.value!==scope) history.replaceState(null,'','#explorer'+(view==='batches'?'':'/'+view))
    limit=step
    filter()
  }
  filter()
  if(!state.localTest && state.registrationBlock) {
    const note=node('p','index-note','MinEEZ gateway history from ')
    note.append(link('registration block '+numbered(state.registrationBlock)+' ↗',blockscout+'block/'+state.registrationBlock),
      '. Export includes the full replay.')
    area.after(note)
  }
}

function balancePanel(b,state,who,example){
  const panel=node('section','trace-panel changes')
  panel.append(node('h2','','What changed'))
  const rows=node('div','balance-list')
  const row=(name,account,item,asset)=>{
    const line=node('div','change')
    const label=node('div','change-account')
    label.append(node('strong','',name))
    if(account){
      const a=link(short(account),'#explorer/address/'+account,'mono text')
      a.title='See all transactions for '+account
      a.setAttribute('aria-label',a.title)
      label.append(a)
    }
    const change=node('span','mono change-numbers')
    change.append(amount(item.before,asset),node('span','', ' → '),node('b',item.before===item.settled?'':'good',amount(item.settled,asset)))
    line.append(label,change)
    rows.append(line)
  }
  const score=a=>Number(!b.persistent && same(a.address,runAccount(b)))*2+Number(a.before===a.settled)
  for(const item of [...b.balances].sort((a,b)=>score(a)-score(b))) {
    row(who(item.address,b),item.address,item,token(state,item.token))
  }
  for(const item of b.supply) if(item.before!==item.settled)
    row('L2 supply',null,item,token(state,item.token))
  panel.append(rows)
  const changed=b.preRoot!==b.settledRoot
  panel.append(node('p','root-effect',changed?'The L2 state root changed.':'The L2 state root stayed the same.'))
  const why=b.post===receipts.check?'The proxy held 0 A. Solidity checked the other account and found the required 1 A. Neither balance moved.':
    b.plan?.every(s=>s.op===2)?'Reading a balance uses a batch entry. It leaves balances and supply unchanged.':
    b.plan?.some(s=>s.op===4) && !b.supply.some(t=>t.before!==t.settled)?
    'Supply ended where it started. The ledger can still record a new zero balance.':
    b.persistent?'This function used the same L2 account as other runs from this Chiado wallet. Its remaining balance is available next time.':
    b.plan?.some(s=>s.op===1) && b.balances.some(r=>same(r.address,runAccount(b)) && r.before==='0' && r.settled==='0')?
    'The run account held the deposit briefly. It sent everything on before the transaction finished.':null
  if(why) panel.append(node('p','panel-note',why))
  const transition=transitionCase(b.post)
  if(transition) panel.append(link('Explain this state transition →','#stf/'+transition))
  if(b.plan?.some(s=>s.op===3) || b.persistent && b.plan.some(s=>s.op===1)){
    const recipients=b.plan.filter(s=>s.op===3).map(s=>who(s.account,b))
    const local=recipients.some(s=>s.includes('ML-DSA'))
    const proxy=recipients.some(s=>s.includes('proxy')) || b.persistent &&
      b.balances.some(r=>same(r.address,b.functionAccount) && BigInt(r.settled)>BigInt(r.before))
    if(local || proxy){
      const note=node('div','control-note')
      note.append(node('strong','','Who can spend next?'))
      if(local) note.append(node('p','','The ML-DSA key can sign another transfer on L2. A publisher still posts the batch to Chiado.'))
      if(proxy) note.append(node('p','','A wallet proxy needs a new cross-chain call from its Chiado wallet for every spend.'))
      if(b.post===receipts.send) note.append(link('Inspect an ML-DSA transfer →','#explorer/'+receipts.native))
      if(b.post===receipts.proxy) note.append(link('Inspect a wallet proxy payment →','#explorer/'+receipts.pay))
      for(const path of guides[example]?.follow || []){
        if(!demos[path]) continue
        const more=node('p')
        more.append(link(spending[path].label+' →','#explorer/'+demos[path]))
        note.append(more)
      }
      panel.append(note)
    }
  }
  return panel
}

function l1Panel(b,state,receipt){
  const panel=node('section','trace-panel l1-receipt')
  panel.append(node('h2','',state.localTest?'Local L1 transaction':'Chiado transaction'))
  const id=(label,value)=>copyButton(node('button','hash-button mono'),value,label)
  const row=(label,value)=>{
    const line=node('div','metric')
    line.append(node('span','',label),typeof value==='string'?node('strong','',value):value)
    panel.append(line)
  }
  row('L1 hash',id('transaction hash',b.post))
  row('Block',state.localTest?numbered(b.block):link(numbered(b.block)+' ↗',blockscout+'block/'+b.block))
  if(receipt){
    row('Time (UTC)',new Date(receipt.timestamp*1000).toISOString().replace('T',' ').slice(0,19))
    row('From',id('sender',receipt.from))
    row('To',id('destination',receipt.to))
    row('Method',same(receipt.to,b.poster)?methods[receipt.method]||receipt.method:receipt.method)
    row('Gas used',numbered(receipt.gasUsed))
    row('Fee',format(BigInt(receipt.gasUsed)*BigInt(receipt.gasPrice),18)+' xDAI')
    if(same(receipt.to,b.poster) && methods[receipt.method]==='postSwap' && b.entries.length===1){
      const steps=b.entries[0].steps
      if(!steps.some(step=>sig(step)==='swapExactIn')){
        const action=steps[0].op==='Transfer'?'This transaction moved tokens between MinEEZ accounts without exchanging them.':
          'The key authorized the token movement shown in the L2 entry. No exchange took place.'
        panel.append(node('p','panel-note','The gateway uses postSwap to publish signed L2 transactions. '+action))
      }
    }
  }
  if(!state.localTest) panel.append(link('View on Blockscout ↗',blockscout+'tx/'+b.post))
  if(b.program) {
    panel.append(node('h3','','Deployed on L1'))
    row(b.functionAccount?'Function':'Program',id('contract address',b.program))
    if(b.functionAccount) row(b.persistent?'Wallet on L2':'Run account',id('account',b.functionAccount))
    const links=node('div','receipt-links')
    if(b.persistent){
      const related=state.batches.filter(other=>other.persistent && same(other.functionAccount,b.functionAccount))
      const index=related.indexOf(b)
      panel.append(node('p','panel-note',index===0?
        'This run created the account. Later functions use this same L2 address.':
        'This wallet reused the L2 account from its first run. Only the function is new.'))
      if(index>0) links.append(link('← Previous function',route(related[index-1])))
      if(related[index+1]) links.append(link('Next function →',route(related[index+1])))
      links.append(link('Account history →','#explorer/address/'+b.functionAccount))
    }
    if(!state.localTest) links.append(link((b.functionAccount?'Function':'Program')+' on Sourcify ↗','https://repo.sourcify.dev/10200/'+b.program))
    if(b.persistent && !state.localTest)
      links.append(link('Account on Sourcify ↗','https://repo.sourcify.dev/10200/'+b.functionAccount))
    panel.append(links)
  }
  return panel
}

function stepFields(step){
  const call=step.call || {}
  return fields({'Operation':step.op,'Function':call.method,'From':call.source,'To':call.target || step.to,
    'Amount':step.amount,'Token':step.token,'Arguments':call.args?.join('\n'),
    'Return value':call.result,'Input bytes':call.data,'Output bytes':call.returnData})
}

function entryInfo(e,b,event){
  const div=node('div')
  const logs=[e.consumptionLog!=null?'ExecutionConsumed · log '+e.consumptionLog:null,
    event?'L2ExecutionPerformed · log '+event.index:null,
    event?.readLog!=null?'BalanceRead · log '+event.readLog:null].filter(Boolean)
  const kind=e.kind==='immediate'?'ML-DSA-signed L2 transaction':'Prepared call consumed by L1'
  div.append(node('p','entry-reason',kind+'. '+(e.kind==='immediate'?
    'The key signed the transaction number and these operations for this rollup. Compare the signing digest with the review. The L1 sender paid gas to publish the batch.':
    'EEZ matched the caller and arguments and returned the L2 result to the L1 contract. This entry needed no ML-DSA signature.')))
  if(logs.length) div.append(node('p','entry-logs mono',logs.join(' · ')))
  div.append(fields({'L2 sender':e.sender,'Nonce':e.nonce,'Signing digest':e.signingDigest,'L2 transaction':e.tx,
    'L1 consumer':e.consumer,'Call hash':e.proxyEntryHash,'Rolling hash':e.rollingHash,
    'Root before':e.before,'Root after':e.after}))
  for(const [i,s] of e.steps.entries()){
    if(e.steps.length>1) div.append(node('strong','', (i+1)+'. '+(sig(s)||s.op)))
    div.append(stepFields(s))
  }
  div.append(link('Link to entry '+(e.index+1),route(b)+'/'+(e.index+1)))
  return div
}

function eventText(event,b,state,who){
  if(event.kind==='posted') return ['EEZ','Posted the batch',
    'EEZ checked the attestation for '+count(b.entries.length,'L2 entry','L2 entries')+'. The transaction carried the batch in calldata.']
  if(event.kind==='settled') return ['EEZ','Confirmed the final state',
    'The '+gatewayName(b).toLowerCase()+' recorded the batch and the final L2 state root.']
  if(event.kind==='entry'){
    const entry=b.entries[event.entry]
    return ['L2',...entryText(entry,b,state,who)]
  }
  const {from,to}=event
  const name=addr=>same(addr,runAccount(b))?(b.persistent?'the wallet account':'the run account'):same(addr,b.wallet)?'the Chiado wallet':
    same(addr,b.vault)?'the vault':same(addr,b.poster)?'the gateway':short(addr)
  const n=amount(event.amount,event.token)
  if(event.kind==='approval') return ['L1','Approved '+n,
    short(from)+' allowed '+name(to)+' to take this amount.']
  if(from===zero) return ['L1','Minted '+n,'The test faucet issued fresh tokens to '+name(to)+'.']
  if(same(to,b.vault)) return ['L1','Locked '+n+' in the vault','The vault took the tokens from '+name(from)+' to back the L2 credit.']
  if(same(from,b.vault)) return ['L1','Released '+n,'The vault paid '+name(to)+' in actual test tokens on L1.']
  return ['L1','Transferred '+n,short(from)+' sent ERC-20 tokens to '+short(to)+'.']
}

function timeline(b,state,who,receipt,focus){
  const list=node('ol','timeline')
  // Without a matched receipt show replay evidence only. Never synthesize L1 events.
  const events=receipt?.events || b.entries.map((_,entry)=>({kind:'entry',entry}))
  for(const item of events){
    const isEntry=item.kind==='entry'
    const [layer,text,description]=eventText(item,b,state,who)
    const row=node('li','event on-'+layer.toLowerCase())
    row.dataset.event=item.kind
    const details=node('details')
    const summary=node('summary')
    const caption=node('span','event-caption')
    const small=isEntry?'Entry '+(item.entry+1)+(item.index!=null?' · Log '+item.index:''):'Log '+item.index
    caption.append(node('strong','',text),node('small','mono',small),node('span','explain-event',description))
    summary.append(node('span','layer-tag mono',layer),caption)
    details.append(summary)
    if(isEntry){
      const e=b.entries[item.entry]
      row.dataset.entry=item.entry+1
      if(focus===item.entry+1) {
        row.classList.add('focused')
        details.open=true
      }
      details.append(entryInfo(e,b,receipt?item:null))
    }else{
      const log=receipt.logs.find(l=>l.index===item.index)
      const names={posted:'BatchPosted',settled:'BrowserBatch',transfer:'Transfer',approval:'Approval'}
      details.append(fields({'L1 log':log.index,'Event':names[item.kind],'Contract':log.address,'From':item.from,
        [item.kind==='approval'?'Spender':'To']:item.to,'Base units':item.amount,
        'Shared input':item.kind==='posted'?b.sharedPublicInput:null,'Settled root':item.kind==='settled'?b.settledRoot:null,
        'Event topic':log.topics[0]}))
    }
    row.append(details)
    list.append(row)
  }
  return list
}

function evidence(b,receipt){
  const area=node('div','evidence')
  area.append(section('Batch details and state roots',fields({
    'L1 transaction':b.post,'Block':numbered(b.block),'Block hash':b.blockHash,'Chain ID':b.chainId,
    'Registry':b.registry,'Rollup ID':b.rollupId,'Wallet':b.wallet,'Payment proxy':b.walletProxy,
    'Attester':b.attester,'Poster':b.poster,'Vault':b.vault,'Function':b.program,
    [b.persistent?'Wallet on L2':'Run account']:b.functionAccount,
    'Root before':b.preRoot,'Proposed root':b.proposedRoot,'Settled root':b.settledRoot,
    'Creation hash':b.creationHash,'Runtime hash':b.runtimeHash,'Plan hash':b.planHash,
    'Shared input':b.sharedPublicInput,'Batch digest':b.publicInputsHash,
    'L2 input':numbered(b.callDataBytes)+' bytes','Witness':numbered(b.witnessBytes)+' bytes',
    'Trie paths':numbered(b.trieBytes)+' bytes','Keys touched':b.keysTouched,
    'L1 calldata':receipt?numbered(receipt.inputBytes)+' bytes':null,'L1 nonce':receipt?.nonce,
    'Gas price (wei)':receipt?.gasPrice,'Value (wei)':receipt?.value
  })))
  const all=node('div')
  for(const row of [...b.balances,...b.supply]){
    all.append(fields({'Account':row.address || 'Total L2 supply','Token':row.token,
      'Before (units)':row.before,'After (units)':row.settled}))
  }
  area.append(section('Full balances in base units',all))
  if(receipt){
    const raw=node('div','raw-logs')
    // Keep long witness bytes out of the initial page layout.
    const logs=section('All '+receipt.logs.length+' L1 logs',raw)
    logs.ontoggle=()=>{
      if(logs.open && !raw.childElementCount) for(const log of receipt.logs)
        raw.append(fields({'Log':log.index,'Emitter':log.address,'Topics':log.topics.join('\n'),'Data':log.data}))
    }
    area.append(logs)
  }
  const exportButton=node('button','text','Export '+(receipt?'receipt and batch':'batch')+' as JSON')
  exportButton.onclick=()=>save({batch:b,receipt},'mineez-'+b.post)
  area.append(exportButton)
  return area
}

function detailPage(state,who,index,focus,run){
  const b=state.batches[index]
  const target=$('#batch-detail')
  const nav=$('#explorer-nav')
  nav.className='detail-nav'
  nav.replaceChildren(link('← Explorer','#explorer'))
  const prev=state.batches[index-1],next=state.batches[index+1]
  if(prev) nav.append(link('← Batch '+index,route(prev)))
  if(next) nav.append(link('Batch '+(index+2)+' →',route(next)))
  const name=title(b,state,who)
  document.title='Batch '+(index+1)+' · '+name+' · MinEEZ'
  const head=node('div','detail-title')
  const eyebrow=node('div','eyebrow','Batch '+(index+1))
  eyebrow.append(badge('Settled','good'))
  const example=Object.keys(guides).find(key=>demos[key]===b.post)
  if(example) eyebrow.append(link('Read guide →','#guide/'+example))
  const lead=node('p','lead')
  const network=state.localTest?'local L1':'Chiado'
  const n=b.entries.length
  const shared=b.moreInTransaction || b.previousGatewayLog!=null
  const prefix='One '+network+' transaction '
  if(b.persistent){
    lead.textContent=prefix+'deployed a new function, posted one batch to EEZ and ran '+count(n,'L2 call')+' from the wallet’s reusable account.'
  }else if(b.functionAccount){
    lead.textContent=prefix+'deployed a function and its run account, posted one batch to EEZ and ran '+count(n,'L2 call')+'.'
  }else if(b.entries.every(e=>e.kind==='immediate')){
    lead.textContent=prefix+'published one batch with '+count(n,'ML-DSA-signed L2 transaction')+'.'
  }else{
    lead.textContent=prefix+'posted one batch to EEZ and applied '+count(n,'L2 entry','L2 entries')+'.'
  }
  head.append(eyebrow,node('h1','',name),lead)
  if(shared){
    const siblings=state.batches.filter(other=>other.post===b.post)
    lead.textContent='This '+network+' transaction posted '+siblings.length+' batches. Showing '+
      count(n,'L2 entry','L2 entries')+' from batch '+(siblings.indexOf(b)+1)+' of '+siblings.length+
      '. The receipt and gas fee cover the entire transaction.'
    const links=node('div','actions')
    for(const other of siblings) if(other!==b)
      links.append(link('Open batch '+(state.batches.indexOf(other)+1)+' →',route(other)))
    head.append(links)
  }
  const trail=node('section','trace-panel order')
  trail.dataset.post=b.post
  const header=node('div','trace-heading')
  const heading=node('h2','','L2 execution')
  const status=node('span','trace-status','Matching receipt…')
  status.setAttribute('role','status')
  header.append(heading,status)
  const body=node('div')
  const side=node('aside','trace-side')
  const balances=balancePanel(b,state,who,example)
  const technical=node('div','trace-panel deeper')
  const summary=node('div','batch-count')
  summary.append(node('span','','Batch count'),node('b','mono',index+' → '+(index+1)),
    node('span','',b.preRoot===b.settledRoot?'Root unchanged':'Root changed'))
  trail.append(header,summary)
  for(const e of b.entries) if(e.kind==='immediate' && e.effective && e.success && e.steps.length>1)
    trail.append(signedCalls(e,state))
  trail.append(body)
  if(b.functionAccount && !state.localTest) trail.append(functionSource(b,run))
  const grid=node('div','trace-grid')
  grid.append(trail,side)
  target.replaceChildren(head,grid,technical)
  const paint=record=>{
    const open=body.querySelectorAll('li[data-entry] details[open]')
    const expanded=new Set([...open].map(el=>el.parentElement.dataset.entry))
    side.replaceChildren(balances,l1Panel(b,state,record))
    body.replaceChildren(timeline(b,state,who,record,focus))
    for (const el of body.querySelectorAll('li[data-entry]')) {
      if(expanded.has(el.dataset.entry)) el.firstElementChild.open=true
    }
    technical.replaceChildren(evidence(b,record))
  }
  const scroll=()=>{
    if(!focus) return
    const focused=target.querySelector('.focused')
    if(focused) requestAnimationFrame(()=>{
      if(focused.isConnected && !$('#activity').hidden) focused.scrollIntoView({block:'start'})
    })
  }
  async function load(){
    status.textContent='Matching receipt…'
    const warning=trail.querySelector('.trace-warning')
    warning?.remove()
    try {
      const record=await fetchReceipt(b,state.inventory,run)
      if(!trail.isConnected) return
      heading.textContent='Execution order'
      paint(record)
      status.className='trace-status good'
      status.textContent='L1 receipt matched'
      trail.dataset.matched='yes'
    } catch {
      if(!trail.isConnected) return
      status.textContent='Replay only'
      const error=node('p','trace-warning','Couldn’t match the L1 receipt. Showing only the L2 replay. ')
      const retry=node('button','text','Retry receipt')
      retry.onclick=load
      error.append(retry)
      body.before(error)
      trail.dataset.matched='no'
    }
    scroll()
  }
  paint(null)
  load()
}

export function explorer(state,path,run){
  const [id,part]=path
  const who=accounts(state)
  const list=!id || ['l1','l2','address'].includes(id)
  const batchRoute=/^(0x[0-9a-f]{64})(?:@(\d+))?$/i.exec(id)
  const index=batchRoute?state.batches.findIndex(b=>same(b.post,batchRoute[1]) &&
    (batchRoute[2]==null || b.gatewayLog===Number(batchRoute[2]))):/^[1-9]\d*$/.test(id)?Number(id)-1:-1
  const b=state.batches[index]
  const focus=part==null?null:/^[1-9]\d*$/.test(part)?Number(part):-1
  const valid=b && path.length<=2 && (focus===null || (focus>0 && focus<=b.entries.length))
  show($('#explorer-index'),list)
  show($('#batch-detail'),!list)
  $('#batch-detail').replaceChildren()
  $('#explorer-index .index-note')?.remove()
  if(list) return indexPage(state,who,path)
  if(!valid){
    $('#explorer-nav').className='detail-nav'
    $('#explorer-nav').replaceChildren(link('← Explorer','#explorer'))
    $('#batch-detail').append(node('h1','','No matching entry'),
      node('p','lead','This link is outside the replayed history. Refresh to check for newer blocks.'))
    return
  }
  detailPage(state,who,index,focus,run)
}

export function loadingExplorer(){
  show($('#explorer-index'),true)
  show($('#batch-detail'),false)
  $('#explorer-nav').className='eyebrow'
  $('#explorer-nav').replaceChildren(node('span','slashes'),'L1 and L2')
  $('#explorer-index .index-note')?.remove()
  $('#download').disabled=true
  $('#download').onclick=null
  $('#activity-intro').textContent='Reading gateway events and replaying L2 batches…'
  for(const id of ['batches','inventory','explorer-views','explorer-hint']) $('#'+id).replaceChildren()
  $('#search').value=''
  $('#search').oninput=null
}
