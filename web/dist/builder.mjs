import {$, amount, unit, format, short, show, node, numbered} from './ui.mjs'
import deployment from './deployment.mjs'

const names=['Mint test tokens','Deposit to L2','Check balance','Send on L2','Withdraw to L1']
const methods=['L1 · token.mint','L1 vault.deposit → L2 mint','L2 · ledger.balanceOf','L2 · ledger.transfer','L1 vault.withdraw → L2 burn']
const destinations={self:'New contract',user:'My browser account',proxy:'My wallet proxy',custom:'Other L2 address'}
const external=(label,url)=>{
  const a=node('a','text',label)
  a.href=url
  a.target='_blank'
  a.rel='noopener noreferrer'
  return a
}
const base='https://sourcify.dev/server/v2/'
const exact=(row,address)=>row?.runtimeMatch==='exact_match' && Number(row.chainId)===10200 &&
  row.address?.toLowerCase()===address.toLowerCase()

// A verification failure must never resubmit a wallet transaction.
export async function verifyProgram(address,hash,target) {
  if (deployment.localTest) { target.textContent='Local deployment. Public verification skipped.'; return }
  const done=()=>target.replaceChildren(external('Source verified on Sourcify ↗','https://repo.sourcify.dev/10200/'+address))
  const get=async (path,options={})=>{
    const response=await fetch(base+path,{...options,redirect:'error',credentials:'omit',signal:AbortSignal.timeout(12000)})
    if (!response.ok && response.status!==404) throw new Error('Verification unavailable.')
    return response.json()
  }
  target.textContent='Verifying Solidity source on Sourcify…'
  try {
    if (exact(await get('contract/10200/'+address),address)) return done()
    const source=await (await fetch('./program.json')).json()
    const ticket=await get('verify/10200/'+address,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...source,creationTransactionHash:hash})})
    if (!/^[0-9a-f-]{36}$/i.test(ticket.verificationId)) throw new Error()
    for (let i=0;i<16;i++){
      await new Promise(resolve=>setTimeout(resolve,2400))
      const report=await get('verify/'+ticket.verificationId)
      if (exact(report.contract,address)) return done()
      if (report.isJobCompleted) break
    }
    if (exact(await get('contract/10200/'+address),address)) return done()
  } catch { /* The chain receipt remains available. */ }
  const retry=node('button','text','Retry verification')
  retry.onclick=()=>verifyProgram(address,hash,target)
  target.replaceChildren('Source verification unconfirmed. Your transaction settled. ',retry)
}

const make=(op,n='1',to='self',token='A')=>({op,n,to,token,address:''})
const examples={
  send:()=>[make(0),make(1),make(2),make(3,'1','user'),make(2,'1','user'),make(2,'0')],
  split:()=>[make(0),make(1),make(3,'0.5','user'),make(3,'0.5','proxy'),make(2,'0.5','user'),make(2,'0.5','proxy')],
  withdraw:()=>[make(0),make(1),make(2),make(4),make(2,'0')].map(r=>({...r,token:'B'})),
  blank:()=>[]
}
function selector(fields,value,label,change){
  const el=node('select')
  el.setAttribute('aria-label',label)
  for(const [key,name] of Object.entries(fields)) el.add(new Option(name,key))
  el.value=String(value)
  el.onchange=()=>change(el.value)
  return el
}

export function setupBuilder(live,perform) {
  const list=$('#recipe'), flow=$('#build-flow'), button=$('#build-review'), edit=$('#build-edit')
  const error=$('#build-error'),result=$('#build-result')
  const direction=$('#direction'),token=$('#move-token'),move=$('#move-amount')
  let rows=examples.send(),state,page,busy,review,checking=false,last
  const layers=()=>page==='layers'
  const address=r=>r.to==='custom'?r.address.trim():state?.[r.to]?.address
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
  function draw(){
    list.replaceChildren()
    rows.forEach((r,i)=>{
      const item=node('li'), top=node('div','step-line'),fields=node('div','step-fields')
      const label='Step '+(i+1)+' '
      const update=(key,v)=>{r[key]=v;draw();change()}
      const pick=selector(names,r.op,label+'action',v=>{
        r.op=Number(v)
        r.to=r.op===3?'user':'self'
        if(r.n==='0'&&r.op!==2)r.n='1'
        draw();change()
      })
      top.append(node('b','step-count',i+1),pick)
      for (const [symbol,delta,action] of [['↑',-1,'move up'],['↓',1,'move down'],['×',0,'remove']]){
        const b=node('button','step-button',symbol)
        b.setAttribute('aria-label',label+action)
        b.title=action
        b.dataset.unavailable=String(i+delta<0 || i+delta>=rows.length)
        b.onclick=()=>{
          rows.splice(i,1)
          if(delta) rows.splice(i+delta,0,r)
          draw();change()
        }
        top.append(b)
      }
      const input=node('input')
      input.value=r.n; input.inputMode='decimal'; input.maxLength=27
      input.setAttribute('aria-label',label+(r.op===2?'minimum':'amount'))
      input.oninput=()=>{r.n=input.value;change()}
      fields.append(node('span','',r.op===2?'At least':'Amount'),input,selector({A:'A',B:'B'},r.token,label+'token',v=>update('token',v)))
      item.append(top,fields)
      if ([2,3].includes(r.op)){
        const options={...destinations}
        if (r.op===3) delete options.self
        item.append(selector(options,r.to,label+'account',v=>update('to',v)))
        if (r.to==='custom'){
          const a=node('input')
          a.setAttribute('aria-label',label+'MinEEZ L2 address')
          a.placeholder='MinEEZ L2 address · 0x…';a.value=r.address
          a.oninput=()=>{r.address=a.value;change()}
          item.append(a)
        }
      }
      item.append(node('small','',methods[r.op]))
      list.append(item)
    })
  }
  function explain(){
    flow.replaceChildren()
    const add=(name,desc)=>{
      const step=node('div','path-line')
      step.append(node('b','',name),node('span','',desc))
      flow.append(step)
    }
    const note=text=>flow.append(node('p','',text))
    if (layers()){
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
      return
    }
    const count=rows.filter(r=>r.op!==0).length
    add('1. Deploy on Chiado', 'The factory creates a one-use contract for this exact list. It can only spend new faucet tokens.')
    add('2. Run '+count+' synchronous L2 call'+(count===1?'':'s'), 'Your browser calculates the results. The test attester signs them. EEZ returns each result to the contract during the transaction.')
    add('3. Check the receipt','The browser replays the calls and submits the contract source to Sourcify for verification.')
    const code=node('ol','source-plan')
    rows.forEach((r,i)=>{
      const who=[2,3].includes(r.op)?destinations[r.to]:r.op===4?'My Chiado wallet':'New contract'
      const desc=r.op===2?' ≥ '+r.n+' '+r.token:r.n+' '+r.token+' → '
      const line=node('li')
      line.append(node('code','',methods[r.op]),node('span','',r.op===2?who+desc:desc+who))
      const read=review?.reads?.find(x=>x.index===i)
      if(read) line.append(node('b','good','Expected '+format(read.value,18)+' '+r.token))
      if (review && [2,3].includes(r.op) && r.to!=='self') line.append(node('code','recipient-id',address(r)))
      code.append(line)
    })
    flow.append(code)
    if(review) flow.append(node('b','','Predicted contract'),node('code','recipient-id',review.program))
    note('Mint uses the Chiado faucet. Only a deposit through the vault mints backed tokens on L2. Each check stops the transaction if the balance is below your minimum.')
    const example=state?.batches.find(b=>b.program)
    if(example && !review){
      const a=txLink(example)
      a.textContent='See a settled builder transaction →'
      flow.append(a)
    }
  }
  function display(){
    if(!['layers','builder'].includes(page))return
    show($('#compose'),!layers());show($('#cross'),layers())
    const locked=Boolean(busy||checking||live.pending)
    for(const el of document.querySelectorAll('#workshop .panel :is(select,input,button)')){
      el.disabled=locked||Boolean(review)||el.dataset.unavailable==='true'
    }
    $('#add-step').disabled ||=rows.length>=8
    $('#add-step').textContent='+ Add a step · '+rows.length+'/8'
    $('#build-title').textContent=last?'Transaction receipt':review?'Review before signing':'How it runs'
    $('#build-tag').textContent=last?'Settled':review?'Review':'Preview'
    show(edit,Boolean(review))
    edit.disabled=locked
    button.disabled=locked||!state||Boolean(state.readOnly)||Boolean(live.wallet && live.keyProblem())
    button.textContent=busy?'Working…':checking?'Checking…':state?.readOnly?'Read-only site':!live.wallet?'Connect wallet':
      review?layers()?'Sign & move tokens':'Deploy & run on Chiado':last?'Build another transaction':'Review transaction'
    if(!last) explain()
  }
  async function prepare(){
    if(layers()){
      const n=amount(move.value)
      const from=direction.value==='release'?state.user:state.custody
      if(!n||n>unit*1000000n||n>BigInt(from[token.value.toLowerCase()]))throw new Error('Enter an amount within your available balance, up to 1,000,000.')
      return {kind:direction.value,user:state.user.address,proxy:state.l1Proxy,root:state.root,token:token.value,amount:String(n)}
    }
    if(!rows.length)throw new Error('Add at least one step.')
    const steps=rows.map((r,i)=>{
      const n=amount(r.n)
      if(n===null||(!n&&r.op!==2)||n>1000000n*unit)throw new Error('Check the amount at step '+(i+1)+'.')
      const step={op:r.op,token:r.token,amount:String(n)}
      if([2,3].includes(r.op)&&r.to!=='self'){
        step.to=address(r)
        if(!/^0x[0-9a-f]{40}$/i.test(step.to)) throw new Error('Enter a MinEEZ address at step '+(i+1)+'.')
        if(r.op===3 && state.batches.some(b=>[b.wallet,b.program].some(x=>x?.toLowerCase()===step.to.toLowerCase())))
          throw new Error('Use an L2 address or pick My wallet proxy.')
      }
      return step
    })
    return live.reviewProgram(steps)
  }
  button.onclick=async()=>{
    if(!live.wallet)return perform('connect')
    if(last)return change()
    if(review){
      const intent=review
      review=null
      return perform(intent.kind,BigInt(intent.amount||1),intent)
    }
    checking=true;error.textContent='';display()
    try{
      const current=page,checked=await prepare()
      if(page===current && checked.root===state?.root){
        review=checked
        result.replaceChildren(node('p','', 'Your wallet sends 0 xDAI plus Chiado gas. Check every amount and address before approving.'))
        $('#build-title').scrollIntoView({block:'nearest'})
      }
    }catch(e){error.textContent=e.message}
    finally{checking=false;display()}
  }
  edit.onclick=change
  $('#add-step').onclick=()=>{rows.push(make(2,'0'));draw();change()}
  $('#starter').onchange=$('#reset-plan').onclick=()=>{rows=examples[$('#starter').value]();draw();change()}
  direction.onchange=token.onchange=move.oninput=change
  draw()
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
    flow.replaceChildren(node('p','','Block '+numbered(batch.block)+' · '+(batch.program?'Contract deployed and all steps completed.':action==='return'?'Tokens returned to L2.':'Tokens released to your EEZ proxy on Chiado.')))
    if(batch.program){
      const status=node('p','good')
      flow.append(node('b','','New contract'),node('code','recipient-id',batch.program),status)
      verifyProgram(batch.program,batch.post,status)
    }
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
