import {$, node, icon, press} from './ui.mjs'
import {examples} from './solidity.mjs'
import {guides,shared,receipts,spending} from './guides.mjs'
import deployment from './deployment.mjs'

const stages=[
  ['approve','Post batch','Chiado · L1','Prepare the calls',
    'Your browser compiles the function and works out which L2 calls it needs. A test attester signs their results. Your wallet starts one transaction. The factory deploys the function and posts this batch to EEZ.',
    'eez.postAndVerifyBatch(batch)','EEZ checks the attestation and prepares three results.'],
  ['mint','Mint','Chiado · L1','Get one test A',
    'The function asks a faucet for one test token. A new account holds it just for this run. The faucet is on Chiado, so this step uses no L2 entry.',
    'l1.mint(A, ONE)','The run account now holds 1 A on Chiado.'],
  ['vault','Deposit','Chiado → MinEEZ','Lock on L1, credit on L2',
    'The vault locks 1 A on Chiado. It calls the MinEEZ bridge through an EEZ proxy. This consumes the first L2 entry and credits the temporary account.',
    'l1.deposit(A, ONE)','1 A on L2 is backed by 1 A in the Chiado vault.'],
  ['read','Read','MinEEZ → Chiado','Use the L2 return value',
    'Solidity reads the balance it just created. EEZ matches this request to the second prepared call and returns 1 A immediately. The function can use that number on its next line.',
    'uint256 n = l2.balanceOf(A, msg.sender)','n holds the deposit amount. This read leaves balances unchanged.'],
  ['ledger','Send','MinEEZ · L2','Choose who can spend next',
    'The last entry moves 1 A to the browser’s L2 account. The ML-DSA key can authorize a future L2 transfer. Change the recipient to walletProxy to require a Chiado wallet call for every future spend.',
    'l2.transfer(A, browser, n)','The vault keeps 1 A locked. The temporary account ends empty.']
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

const receiptLink=(label,key)=>link(label,deployment.localTest?
    'https://gnosis-chiado.blockscout.com/tx/'+receipts[key]:'#explorer/'+receipts[key])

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
  if(g.follow){
    steps.append(node('h2','','See how the next payment works'))
    for (const key of g.follow) {
      const {label,detail}=spending[key]
      steps.append(node('p','',detail),receiptLink(label+' →',key))
    }
  }
  steps.append(node('h2','','Try a variation'),node('p','',g.change),node('p','',g.caution))
  const code=node('aside')
  code.append(node('h2','','Who can spend next?'),node('p','',g.next),node('pre','guide-code',examples[name]),
    node('p','guide-note','Inside this function, msg.sender is the temporary account. browser is the ML-DSA address. walletProxy is the L2 address controlled by your wallet.'),
    node('h2','','Run it'),node('p','',shared.run),link('Load in builder →','#builder/'+name,'button primary'))
  const more=node('div','guide-more')
  more.append(node('h2','','What EEZ does'),node('p','',shared.eez),node('p','',shared.limits))
  const related=node('div','guide-links')
  related.append(link('Compare with '+guides[g.compare].title+' →','#guide/'+g.compare),
    link('All examples','#builder'))
  grid.append(steps,code)
  $('#guide').replaceChildren(top,hero,grid,more,related)
}
