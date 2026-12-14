import {$, $$, format, numbered, short, show, node, copyButton} from './ui.mjs'
import {setupArchitecture,exampleMenu,guidePage} from './architecture.mjs'
import {renderSTF} from './stf.mjs'
import {guides} from './guides.mjs'
import {explorer,loadingExplorer} from './explorer.mjs'
import {networkSession} from './wallet.mjs'
import {setupBuilder,setupMove} from './builder.mjs'
import {setupNative} from './native.mjs'
import deployment from './deployment.mjs'

const live=networkSession(deployment,run)
const keyProblem=()=>live.wallet && live.keyProblem()
const textError=e=>e.code===4001?'Wallet request declined.':(e.message || 'Please try again.').slice(0,240)
let page,state,busy=false
// The worker replays Chiado events, builds the L2 batch and verifies the attestation.
let worker, sequence = 0
const waiting = new Map()
function run(command) {
  if (!worker) {
    worker = new Worker(new URL('./rollup.mjs', import.meta.url), {type:'module'})
    worker.onmessage = ({data}) => {
      const job = waiting.get(data.id)
      if (!job) return
      if (data.error) job.reject(new Error(data.error))
      else job.resolve(data.value)
      waiting.delete(data.id)
    }
    worker.onerror = () => {
      for (const job of waiting.values()) job.reject(new Error('The rollup worker stopped. Reload the page to retry.'))
      waiting.clear()
    }
  }
  return new Promise((resolve,reject) => {
    const id = ++sequence
    waiting.set(id, {resolve,reject})
    worker.postMessage({id, command})
  })
}

const pages={overview:$('#home'),architecture:$('#home'),stf:$('#stf'),builder:$('#builder'),guide:$('#guide'),explorer:$('#activity')}
const description=$('#session-description').textContent
setupArchitecture()
exampleMenu()
const builder=setupBuilder(live,perform)
const native=setupNative(live,perform)
const move=setupMove(live,perform)
if(deployment.localTest) $('#network-name').textContent='Local Anvil'

function render(){
  const connected=Boolean(live.wallet && state?.user && state?.proxy)
  const [,start,operation]=routeParts()
  const onL2=page==='builder' && start==='l2'
  $('#builder').dataset.start=onL2?'l2':'l1'
  $('#builder-heading').textContent=onL2?'Run an L2 function':'Write a Solidity function'
  for(const a of $$('.builder-side a')){
    if(a.id===(onL2?'start-l2':'start-l1')) a.setAttribute('aria-current','page')
    else a.removeAttribute('aria-current')
  }
  for(const section of $$('#solidity-lab,#code-lab > details:not(#native-how)')) show(section,!onL2)
  show($('#native-lab'),onL2)
  show($('#native-how'),onL2)
  show($('#wallet'),page==='builder')
  show($('#open-app'),page!=='builder')
  $('#wallet').textContent=live.wallet?'Disconnect '+short(live.wallet):'Connect wallet'
  for(const button of $$('#wallet,#refresh,#refresh-activity,#check-key,#check-pending')) button.disabled=busy
  show($('#check-pending'),Boolean(live.pending))
  $('#session-description').textContent=onL2?(state?.readOnly?
    'Read-only site. Explore the operations and balances of previous L2 transactions.':
    'Choose a fixed sequence of operations. Your browser key signs on MinEEZ. Your wallet pays Chiado gas.'):
    state?.readOnly?'Read-only site. Compile in your browser and explore previous runs for free.':description
  show($('#identity'),connected)
  if(connected){
    for(const [who,addr,copy] of [['user','account-id','copy-address'],['proxy','proxy-id','copy-proxy']]){
      const {address,a,b}=who==='proxy'?(state.account || state.proxy):state.user
      const name=who==='user'?'browser':'proxy'
      if($('#'+addr).textContent!==address) $('#key-result').textContent=''
      $('#'+addr).textContent=address
      copyButton($('#'+copy),address,name+' L2 address','Copy address')
      $('#'+name+'-history').href='#explorer/address/'+address
      const balance=$('#'+name+'-balance')
      balance.textContent=format(a)+' A · '+format(b)+' B'
      balance.title=format(a,18)+' A · '+format(b,18)+' B'
    }
    const problem=keyProblem()
    $('#identity-origin').textContent=problem?'Key unavailable.':live.newKey?'New key in this browser.':'Saved in this browser.'
    if(problem){
      $('#key-result').textContent=problem
      $('#key-result').className='key-error'
    }
  } else {
    for(const el of $$('#key-result,#account-id,#proxy-id,#identity-origin,#browser-balance,#proxy-balance')) el.textContent=''
    for(const el of $$('#browser-history,#proxy-history')) el.removeAttribute('href')
    for(const el of $$('#copy-address,#copy-proxy')) { el.onclick=null; el.title=''; el.removeAttribute('aria-label') }
  }
  const info=$('#wallet-info')
  info.replaceChildren('Rollup '+deployment.rollupId)
  if(state){
    const link=node('a','text',state.batches.length+' posted batches')
    link.href='#explorer'
    info.append(' · ',link,' · Through block '+numbered(state.l1Block))
  }
  if(!deployment.localTest){
    const faucet=node('a','text','Get test xDAI ↗')
    faucet.href='https://faucet.gnosischain.com/?chain=chiado'
    faucet.target='_blank'
    faucet.rel='noopener noreferrer'
    info.append(' · ',faucet)
  }
  builder.render({state,page:onL2?'native':page,busy})
  native.render({state,busy,onL2,operation})
  move.render(state,busy)
  if(page==='stf') renderSTF(state,routeParts()[1],$('#network').dataset.state==='failed')
}

function routeParts(){
  let parts=location.hash.slice(1).split('/')
  if(parts[0]==='chiado') parts=parts.slice(1)
  return parts
}

function navigate(){
  const parts=routeParts()
  let [route,id]=parts
  // Retain links to receipts from older clients. There is only one action screen.
  if(route==='activity') route='explorer'
  if(['transfer','swap','layers','multicall'].includes(route) || location.hash==='#chiado') {
    route='builder'
    id=null
    history.replaceState(null,'','#builder')
  }
  if(route==='guide' && !Object.hasOwn(guides,id)) route='builder'
  const switchingExample=page==='stf' && route==='stf'
  page=Object.hasOwn(pages,route)?route:'overview'
  for(const dialog of $$('dialog[open]')) dialog.close()
  for(const section of new Set(Object.values(pages))) show(section,section===pages[page])
  for(const a of $$('nav a')){
    if(a.hash==='#'+(page==='stf'?'architecture':page)) a.setAttribute('aria-current','page')
    else a.removeAttribute('aria-current')
  }
  if(page==='guide') guidePage(id)
  document.title='MinEEZ · '+(page==='guide'?guides[id].title:
    {builder:id==='l2'?'L2 functions':'Solidity builder',stf:'State transition function',explorer:'Explorer',architecture:'How it works',overview:'Synchronous rollup'}[page])
  render()
  if(page==='builder' && Object.hasOwn(guides,id)){
    builder.load(id)
    history.replaceState(null,'','#builder')
  }
  if(page==='explorer') {
    if(state) explorer(state,parts.slice(1),run)
    else loadingExplorer()
  } else $('#batch-detail').replaceChildren()
  if(page==='architecture') $('#architecture').scrollIntoView()
  else if(page==='stf' && id==='account' && !switchingExample) $('#stf-examples').scrollIntoView()
  else if(route!=='content' && !switchingExample) window.scrollTo(0,0)
  if(!state && !busy && ['builder','explorer','stf'].includes(page)) perform('start')
}

function progress(text,hash){
  const area=$('#progress')
  area.textContent=text
  if(hash){
    const a=node('a','text',' '+short(hash))
    if(!deployment.localTest){
      a.href='https://gnosis-chiado.blockscout.com/tx/'+hash
      a.target='_blank'
      a.rel='noopener noreferrer'
    }
    area.append(a)
  }
}

async function perform(action,n,review){
  if(busy) return
  const read=['start','connect','disconnect','refresh'].includes(action)
  if(!read && live.pending) ({action,n}=live.pendingAction)
  busy=true
  show($('#failure'),false)
  $('#network').dataset.state='loading'
  if(action==='disconnect'){live.disconnect();state=null}
  progress(read?(action==='connect'?'Connect your Chiado wallet to continue.':'Reading the rollup…'):'Building the batch…')
  render()
  try {
    state=action==='connect'?await live.connect():read?await live.refresh():await live.post(action,n,progress,review)
    if(!read) {
      const latest=state.batches[state.index]
      if(action==='solidity' || action==='persistent') builder.settled(latest,state,review)
      else if(action==='pay') move.settled(latest,state)
      else native.settled(latest,state,action)
      progress('Settled in block '+numbered(latest.block)+'.',latest.post)
    } else if(live.pending) progress('Check the pending receipt before posting again. This will not send another transaction.',live.pending)
    else progress('')
    $('#network').dataset.state='ready'
    if(page==='explorer') explorer(state,routeParts().slice(1),run)
  } catch(error) {
    $('#network').dataset.state=state?'ready':'failed'
    if(!state || page==='explorer'){
      $('#failure p').textContent=textError(error)
      show($('#failure'),true)
      progress('')
    } else progress(textError(error),live.pending)
  } finally {busy=false;render()}
}

for(const el of $$('.close,.cancel')) el.onclick=()=>el.closest('dialog').close()
// Switch back to a read-only view if the extension changes the active account or chain.
const invalidate = async () => {
  if (busy || !live.wallet) return
  for (const dialog of $$('dialog[open]')) dialog.close()
  await perform('disconnect')
  if (!live.wallet && state) progress('Wallet changed. Connect again to use the selected account.')
}
window.ethereum?.on?.('accountsChanged',accounts => {
  if (accounts?.[0]?.toLowerCase() !== live.wallet?.toLowerCase()) invalidate()
})
window.ethereum?.on?.('chainChanged',chain => { if (Number(chain) !== 10200) invalidate() })
window.ethereum?.on?.('disconnect',invalidate)
$('#wallet').onclick = () => perform(live.wallet ? 'disconnect' : 'connect')
$('#check-key').onclick = async () => {
  const address = $('#account-id').textContent
  const result = $('#key-result')
  $('#check-key').disabled = true
  result.className = ''
  result.textContent = 'Checking your saved ML-DSA key…'
  try {
    const checked = await live.checkKey()
    if (checked !== address || $('#account-id').textContent !== address) return
    result.className = 'good'
    result.textContent = 'Key verified locally. No gas used. Compare this address with the one you saved to confirm it’s the same account.'
  } catch (error) {
    if ($('#account-id').textContent !== address) return
    result.className = 'key-error'
    result.textContent = textError(error)
  } finally { render() }
}
// A second tab or browser settings can clear the saved key while this page is open.
function checkStorage() {
  if (!keyProblem()) return
  for (const dialog of $$('dialog[open]')) dialog.close()
  render()
}
window.addEventListener('storage',checkStorage)
window.addEventListener('focus',checkStorage)
$('#refresh').onclick = $('#refresh-activity').onclick = () => perform('refresh')
$('#check-pending').onclick = () => perform('resume')
$('.skip').onclick = event => {
  event.preventDefault()
  $('#content').focus()
  $('#content').scrollIntoView()
}
$('#retry').onclick = () => {
  if (!state) { worker?.terminate(); worker = null }
  perform('start')
}
window.addEventListener('hashchange', navigate)
navigate()
