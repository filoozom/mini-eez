// Sourcify v2. A successful response must identify this chain, this address
// and an exact runtime match. A verification retry never posts a transaction.
const base='https://sourcify.dev/server/v2/'
const exact=(row,address)=>row?.runtimeMatch==='exact_match' && Number(row.chainId)===10200 &&
  row.address?.toLowerCase()===address.toLowerCase()

// Explorer loads source only on request. Match the deployed bytes from the
// verification record to the hash emitted by the factory on this transaction.
export async function verifiedFunction(batch,run) {
  const url=base+'contract/10200/'+batch.program+'?fields=sources,runtimeBytecode'
  const resp=await fetch(url,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(15000)})
  if (!resp.ok) throw new Error('Verification unavailable.')
  const row=await resp.json()
  const code=row.runtimeBytecode?.onchainBytecode
  const source=row.sources?.['Function.sol']?.content
  if (!exact(row,batch.program) || typeof source!=='string' || source.length>5000 ||
      typeof code!=='string' || !/^0x[0-9a-f]+$/i.test(code) || code.length>49154 ||
      await run({action:'codeHash',code})!==batch.runtimeHash)
    throw new Error('No matching verified function.')
  return source
}

export async function verifySource(address,hash,source) {
  async function get(path,options={}) {
    const response=await fetch(base+path,{...options,redirect:'error',credentials:'omit',
      cache:'no-store',signal:AbortSignal.timeout(20000)})
    if (!response.ok && response.status!==404) throw new Error('Verification unavailable.')
    return response.json()
  }
  const lookup=async()=>exact(await get('contract/10200/'+address),address)
  if (await lookup()) return true
  const ticket=await get('verify/10200/'+address,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({...source,creationTransactionHash:hash})})
  if (!/^[0-9a-f-]{36}$/i.test(ticket.verificationId)) throw new Error('Missing verification ID.')
  for (let i=0;i<20;i++){
    await new Promise(resolve=>setTimeout(resolve,2400))
    const report=await get('verify/'+ticket.verificationId)
    if (exact(report.contract,address)) return true
    if (report.isJobCompleted) break
  }
  return lookup()
}
