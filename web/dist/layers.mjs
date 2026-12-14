import {$, amount, unit, format, show, node, numbered} from './ui.mjs'

export function setupLayers(live,perform) {
  const flow=$('#build-flow'), button=$('#build-review'), edit=$('#build-edit')
  const error=$('#build-error'),result=$('#build-result')
  const direction=$('#direction'),token=$('#move-token'),move=$('#move-amount')
  let state,page,busy,review,last
  const txLink=b=>{
    const a=node('a','text','Inspect all calls in Activity →')
    a.href='#activity/'+b.post
    return a
  }
  function change(){
    review=last=null
    error.textContent=''
    $('#progress').textContent=''
    result.replaceChildren()
    display()
  }
  function explain(){
    flow.replaceChildren()
    const add=(name,desc)=>{
      const step=node('div','path-line')
      step.append(node('b','',name),node('span','',desc))
      flow.append(step)
    }
    const note=text=>flow.append(node('p','',text))
    const back=direction.value==='return'
    const balances=$('#cross-balances')
    balances.replaceChildren()
    for(const [label,account] of [['MinEEZ · L2',state?.user],['EEZ proxy · Chiado L1',state?.custody]]){
      balances.append(node('b','',label+' · '+(account?format(account[token.value.toLowerCase()],18)+' '+token.value:'—')),
        node('code','recipient-id',account?.address || 'Connect your wallet to see this address.'))
    }
    add('1. Sign in this browser','Your ML-DSA key authorizes '+move.value+' '+token.value+' for your own account.')
    add('2. Post on Chiado','The attester checks the batch. Your Ethereum wallet pays test gas.')
    add(back?'3. Return to L2':'3. Release on Chiado',back?
      'Your EEZ proxy approves the exact amount. The vault pulls it back and credits your L2 account.':
      'MinEEZ debits your L2 balance. The vault releases the same amount of real test ERC-20s to your EEZ proxy.')
    note('The L1 proxy belongs to your browser key. Your usual Ethereum address cannot spend its tokens. Declining the wallet prompt cannot revoke an already shared ML-DSA signature.')
  }
  function display(){
    if(page!=='layers')return
    const locked=Boolean(busy||live.pending)
    for(const el of document.querySelectorAll('#workshop .panel :is(select,input,button)')) el.disabled=locked||Boolean(review)
    $('#build-title').textContent=last?'Transaction receipt':review?'Review before signing':'How it runs'
    $('#build-tag').textContent=last?'Settled':review?'Review':'Preview'
    show(edit,Boolean(review))
    edit.disabled=locked
    button.disabled=locked||!state||Boolean(state.readOnly)||Boolean(live.wallet && live.keyProblem())
    button.textContent=busy?'Working…':state?.readOnly?'Read-only site':!live.wallet?'Connect wallet':
      review?'Sign & move tokens':last?'Move again':'Review transaction'
    if(!last) explain()
  }
  function prepare(){
    const n=amount(move.value)
    const from=direction.value==='release'?state.user:state.custody
    if(!n||n>unit*1000000n||n>BigInt(from[token.value.toLowerCase()]))throw new Error('Enter an amount within your available balance, up to 1,000,000.')
    return {kind:direction.value,user:state.user.address,proxy:state.l1Proxy,root:state.root,token:token.value,amount:String(n)}
  }
  button.onclick=async()=>{
    if(!live.wallet)return perform('connect')
    if(last)return change()
    if(review){
      const intent=review
      review=null
      return perform(intent.kind,BigInt(intent.amount||1),intent)
    }
    error.textContent='';display()
    try{
      const current=page,checked=prepare()
      if(page===current && checked.root===state?.root){
        review=checked
        result.replaceChildren(node('p','', 'Your wallet sends 0 xDAI plus Chiado gas. Check every amount and address before approving.'))
        $('#build-title').scrollIntoView({block:'nearest'})
      }
    }catch(e){error.textContent=e.message}
    finally{display()}
  }
  edit.onclick=change
  direction.onchange=token.onchange=move.oninput=change
  function render(next){
    const reset=page!==next.page||state?.user?.address!==next.state?.user?.address
    if(reset||next.state?.root!==state?.root) review=null
    if(reset){last=null;result.replaceChildren();error.textContent=''}
    ;({page,state,busy}=next)
    display()
  }
  function settled(batch,action){
    last=batch
    review=null
    explain()
    result.replaceChildren()
    flow.replaceChildren(node('p','','Block '+numbered(batch.block)+' · '+(action==='return'?'Tokens returned to L2.':'Tokens released to your EEZ proxy on Chiado.')))
    for(const e of batch.entries)for(const step of e.steps){
      const call=step.call
      const line=node('div','path-line')
      const method=call?.method?.split('(')[0]||step.op
      line.append(node('b','',method+'()'),node('span','',(method==='balanceOf'?'Returned '+format(call.result,18)+' · ':'')+(e.consumptionLog==null?'Executed':'EEZ log '+e.consumptionLog)))
      flow.append(line)
    }
    result.append(txLink(batch))
  }
  return {render,settled}
}
