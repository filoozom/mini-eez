import {$, $$, amount, copyButton, format, node, numbered, quote, short, show} from './ui.mjs'
import {demos,receipts} from './guides.mjs'
import deployment from './deployment.mjs'

// These are the fixed operations constructed by Plan::ops in gateway.rs.
// Never parse or execute visitor-provided code as an L2 program.
const presets={
  swap:{
    title:'Exchange A for B',hint:'Five calls to Chiado, one L2 signature.',
    route:'L2 → L1 → L2',intro:'Spend test A from this browser. The exchange runs on Chiado and sends the B output back to your ML-DSA account on MinEEZ.',
    note:'The deposit uses the amount returned by the exchange. If the result differs from the prepared batch, the transaction reverts.',
    actions:['Release A to the Chiado proxy','Approve the exchange to spend A','Swap A for B on Chiado','Approve the vault to take B','Deposit the result of step 3 on L2']
  },
  transfer:{
    title:'Send on MinEEZ',hint:'Change the account that can spend next.',example:'native',
    route:'L2 → L2',intro:'Transfer a balance from this ML-DSA account. No tokens leave the Chiado vault.',
    note:'The recipient controls the next payment. A wallet proxy requires a Chiado call. An ML-DSA account needs its browser key.',
    actions:['Transfer between L2 accounts']
  },
  withdraw:{
    title:'Withdraw to my wallet',hint:'Receive ERC-20s directly on Chiado.',
    route:'L2 → L1',intro:'Withdraw from your ML-DSA account. The vault sends actual test tokens to your connected Chiado wallet.',
    note:'You can spend the withdrawn tokens with this Chiado wallet, even in a different browser.',
    actions:['Burn L2 credit and release tokens to the wallet']
  },
  release:{
    title:'Move to my Chiado proxy',hint:'Hold ERC-20s on L1 under the L2 key.',example:'toL1',
    route:'L2 → L1',intro:'Withdraw to the Chiado proxy of this ML-DSA account. The tokens leave the vault but stay under the same browser key.',
    note:'Your wallet pays gas only. Clearing this site’s data can lock you out of the proxy too.',
    actions:['Burn L2 credit and release tokens to the proxy']
  },
  return:{
    title:'Bring tokens back to L2',hint:'Deposit from the ML-DSA key’s L1 proxy.',example:'toL2',
    route:'L1 proxy → L2',intro:'The ML-DSA key instructs its Chiado proxy to approve the vault. The vault takes those tokens and MinEEZ credits your L2 account.',
    note:'This can only spend tokens in the proxy controlled by your browser key. Your wallet’s ERC-20s stay in your wallet.',
    actions:['Approve the vault from the Chiado proxy','Pull tokens and restore the L2 balance']
  }
}
const names={swap:'Exchange',transfer:'Transfer',withdraw:'Withdrawal',release:'Proxy withdrawal',return:'Proxy deposit'}
const units=(n,t)=>format(n,18)+' '+t

function stepList(list,steps,operations){
  list.replaceChildren(...steps.map((text,i)=>{
    const line=node('li')
    if(operations) line.append(node('code','',operations[i].op))
    line.append(node('span','',text))
    return line
  }))
}

export function setupNative(live,perform){
  const form=$('#native-lab'),token=$('#native-token'),field=$('#native-amount'),destination=$('#native-recipient')
  const review=$('#native-review'),submit=$('#native-submit'),dialog=$('#native-dialog')
  const receipt=$('#native-receipt'),error=$('#native-error'),address=$('#native-to')
  let state,busy,visible,kind,approval,checking=false
  const source=()=>kind==='return'?state?.custody:state?.user
  const available=()=>BigInt(source()?.[token.value.toLowerCase()]??0)
  const problem=()=>live.wallet && live.keyProblem()
  const stale=()=>!visible || !approval || busy || live.pending || problem() || approval.poster!==live.wallet ||
    approval.intent.kind!==kind || approval.intent.root!==state?.root || approval.intent.user!==state?.user?.address
  const connected=()=>Boolean(state?.user && live.wallet)
  for(const [key,preset] of Object.entries(presets)){
    const a=node('a')
    a.href='#builder/l2/'+key
    a.dataset.native=key
    a.append(node('strong','',preset.title),node('span','',preset.hint))
    $('#native-choices').append(a)
  }
  if(deployment.localTest) submit.textContent='Sign L2 & post on Anvil'
  function render(next){
    const changed=state?.user?.address!==next.state?.user?.address
    const active=Object.hasOwn(presets,next.operation)?next.operation:'swap'
    if(changed || (next.onL2 && active!==kind)){
      error.textContent=''
      show(receipt,false)
    }
    state=next.state
    busy=next.busy
    visible=next.onL2
    const custody=state?.custody
    show($('#custody-account'),Boolean(custody && (visible || BigInt(custody.a) || BigInt(custody.b))))
    if(custody){
      $('#custody-id').textContent=custody.address
      $('#custody-balance').textContent=units(custody.a,'A')+' · '+units(custody.b,'B')
      copyButton($('#copy-custody'),custody.address,'Chiado proxy address','Copy address')
    }else{
      $('#custody-id').textContent=$('#custody-balance').textContent=''
      $('#copy-custody').onclick=null
      $('#copy-custody').removeAttribute('aria-label')
      $('#copy-custody').title=''
    }
    if(!visible) return
    if(active!==kind){
      kind=active
      if(kind==='swap') token.value='A'
      const preset=presets[kind]
      $('#start-l2').href='#builder/l2/'+kind
      $('#native-title').textContent=preset.title
      $('#native-direction').textContent=preset.route
      $('#native-summary').textContent=preset.intro
      $('#native-note').textContent=preset.note
      show($('#native-destination'),kind==='transfer')
      stepList($('#native-steps'),preset.actions)
      for(const a of $$('[data-native]')){
        if(a.dataset.native===kind) a.setAttribute('aria-current','page')
        else a.removeAttribute('aria-current')
      }
    }
    if(dialog.open && stale()) dialog.close()
    draw()
  }

  function draw(){
    const locked=Boolean(busy || live.pending || checking)
    for(const input of $$('input,select').filter(el=>form.contains(el))) input.disabled=locked
    token.disabled=locked || kind==='swap'
    show(address,destination.value!=='self')
    const n=amount(field.value), t=token.value
    $('#native-max').disabled=locked || !available()
    show($('#native-max'),connected())
    const where=kind==='return'?'in the Chiado proxy':'in the ML-DSA account'
    $('#native-available').textContent=connected()?units(available(),t)+' available '+where:
      'Connect to see the balance '+where+'.'
    const effect=$('#native-effect')
    const insufficient=connected() && n>available()
    if(!n || n>10n**24n) effect.textContent='Enter an amount above zero, up to 1,000,000.'
    else if(kind==='swap') effect.textContent=state?.pool?
      'Expected on L2 · '+format(quote(n,state.pool))+' B':'Reading the Chiado exchange…'
    else if(kind==='transfer') effect.textContent=units(n,t)+' stays on MinEEZ.'
    else effect.textContent=units(n,t)+' to '+(kind==='withdraw'?'your Chiado wallet':kind==='release'?'the Chiado proxy':'your ML-DSA account')+'.'
    const proof=$('#native-example'),hash=demos[kind==='withdraw'?'direct':kind] || receipts[presets[kind].example]
    show(proof,Boolean(hash && state?.batches.some(b=>b.post===hash)))
    if(hash) proof.href='#explorer/'+hash
    show($('#native-funding'),Boolean(insufficient && kind!=='return' && t==='A'))
    review.disabled=Boolean(locked || !state || state.readOnly || problem() || !n || n>10n**24n || insufficient)
    review.textContent=state?.readOnly?'Read-only site':!connected()?'Connect & review':checking?'Checking…':
      insufficient?'Insufficient '+t:'Review transaction'
  }

  function edit(){
    approval=null
    if(dialog.open) dialog.close()
    error.textContent=''
    if(!live.pending && !busy) $('#progress').textContent=''
    show(receipt,false)
    draw()
  }
  for(const el of [token,field,destination,address]) el.addEventListener('input',edit)
  $('#native-max').onclick=()=>{
    field.value=format(available()>10n**24n?10n**24n:available(),18)
    edit()
  }
  dialog.onclose=()=>{approval=null}
  review.onclick=async()=>{
    if(checking || busy || live.pending) return
    if(!live.wallet) await perform('connect')
    if(!connected() || !visible || live.pending) return
    checking=true
    error.textContent=''
    draw()
    try {
      const mode=destination.value
      const to=mode==='self'?(state.account || state.proxy).address:address.value.trim()
      approval=await live.reviewNative(kind,amount(field.value),token.value,to,{wallet:mode==='wallet'})
      if(stale()) throw new Error('Review changed. Please try again.')
      if(kind==='transfer' && mode==='account' && approval.intent.owner)
        throw new Error('That address belongs to a Chiado wallet. Select “Another Chiado wallet on L2” to see its proxy before sending.')
      confirm(approval)
    }catch(e){ approval=null; error.textContent=e.message }
    finally {checking=false;draw()}
  }

  function confirm({intent,operations,nonce,digest}){
    const n=units(intent.amount,intent.token)
    const overview={
      swap:'Swap '+n+' for '+(intent.quote?units(intent.quote,'B'):'B')+' through the Chiado exchange.',
      withdraw:'Withdraw '+n+' from MinEEZ to your connected Chiado wallet.',
      transfer:'Send '+n+' to another L2 account. The tokens remain in the vault.',
      release:'Release '+n+' from the vault to your ML-DSA key’s proxy on Chiado.',
      return:'Move '+n+' from the Chiado proxy back into your ML-DSA account on L2.'
    }
    $('#native-review-summary').textContent=overview[kind]
    const labels=presets[kind].actions.slice()
    if(kind==='swap'){
      labels[1]='Approve exactly '+n+' for the exchange'
      labels[2]='Swap with a minimum of '+units(BigInt(intent.quote)*99n/100n,'B')
      labels[3]='Approve exactly '+units(intent.quote,'B')+' for the vault'
      labels[4]='Deposit the B returned by step 3. A changed result reverts the run.'
    }
    stepList($('#native-review-steps'),labels,operations)
    const details=$('#native-addresses')
    details.replaceChildren()
    const detail=(term,value)=>details.append(node('dt','',term),node('dd','',value))
    detail('ML-DSA signer',intent.user)
    if(kind==='transfer'){
      if(intent.owner) detail('Recipient wallet',intent.owner)
      detail('L2 recipient',intent.to)
    }
    if(['swap','release','return'].includes(kind)) detail('Chiado proxy',state.l1Proxy)
    if(kind==='swap') detail('Exchange',deployment.amm)
    if(kind!=='transfer') detail('Vault',deployment.vault)
    detail(kind==='withdraw'?'L1 recipient & gas payer':'Gas payer',live.wallet)
    detail('L2 nonce',nonce)
    $('#native-raw').textContent=JSON.stringify({
      chainId:deployment.chainId,registry:deployment.eez,rollupId:deployment.rollupId,vault:deployment.vault,
      nonce,operations,digest
    },null,2)
    dialog.querySelector('details').open=false
    dialog.showModal()
    dialog.scrollTop=0
  }
  submit.onclick=()=>{
    const current=approval, invalid=stale()
    dialog.close()
    if(invalid){error.textContent='Account or balance changed. Review again.';return}
    show(receipt,false)
    perform(kind,BigInt(current.intent.amount),current)
  }
  function settled(batch,data,action){
    const head=node('div','row'),trace=node('a','text','Trace in Explorer →')
    trace.href='#explorer/'+batch.post
    head.append(node('h2','',(names[action]||'Payment')+' settled'),trace)
    const steps=batch.entries.flatMap(e=>e.steps)
    const calls=steps.filter(s=>s.call).length
    receipt.replaceChildren(head,node('p','', 'Block '+numbered(batch.block)+' · Batch '+(data.index+1)+
      ' · '+steps.length+' operation'+(steps.length===1?'':'s')+' · '+calls+' call'+(calls===1?'':'s')+' to Chiado'))
    for(const item of batch.balances.filter(b=>b.before!==b.settled)){
      const owner=item.address===data.user.address.toLowerCase()?'ML-DSA account':
        item.address===(data.account || data.proxy).address.toLowerCase()?'Your wallet':short(item.address)
      const t=item.token===deployment.tokenA.toLowerCase()?'A':'B'
      receipt.append(node('p','',owner+' on L2 · '+units(item.before,t)+' → '+units(item.settled,t)))
    }
    if(action==='release' || action==='return')
      receipt.append(node('p','','Chiado proxy now holds '+units(data.custody.a,'A')+' and '+units(data.custody.b,'B')+'.'))
    if(action==='withdraw'){
      const c=steps[0].call
      receipt.append(node('p','','The vault sent '+units(c.args[2],c.args[0]===deployment.tokenA.toLowerCase()?'A':'B')+' to your Chiado wallet.'))
    }
    show(receipt,true)
    receipt.scrollIntoView({block:'start'})
  }
  return {render,settled}
}
