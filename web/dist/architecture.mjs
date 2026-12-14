import {$, node, icon, press} from './ui.mjs'
import {examples} from './solidity.mjs'
import {guides,shared,demos,receipts,spending} from './guides.mjs'
import deployment from './deployment.mjs'

const stages=[
  ['approve','Post batch','Chiado · L1','Prepare the calls',
    'Your browser compiles the function and discovers its L2 calls. A test attester signs the batch. In one wallet transaction the factory deploys your function and posts this batch to EEZ.',
    'eez.postAndVerifyBatch(batch)','EEZ checks the attestation and prepares four results.'],
  ['read','Read','MinEEZ → Chiado','Remember the starting balance',
    'The ledger returns the balance of your wallet on L2. Solidity saves that number so the function can keep your existing funds intact.',
    'uint256 start = l2.balanceOf(A, msg.sender)','This first read returns before the next line runs.'],
  ['mint','Mint','Chiado · L1','Get one test A',
    'The faucet mints an ERC-20 test token to your wallet’s account contract. This step happens on Chiado and uses no L2 entry.',
    'l1.mint(A, ONE)','The account can now deposit 1 A.'],
  ['vault','Deposit','Chiado → MinEEZ','Lock on L1, credit on L2',
    'The vault locks 1 A on Chiado. Through EEZ it asks the MinEEZ bridge to credit your wallet on L2.',
    'l1.deposit(A, ONE)','The L2 ledger now holds one more A for your wallet.'],
  ['read','Read again','MinEEZ → Chiado','Measure the increase',
    'The second read sees the deposit. Solidity subtracts the starting balance to find out exactly how much the function received.',
    'uint256 added = l2.balanceOf(A, msg.sender) - start','The difference is exactly 1 A.'],
  ['ledger','Send','MinEEZ · L2','Choose who can spend next',
    'The function sends the increase to the browser’s ML-DSA account. That key can authorize a future transfer directly on L2. Leaving the deposit in your wallet account would require a new Chiado call to spend it.',
    'l2.transfer(A, browser, added)','The vault keeps 1 A locked. Your wallet keeps its starting L2 balance.']
]

export function setupArchitecture() {
  let selected=0
  function select(index){
    selected=index
    const [,,layer,title,explanation,method,result]=stages[index]
    press('.step','step',String(index))
    $('#step-location').textContent=(index+1)+' of '+stages.length+' · '+layer
    $('#step-title').textContent=title
    $('#step-text').textContent=explanation
    $('#step-code').textContent=method
    $('#step-result').textContent=result
    $('#step-advance').textContent=index===stages.length-1?'Start again':'Next step →'
  }
  $('#route-flow').replaceChildren(...stages.map(([symbol,name],i)=>{
    const step=node('button','step'), box=node('span','icon')
    box.append(icon(symbol))
    step.append(box,node('span','',name))
    step.dataset.step=i
    step.onclick=()=>select(i)
    return step
  }))
  $('#step-advance').onclick=()=>select((selected+1)%stages.length)
  $('#proxy-round-trip').append('In two separate transactions, an ML-DSA key ',
    receiptLink('withdrew 0.25 A to its Chiado proxy','toL1'),' and then ',
    receiptLink('approved the vault and deposited it back on L2','toL2'),'.')
  select(0)
}

function link(text,href,style='text'){
  const a=node('a',style,text)
  a.href=href
  return a
}

export function exampleMenu(){
  const list=$('#example-list')
  for(const [name,guide] of Object.entries(guides)){
    const row=node('div','example-row'), n=node('span','example-number',String(list.children.length+1).padStart(2,'0'))
    const button=node('button','example-choice'), text=node('span')
    button.type='button'
    button.dataset.example=name
    button.setAttribute('aria-pressed','false')
    button.setAttribute('aria-label','Load '+guide.title)
    text.append(node('b','',guide.title),node('small','',guide.summary))
    button.append(n,text)
    const doc=link('Guide','#guide/'+name,'example-guide text')
    doc.setAttribute('aria-label','Read the guide for '+guide.title)
    row.append(button,doc)
    list.append(row)
  }
}

const receiptLink=(label,key)=>{
  const id=demos[key] || (['toL1','toL2'].includes(key) && receipts[key])
  if(!id) return document.createDocumentFragment()
  return link(label,deployment.localTest?'https://gnosis-chiado.blockscout.com/tx/'+id:'#explorer/'+id)
}

export function guidePage(name){
  const g=guides[name]
  const top=node('div','guide-links')
  top.append(link('← Back to builder','#builder'),link('Load example →','#builder/'+name,'button primary small'))
  const hero=node('div','guide-heading')
  hero.append(node('div','eyebrow','Example '+(Object.keys(guides).indexOf(name)+1)+' of '+Object.keys(guides).length),
    node('h1','',g.title),node('p','lead',g.result),
    receiptLink('See this run on Chiado · No wallet needed →',name))
  const grid=node('div','guide-grid')
  const steps=node('article'), list=node('ol','guide-steps')
  for(const [layer,label,body] of g.steps){
    const row=node('li')
    row.append(node('span','micro',layer),node('h3','',label),node('p','',body))
    list.append(row)
  }
  steps.append(node('h2','','Follow the calls'),list,node('h2','','What to look for in Explorer'),node('p','',g.evidence))
  steps.append(receiptLink('Open the Chiado receipt →',name))
  if (['proxy','spend','redeem'].includes(name)){
    const compare=node('p')
    compare.append(link('See this account across three runs →','#stf/account'))
    steps.append(compare)
  }
  if(g.follow?.some(key=>demos[key])){
    steps.append(node('h2','','See how the next payment works'))
    for (const key of g.follow) {
      if(!demos[key]) continue
      const {label,detail}=spending[key]
      steps.append(node('p','',detail),receiptLink(label+' →',key))
    }
  }
  steps.append(node('h2','','Try a variation'),node('p','',g.change),node('p','',g.caution))
  const code=node('aside')
  code.append(node('h2','','Who can spend next?'),node('p','',g.next),node('pre','guide-code',examples[name]),
    node('p','guide-note','Inside the function, msg.sender and walletProxy both mean your wallet’s reusable L2 account. browser is the ML-DSA address.'),
    node('h2','','Run it'),node('p','',shared.run),link('Load in builder →','#builder/'+name,'button primary'))
  const more=node('div','guide-more')
  more.append(node('h2','','What EEZ does'),node('p','',shared.eez),node('p','',shared.limits))
  const related=node('div','guide-links')
  related.append(link('Compare with '+guides[g.compare].title+' →','#guide/'+g.compare),
    link('All examples','#builder'))
  grid.append(steps,code)
  $('#guide').replaceChildren(top,hero,grid,more,related)
}
