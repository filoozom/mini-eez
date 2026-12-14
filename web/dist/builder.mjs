import {$, $$, format, show, node, numbered, notify} from './ui.mjs'
import deployment from './deployment.mjs'
import {template, placeholder, bodyOf, functionSource, examples, compileFunction, ledger, bridge} from './solidity.mjs'
import {verifySource} from './verification.mjs'
import {guides,receipts} from './guides.mjs'

const snippets=[
  ['l1.mint', 'Get test tokens on Chiado.', 'l1.mint(A, ONE);'],
  ['l1.deposit', 'Lock tokens and receive the same amount on L2.', 'l1.deposit(A, ONE);'],
  ['l2.balanceOf', 'Read an L2 balance as a number.', 'uint256 n = l2.balanceOf(A, msg.sender);'],
  ['l2.transfer', 'Send tokens to another L2 account.', 'l2.transfer(A, browser, ONE);'],
  ['l1.withdraw', 'Burn on L2 and pay your Chiado wallet.', 'l1.withdraw(A, ONE);']
]
const external=(label,url)=>{
  const a=node('a','text',label)
  a.href=url
  a.target='_blank'
  a.rel='noopener noreferrer'
  return a
}
const explorer=address=>'https://gnosis-chiado.blockscout.com/address/'+address
const txLink=batch=>{
  const a=node('a','text','Trace in Explorer →')
  a.href='#explorer/'+batch.post
  return a
}

function copy(button,value){
  $(button).onclick=async()=>{
    try {
      await navigator.clipboard.writeText(value())
      notify('Copied')
    } catch { notify('Select the code and copy it manually.') }
  }
}

function interfaces(){
  for (const [name,text] of [['ledger',ledger],['bridge',bridge]]){
    $('#'+name+'-interface').textContent=text
    copy('#copy-'+name,()=>text)
    const address=deployment[name+'Proxy']
    $('#'+name+'-location').append('MinEEZ module ',node('code','',name==='ledger'?'0xE0002':'0xE0001'),
      node('br'),'Chiado proxy ',deployment.localTest?address:external(address+' ↗',explorer(address)))
  }
  $('#see-interfaces').onclick=()=>{
    const details=$('#l2-interfaces')
    details.open=true
    details.scrollIntoView({block:'start'})
    details.querySelector('summary').focus({preventScroll:true})
  }
}

// The textarea owns editing, selection, undo, focus and screen-reader access.
// Paint only text nodes in the decorative layer, even for pasted source.
function editor(code,change){
  const high=$('#highlight'), numbers=$('#line-numbers')
  const tokens=/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\b(?:function|uint\d*|int\d*|address|bool|bytes\d*|if|else|for|while|return|require|assert|revert|true|false)\b|\b(?:l[12]|msg|A|B|ONE|browser|walletProxy)\b|\b\d[\w.]*|\b\w+(?=\s*\()/g
  function caret(){
    const before=code.value.slice(0,code.selectionStart).split('\n')
    $('#caret-position').textContent='Ln '+(before.length+1)+', Col '+(before.at(-1).length+1)
  }
  function scroll(){
    high.scrollLeft=code.scrollLeft
    high.scrollTop=numbers.scrollTop=code.scrollTop
  }
  function draw(){
    const text=code.value || placeholder
    const lines=text.split('\n')
    numbers.textContent=lines.map((_,i)=>i+2).join('\n')
    $('#last-line').textContent=String(lines.length+2)
    const pieces=document.createDocumentFragment()
    let last=0
    for(const match of text.matchAll(tokens)){
      const part=match[0]
      const cls=part.startsWith('/')?'comment':/^['"\d]/.test(part)?'literal':
        /^(l1|l2|msg|browser|walletProxy|A|B|ONE)$/.test(part)?'constant':
          /^(function|require|assert|revert|if|while|for)$/.test(part)?'keyword':
            /^\s*\(/.test(text.slice(match.index+part.length))?'method':'keyword'
      pieces.append(text.slice(last,match.index),node('span',cls,part))
      last=match.index+part.length
    }
    pieces.append(text.slice(last)+'\u200b')
    high.replaceChildren(pieces)
    caret()
    scroll()
  }
  function replace(text,keepStatus=false){
    code.value=bodyOf(text)
    code.scrollTop=code.scrollLeft=0
    code.setSelectionRange(0,0)
    draw()
    change(keepStatus)
  }
  function insert(text){
    const value=code.value
    // Let two clicks insert two usable reads without shadowing a local.
    if (text.startsWith('uint256 n =')) {
      const names=new Set(value.match(/\b[A-Za-z_$][\w$]*/g))
      let n='n'
      for (let i=2;names.has(n);i++) n='n'+i
      text=text.replace('uint256 n =','uint256 '+n+' =')
    }
    let at=code.selectionStart, to=code.selectionEnd
    if (at===to) {
      const line=value.slice(value.lastIndexOf('\n',at-1)+1,at)
      const tail=value.slice(at).split('\n')[0]
      if (line.trim()) {
        at=to=at+tail.length
        text='\n'+(line.match(/^\s*/)[0] || '  ')+text
      } else {
        if (!line) text='  '+text
        if (tail.trim()) text+='\n'+line
      }
    }
    if(value.length-to+at+text.length>code.maxLength) return notify('Shorten the function before adding a call.')
    code.setRangeText(text,at,to,'end')
    code.focus()
    draw()
    change()
  }
  code.addEventListener('scroll',scroll)
  $('.code-pad').onclick=e=>{
    if (e.target!==code) code.focus({preventScroll:true})
  }
  // Pasting our own Copy function output should never nest a second wrapper.
  code.onpaste=e=>{
    if (code.readOnly) return
    const pasted=e.clipboardData?.getData('text/plain').replace(/\r\n?/g,'\n').trim()
    if (!pasted || !/^function\b/.test(pasted)) return
    e.preventDefault()
    const match=/^function\s+executeCrossChain\s*\(\s*\)\s*\{([\s\S]*)\}$/.exec(pasted)
    if (!match) return notify('Paste just the lines inside executeCrossChain().')
    const body=match[1].replace(/^\n|\n$/g,'')
    if (body.length>code.maxLength) return notify('Shorten the function before pasting it.')
    replace(functionSource(body))
  }
  for(const event of ['keyup','click','select','selectionchange']) code.addEventListener(event,caret)
  code.oninput=()=>{draw();change()}
  code.onkeydown=e=>{
    if (e.key!=='Enter' || e.isComposing || e.ctrlKey || e.metaKey || e.shiftKey) return
    const line=code.value.slice(0,code.selectionStart).split('\n').at(-1)
    const indent=line.match(/^\s*/)[0]+(line.trimEnd().endsWith('{')?'  ':'')
    if(!indent) return
    e.preventDefault()
    if (code.value.length+indent.length+1>code.maxLength) return
    code.setRangeText('\n'+indent,code.selectionStart,code.selectionEnd,'end')
    code.dispatchEvent(new Event('input'))
  }
  $('#reset-function').onclick=()=>replace(template)
  copy('#copy-function',()=>functionSource(code.value))
  for (const el of $$('[data-example]')) el.onclick=()=>replace(examples[el.dataset.example])
  for(const [name,description,text] of snippets){
    const b=node('button','snippet')
    b.type='button'
    b.append(node('code','',text.slice(text.indexOf(name),-1)),node('span','',description),node('b','','+'))
    b.setAttribute('aria-label','Insert '+text+' '+description)
    b.title=text
    b.onclick=()=>insert(text)
    $('#snippets').append(b)
  }
  draw()
  return replace
}

function reviewContent(review,state) {
  const calls=$('#review-calls')
  calls.replaceChildren()
  const count=review.steps.filter(s=>s.op!==0).length
  const reason=review.compiled.text===examples.check?(count===1?
    ' The proxy already holds at least 1 A, so the second read is skipped.':
    ' The proxy has less than 1 A, so Solidity checks whether the ML-DSA account covers the difference.'):''
  $('#review-count').textContent='One '+(deployment.localTest?'local test':'Chiado')+
    ' transaction deploys your function, posts one batch to EEZ and runs '+
    count+' synchronous L2 call'+(count===1?'':'s')+'.'+reason+' If a check fails, everything reverts.'
  const owner=a=>!a?'this run’s account':a.toLowerCase()===state.user.address.toLowerCase()?'your browser account':
    a.toLowerCase()===state.proxy.address.toLowerCase()?'your wallet proxy':'this L2 address'
  for (const [index,step] of review.steps.entries()){
    const item=node('li')
    const read=review.reads.find(x=>x.index===index)
    const value=format(read?.value??step.amount,18)+' '+step.token
    const messages=[
      'Get '+value+' from the test faucet.',
      'Deposit '+value+' into this run’s L2 account.',
      'Expected balance of '+owner(step.to)+' is '+value+'.',
      'Send '+value+' to '+owner(step.to)+'.',
      'Withdraw '+value+' to your Chiado wallet.'
    ]
    item.append(node('code','',snippets[step.op][0]+'()'),node('span','',messages[step.op]))
    if (step.to || step.op===4) item.append(node('code','destination',step.to||review.user))
    calls.append(item)
  }
  const sources=$('#source-files')
  sources.replaceChildren()
  for (const [label,address] of [['Factory',deployment.functions],['Function',review.program],['Call account',review.account],
                                  ['Ledger proxy',deployment.ledgerProxy],['Bridge proxy',deployment.bridgeProxy]]){
    sources.append(node('b','',label),node('code','destination',address))
  }
  for(const [name,{content}] of Object.entries(review.compiled.input.stdJsonInput.sources))
    sources.append(node('h3','',name),node('pre','',content))
  $('#function-source').open=false
  const paysBrowser=review.steps.some(s=>s.op===3 && s.to?.toLowerCase()===state.user.address.toLowerCase())
  const paysProxy=review.steps.some(s=>s.op===3 && s.to?.toLowerCase()===state.proxy.address.toLowerCase())
  $('#function-authorization').textContent=(deployment.localTest?'Local test. Public verification is off. ':
    'Your wallet pays test gas and sends 0 xDAI. Your code, comments and addresses will be public on Sourcify. ')+
    (paysBrowser?'Only this browser’s ML-DSA key can spend its share. Clearing site data can lock you out. ':'')+
    (paysProxy?'Spending the proxy balance always requires a call from your Chiado wallet.':'')
}

// Verification has its own lifecycle. Retrying it can never resubmit a wallet call.
async function verification(batch,address,label,target,source){
  target.textContent='Verifying '+label+' on Sourcify…'
  try {
    if (await verifySource(address,batch.post,await source())) {
      target.replaceChildren(external(label+' verified on Sourcify ↗','https://repo.sourcify.dev/10200/'+address))
      return
    }
  } catch { /* The receipt and deployed address remain visible. */ }
  const retry=node('button','text','Retry verification')
  retry.onclick=()=>verification(batch,address,label,target,source)
  target.replaceChildren(label+' verification unconfirmed. ',retry)
}

export function setupBuilder(live,perform) {
  const code=$('#function-code'), check=$('#check-code'), button=$('#review-function'), dialog=$('#function-review')
  const message=$('#code-message'), receipt=$('#function-receipt'), demo=$('#function-demo')
  const defaultTip=$('#code-tip').textContent
  let page,state,busy,review,example,compiling=false
  function exampleReceipt(){
    const recorded=state?.batches.find(b=>b.functionAccount && b.post===receipts[example || 'send'])
    const batch=recorded || (!example && state?.batches.findLast(b=>b.functionAccount))
    show(demo,Boolean(batch))
    if(batch){
      demo.href='#explorer/'+batch.post
      demo.textContent=example?'See this example in Explorer →':recorded?'See a 1 A transfer in Explorer →':'Inspect a run in Explorer →'
    }
  }
  const report=(text,error=false)=>{
    message.textContent=text
    message.className=error?'error':'good'
  }
  const stale=()=>!review || review.root!==state?.root || review.user!==live.wallet ||
    review.compiled.text!==functionSource(code.value) || live.pending || page!=='builder' || busy
  function change(keepStatus=false){
    if (dialog.open) dialog.close()
    review=null
    report('')
    if(!keepStatus && !busy && !live.pending){
      $('#progress').textContent=''
      show(receipt,false)
    }
    example=Object.keys(examples).find(name=>functionSource(code.value)===examples[name])
    exampleReceipt()
    $('#code-tip').textContent=guides[example]?.result || (code.value?'Up to eight calls. Send or withdraw everything you mint.':defaultTip)
    show($('#active-guide'),Boolean(example))
    if (example) $('#active-guide').href='#guide/'+example
    for(const el of $$('[data-example]')) el.setAttribute('aria-pressed',String(example===el.dataset.example))
  }
  const replace=editor(code,change)
  if(deployment.localTest) $('#deploy-function').textContent='Deploy & run on Anvil'
  interfaces()
  function display(){
    if (page!=='builder') return
    const locked=Boolean(compiling || (busy && live.wallet) || live.pending)
    code.readOnly=locked
    for(const el of $$('#snippets button,[data-example],#reset-function,#check-code')) el.disabled=locked
    check.textContent=compiling?'Compiling…':'Check code'
    button.disabled=locked || busy || !state || state.readOnly || Boolean(live.wallet && live.keyProblem())
    button.textContent=state?.readOnly?'Read-only site':!live.wallet?'Connect & review':'Review transaction'
    exampleReceipt()
  }
  async function compile(forReview){
    if(compiling || live.pending) return
    const text=functionSource(code.value), address=state?.user?.address, root=state?.root
    if (!code.value.trim()) return report('Write a call between the braces or choose an example.',true)
    compiling=true
    display()
    report('Compiling in this browser…')
    try {
      const compiled=await compileFunction(text,deployment,state)
      if(!forReview){
        report('Compiled successfully. '+(state?.readOnly?'This site is read-only.':
          live.wallet?'Review the transaction to check the calls and balances.':'Connect your wallet to check the calls and balances.'))
        return
      }
      if(address!==state?.user?.address || root!==state?.root) throw new Error('Account changed. Review again.')
      report('Checking calls against the current L2 state…')
      review=await live.reviewFunction(compiled)
      if (stale()) throw new Error('The review is out of date. Try again.')
      reviewContent(review,state)
      report('')
      dialog.showModal()
      dialog.scrollTop=0
    } catch (error) {
      report(error.message,true)
      const location=/^Line (\d+)/.exec(error.message)
      if(location){
        const lines=code.value.split('\n')
        const index=Math.max(0,Math.min(lines.length-1,Number(location[1])-2))
        const start=lines.slice(0,index).join('\n').length+(index?1:0)
        code.focus()
        code.setSelectionRange(start,start+(lines[index]?.length??0))
      }
    } finally {compiling=false;display()}
  }
  check.onclick=()=>compile(false)
  button.onclick=async()=>{
    if (!code.value.trim()) return compile(true)
    if (!live.wallet) await perform('connect')
    if (live.wallet && !live.pending && page==='builder') await compile(true)
  }
  dialog.onclose=()=>{review=null}
  $('#deploy-function').onclick=()=>{
    const intent=review
    const changed=stale()
    dialog.close()
    if(changed) return report('The review is out of date. Try again.',true)
    report('')
    show(receipt,false)
    perform('solidity',1n,intent)
  }
  function render(next){
    const changed=next.state?.user?.address!==state?.user?.address
    ;({page,state,busy}=next)
    if (changed) show(receipt,false)
    if(dialog.open && (changed || stale())) dialog.close()
    display()
  }
  function settled(batch,data,transfer){
    const head=node('div','row')
    head.append(node('h2','','Function executed'),txLink(batch))
    const reads=batch.entries.flatMap(e=>e.steps.filter(s=>s.call?.method?.startsWith('balanceOf('))
      .map(s=>format(s.call.result,18)+' '+(s.call.args[0]===deployment.tokenA.toLowerCase()?'A':'B')))
    const detail=(deployment.localTest?'Local block ':'Chiado block ')+numbered(batch.block)+' · Batch '+(data.index+1)+' · '+batch.entries.length+' L2 call'+(batch.entries.length===1?'':'s')+
      (reads.length?' · Balance reads returned '+reads.join(' → '):'')
    const effect=batch.preRoot===batch.settledRoot?'The L2 state root stayed the same.':'The L2 state root changed.'
    receipt.replaceChildren(head,node('p','',detail),node('p','','Your wallet posted one batch to EEZ and ran the function in the same transaction. '+effect))
    if(data.receipt.submittedSource===examples.check) receipt.append(node('p','',reads.length===1?
      'The proxy met the 1 A minimum on its own. Solidity skipped the second read.':
      'The proxy had less than 1 A. The second read confirmed the ML-DSA balance covered the difference.'))
    for (const row of batch.balances.filter(r=>r.before!==r.settled)){
      const owner=row.address===data.user.address.toLowerCase()?'Your ML-DSA account':
        row.address===data.proxy.address.toLowerCase()?'Your wallet proxy':row.address
      const token=row.token===deployment.tokenA.toLowerCase()?' A':' B'
      receipt.append(node('p','',owner+' on L2 · '+format(row.before,18)+token+' → '+format(row.settled,18)+token))
    }
    for (const step of batch.plan.filter(s=>s.op===4))
      receipt.append(node('p','','Your Chiado wallet received '+format(step.amount,18)+' '+step.token+' on L1.'))
    const links=node('div','receipt-links')
    const verify=node('span'), account=node('span')
    const checkedSource=async()=>{
      // Only restore or publish saved text if it still compiles to the code
      // reviewed by this wallet and confirmed in the Chiado receipt.
      const compiled=transfer?.compiled??await compileFunction(data.receipt.submittedSource,deployment,data)
      await live.checkSource(batch,compiled)
      if (!transfer && !compiling && !code.value && !receipt.hidden && receipt.contains(head)) {
        replace(compiled.text,true)
      }
      return compiled.input
    }
    if(!deployment.localTest) {
      links.append(external('Contract ↗',explorer(batch.program)),verify,account)
      verification(batch,batch.program,'Function',verify,checkedSource)
      verification(batch,batch.functionAccount,'Account',account,async()=>{
        const result=await fetch('./function-account.json',{redirect:'error'})
        if (!result.ok) throw new Error('Account source unavailable.')
        return result.json()
      })
    } else {
      links.append('Local test. Public verification skipped.')
      if (!transfer) checkedSource().catch(()=>links.append(' Could not restore the submitted function.'))
    }
    receipt.append(node('code','destination',batch.program),links)
    show(receipt,true)
    if(page==='builder') receipt.scrollIntoView({block:'nearest'})
  }
  function load(name){
    if(!Object.hasOwn(examples,name) || code.readOnly) return
    replace(examples[name])
  }
  return {render,settled,load}
}
