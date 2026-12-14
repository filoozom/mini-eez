// Join a canonical L1 receipt with an independently replayed MinEEZ batch.
// Only classify events from the expected contract. In particular a user's
// freshly deployed program can emit arbitrary topics of its own.
const posted='0x70159c08b708a43c8e97ba2da7378cf59ee0b44dab6d764121b8079183ea477f'
const performed='0x8945ae7d1ab7f670bc04e5b87613a2ac6904a559769517d220308f4f22cd1b66'
const consumed='0xa17dc82da628b280737819918ee433b966773121ff974c081d8cbac4c6199d7d'
const gateway='0xdde7ee78c68677e0267cd245020f3c334b842c9b03a282260e162b1310732a93'
const executed='0x13117df1bfa4031c50e736b6a42314ca762d41a74c700783dfa2651c18f32ce0'
const legacy='0xc5c2f776f28b49f033ae85d2587d9482f37236c6f58e5ef2d08ab62927b8a486'
const balanceRead='0x2cfaa52f0440a20a6a9fcfd77b927d2266c85606181dbf913532d7fb9c309fbb'
const legacyRead='0xef8661bbfdbfadd52ef62de02c6c425c7ee11a1fd846bd49d36c11a4d563fa5d'
const transfer='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const approval='0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925'

export const methods={
  '0xec2c0c4e':'deployFunction', '0x1ed2dde8':'deployAndRun', '0xf66e9ca3':'postAndDeposit',
  '0x3cfc839e':'postAndSwap', '0x68c2a86f':'postSwap', '0xee0e0134':'pay', '0x3641e660':'topUpPair'
}
const word=n=>BigInt(n).toString(16).padStart(64,'0')
const topic=n=>'0x'+word(n)
const address=word=>'0x'+word.slice(-40)
const check=ok=>{if(!ok) throw new Error('The Chiado receipt does not match the replayed batch.')}

// For a function, cross-check the actual L1 token movements and the value
// returned to Solidity, in the same order as the factory's execution plan.
function checkPlan(b,events,logs){
  const account=(b.functionAccount || b.program).toLowerCase()
  const relevant=events.filter(e=>e.kind==='entry' ||
    ((e.kind==='transfer' || e.kind==='approval') &&
      (e.from===account || e.to===account || (e.from===b.vault && e.to===b.wallet))))
  let cursor=0
  for(const [i,step] of b.plan.entries()){
    const movement=(kind,from,to)=>{
      const e=relevant[cursor++]
      check(e?.kind===kind && e.token===step.token && e.amount===step.amount && e.from===from && e.to===to)
    }
    if(step.op===0) {
      movement('transfer',address(topic(0)),account)
      continue
    }
    if(step.op===1) {
      movement('approval',account,b.vault)
      movement('transfer',account,b.vault)
    }
    const event=relevant[cursor++]
    check(event?.kind==='entry')
    if(step.op===2) {
      const {call}=b.entries[event.entry].steps[0]
      // The next program in a smart wallet receipt can use this same
      // account, step number and balance again. Match only this run.
      const reads=logs.filter(l=>l.index>(b.previousGatewayLog??-1) && l.index<b.programLog &&
        l.address===account && l.topics[0]===(b.functionAccount?balanceRead:legacyRead)
        && l.topics[1]===topic(i))
      const [read]=reads
      check(reads.length===1 && read.index>event.index && read.index<(relevant[cursor]?.index ?? b.programLog)
        && read.topics[2]===topic(call.args[0]) && read.topics[3]===topic(call.args[1])
        && read.data===topic(call.result))
      event.readLog=read.index
    }
    if(step.op===4) movement('transfer',b.vault,b.wallet)
  }
  check(cursor===relevant.length)
}

export async function verifiedReceipt(receipt,b,inventory,run){
  const {logs}=receipt
  check(receipt.chainId===b.chainId && receipt.hash===b.post && receipt.block===b.block &&
    receipt.blockHash===b.blockHash && Array.isArray(logs) && logs.length &&
    Number.isSafeInteger(receipt.timestamp) && receipt.timestamp>=0 && receipt.timestamp<8640000000000 &&
    [receipt.from,receipt.to].every(a=>/^0x[\da-f]{40}$/i.test(a)) &&
    [receipt.value,receipt.gasPrice,receipt.gasUsed].every(n=>/^\d{1,78}$/.test(n)))
  const dataHash=code=>run({action:'codeHash',code})
  const events=[]
  const rid=topic(b.rollupId)
  let rootIndex=0,consumedIndex=0,seenPost=false,seenGateway=false,seenProgram=false,previous=-1
  const queue=b.entries.filter(e=>e.kind==='deferred')
  for(const {index,address:emitter,topics,data} of logs){
    check(Number.isSafeInteger(index) && index>previous)
    previous=index
    // A wallet may submit several gateway calls in one transaction. Their
    // receipt is shared, but each batch ends at its own BrowserBatch log.
    if(index<=(b.previousGatewayLog??-1) || (b.moreInTransaction && index>b.gatewayLog)) continue
    const [type,a,c,d]=topics
    if(emitter===b.poster && type===gateway) {
      check(!seenGateway && seenPost && index===b.gatewayLog && topics.length===2 &&
        a===topic(b.wallet) && await dataHash(data)===b.gatewayDataHash)
      seenGateway=true
      events.push({kind:'settled',index})
    } else if(emitter===b.poster && type===(b.functionAccount?executed:legacy)){
      check(!seenProgram && seenPost && index===b.programLog && topics.length===4 &&
        a===topic(b.wallet) && c===topic(b.program) && d===b.programNonce && await dataHash(data)===b.programDataHash)
      seenProgram=true
    } else if(emitter===b.registry && type===posted &&
        data===b.sharedPublicInput+word(64)+word(1)+word(b.rollupId)){
      check(!seenPost && topics.length===1)
      seenPost=true
      events.push({kind:'posted',index})
    } else if(emitter===b.registry && type===consumed && c===rid){
      const e=queue[consumedIndex++]
      check(seenPost && !seenGateway && e && topics.length===4 && data==='0x' && e.consumptionLog===index &&
        e.proxyEntryHash===a && topic(e.queueIndex)===d && e.consumer===b.post)
    } else if(emitter===b.registry && type===performed && a===rid){
      const e=b.entries[rootIndex]
      check(!seenGateway && e && topics.length===2 && data.length===130 && data.slice(0,66)===e.after &&
        (e.kind==='deferred'?seenPost && e.consumptionLog<index && queue[consumedIndex-1]===e:!seenPost))
      events.push({kind:'entry',index,entry:rootIndex++})
    } else if(type===transfer || type===approval){
      const token=inventory.find(t=>t.token===emitter)?.symbol
      if(!token) continue
      check(topics.length===3 && data.length===66 && a===topic(address(a)) && c===topic(address(c)))
      events.push({kind:type===transfer?'transfer':'approval',index,token,from:address(a),to:address(c),
        amount:String(BigInt(data))})
    }
  }
  check(seenGateway && rootIndex===b.entries.length && consumedIndex===queue.length && seenProgram===Boolean(b.program))
  if(b.program) checkPlan(b,events,logs)
  return {...receipt,events}
}

export async function fetchReceipt(b,inventory,run){
  const result=await fetch('/api/receipt?tx='+b.post,{cache:'no-store',signal:AbortSignal.timeout(25000)})
  if(!result.ok) throw new Error('The Chiado receipt is unavailable.')
  return verifiedReceipt(await result.json(),b,inventory,run)
}
