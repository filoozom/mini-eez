import {quote} from './ui.mjs'

const address = x => /^0x[0-9a-f]{40}$/i.test(x)
const sleep = n => new Promise(resolve => setTimeout(resolve, n))
const hex = data => '0x' + Array.from(data, b => b.toString(16).padStart(2,'0')).join('')
const layers = kind => kind === 'release' || kind === 'return' || kind === 'withdraw'
const payment = kind => kind === 'pay' || kind === 'topup'
const solidity = kind => kind === 'solidity' || kind === 'persistent'
const sending = kind => kind === 'transfer' || payment(kind)

export function networkSession(deployment, run, options={}) {
  const origin = options.origin || location.origin
  const getWallet = () => options.provider || window.ethereum
  let wallet, seed, state, snapshot, pending, newKey

  // Preserve the original storage namespace. A key check must never create a new account.
  const storageKey = () => 'eez-mini:account:' + deployment.vault + ':' + wallet.toLowerCase()
  const storedSeed = () => options.seed ?? localStorage.getItem(storageKey())
  function keyProblem() {
    try {
      if (wallet && seed && storedSeed() === seed) return ''
    } catch { return 'Site storage is unavailable. Check your browser settings before using this L2 account.' }
    return 'The saved L2 key changed or is missing. Reconnect and compare your L2 address.'
  }
  function requireSavedKey() {
    const problem = keyProblem()
    if (problem) throw new Error(problem)
  }
  async function checkKey() {
    requireSavedKey()
    const {address} = await run({action:'checkKey'})
    requireSavedKey()
    if (address !== state?.user?.address) throw new Error('The local key does not match the displayed L2 address.')
    return address
  }

  // Keep the receipt and, only after submission, the public function text for
  // verification. No wallet credentials, signed calls or drafts go in this record.
  // Recovering a receipt must never send another transaction.
  const pendingKey = () => 'eez-mini:pending:' + deployment.gateway.toLowerCase() + ':' + wallet.toLowerCase()
  function remember(value) {
    pending = value
    try {
      if (value) globalThis.sessionStorage?.setItem(pendingKey(),JSON.stringify(value))
      else globalThis.sessionStorage?.removeItem(pendingKey())
    } catch { /* Memory still protects this session if storage is unavailable. */ }
  }
  function restore() {
    try {
      const saved = JSON.parse(globalThis.sessionStorage?.getItem(pendingKey()) || 'null')
      if (saved && (['deposit','fund','proxyFund','swap','demo','builder'].includes(saved.kind) || solidity(saved.kind) || sending(saved.kind) || layers(saved.kind)) &&
          /^[1-9]\d{0,24}$/.test(saved.amount) && BigInt(saved.amount) <= 10n**24n &&
          [saved.hash,saved.expected].every(s => /^0x[\da-f]{64}$/i.test(s))) return saved
    } catch { /* Ignore invalid or unavailable tab storage. */ }
    return null
  }

  async function api(path, body) {
    const url = new URL('/api/' + path,origin)
    if (wallet) url.searchParams.set('wallet',wallet)
    const response = await fetch(url, {cache:'no-store',redirect:'error',signal:AbortSignal.timeout(45000),
      ...(body && {method:'POST',headers:{'Content-Type':'application/json','X-EEZ-Mini':'1',...options.headers},
        body: JSON.stringify(body)})})
    const data = await response.json()
    if (!response.ok || data.error) {
      const error=new Error(data.error || 'Unable to reach the Chiado service.')
      if (path==='state' && !body && response.status===503 && Number.isSafeInteger(data.retryAfter) && data.retryAfter>0)
        error.retryAfter=data.retryAfter
      throw error
    }
    return data
  }

  async function rpc(method,params=[]) {
    const provider = getWallet()
    if (!provider?.request) throw new Error('Open this site in a browser with an Ethereum wallet to use Chiado.')
    return provider.request({method,params})
  }

  async function ensureWallet() {
    if (Number(await rpc('eth_chainId')) !== 10200) throw new Error('Select Gnosis Chiado in your wallet first.')
    const [active] = await rpc('eth_accounts')
    if (!wallet || active?.toLowerCase() !== wallet.toLowerCase()) throw new Error('Wallet changed. Reconnect before posting.')
    const rid = BigInt(deployment.rollupId).toString(16).padStart(64,'0')
    const row = await rpc('eth_call',[{to:deployment.eez,data:'0xef678d27'+rid},'latest'])
    if (!/^0x[0-9a-f]{192}$/i.test(row) || BigInt('0x'+row.slice(2,66)) !== BigInt(deployment.rollupManager))
      throw new Error('Your wallet is on a different deployment. Check its RPC endpoint.')
    return '0x'+row.slice(66,130)
  }

  async function connect() {
    const [who] = await rpc('eth_requestAccounts')
    if (!address(who)) throw new Error('Select an account to connect.')
    if (Number(await rpc('eth_chainId')) !== 10200) {
      if (deployment.localTest) throw new Error('Select the disposable Anvil wallet for local tests.')
      const chainId = '0x27d8'
      try { await rpc('wallet_switchEthereumChain',[{chainId}]) }
      catch (error) {
        if (error.code !== 4902 && error.data?.originalError?.code !== 4902) throw error
        await rpc('wallet_addEthereumChain',[{
          chainId,chainName:'Gnosis Chiado',
          nativeCurrency:{name:'Testnet xDAI',symbol:'xDAI',decimals:18},
          rpcUrls:['https://rpc.chiadochain.net'],
          blockExplorerUrls:['https://gnosis-chiado.blockscout.com']
        }])
        if (Number(await rpc('eth_chainId')) !== 10200) await rpc('wallet_switchEthereumChain',[{chainId}])
      }
    }
    wallet = who
    try {
      await ensureWallet()
      seed = storedSeed()
      newKey = seed === null
      if (newKey) {
        seed = hex(crypto.getRandomValues(new Uint8Array(32)))
        localStorage.setItem(storageKey(),seed)
      }
      if (!/^0x[0-9a-f]{64}$/i.test(seed)) throw new Error('The stored L2 key is invalid. No key was replaced.')
      requireSavedKey()
      const data = await refresh()
      pending = restore()
      return data
    } catch (e) { disconnect(); throw e }
  }

  async function refresh() {
    const latest = await api('state')
    if (wallet && latest.wallet?.toLowerCase() !== wallet.toLowerCase()) throw new Error('Wallet snapshot mismatch.')
    const data = await run({action:'live',snapshot:latest,deployment,seed})
    if (wallet && data.l1Proxy) {
      const read = async token => {
        const result = await rpc('eth_call',[{to:token,data:'0x70a08231'+data.l1Proxy.slice(2).padStart(64,'0')},'0x'+latest.l1Block.toString(16)])
        return String(BigInt(result))
      }
      data.custody = {address:data.l1Proxy,a:await read(deployment.tokenA),b:await read(deployment.tokenB)}
    }
    snapshot = latest
    state = {...data,readOnly:latest.readOnly===true,localTest:Boolean(deployment.localTest),registrationBlock:deployment.registrationBlock,
      gateway:deployment.gateway}
    return state
  }

  function disconnect() {
    wallet = seed = snapshot = state = pending = null
    newKey = false
  }

  async function track(progress) {
    const {hash,expected} = pending
    let cooldowns=0
    progress('Waiting for the wallet transaction to settle.',hash)
    for (let i=0; i<80; i++) {
      if (Number(await rpc('eth_chainId')) !== 10200) throw new Error('Switch back to Chiado to check the receipt.')
      const receipt = await rpc('eth_getTransactionReceipt',[hash])
      if (receipt) {
        if (Number(receipt.status) !== 1) {
          remember(null)
          throw new Error('The wallet transaction reverted. Refresh MinEEZ and review the transaction again.')
        }
        progress('Checking the posted batch and vault inventory.',hash)
        let data
        try {
          data=await refresh()
        } catch(error) {
          // A mined transaction must only be looked up again. Never rebuild
          // its witness or ask for another signature because a read failed.
          if (!error.retryAfter) throw error
          if (++cooldowns>2 || error.retryAfter>60)
            throw new Error('Transaction mined. Chiado is busy. Wait '+error.retryAfter+' seconds, then check the pending receipt.')
          progress('Transaction mined. Chiado is busy. Checking the same receipt again in '+error.retryAfter+' seconds.',hash)
          await sleep(error.retryAfter*1000)
          if (pending?.hash!==hash) throw new Error('The active transaction changed. Reconnect to check the receipt.')
          continue
        }
        const index = data.batches.findIndex(b => b.post.toLowerCase() === hash.toLowerCase())
        if (index >= 0) {
          const batch = data.batches[index]
          if (batch.blockHash.toLowerCase() !== receipt.blockHash.toLowerCase() ||
              batch.wallet.toLowerCase() !== wallet.toLowerCase() || expected !== batch.settledRoot)
            throw new Error('The wallet receipt and replay disagree. Check the transaction in Explorer before continuing.')
          if (pending.kind==='builder' && batch.program?.toLowerCase()!==pending.program?.toLowerCase())
            throw new Error('Check the program deployment in Explorer before continuing.')
          if (solidity(pending.kind)) {
            if ((pending.kind==='persistent')!==Boolean(batch.persistent) || pending.program!==batch.program || pending.account!==batch.functionAccount ||
                pending.planHash!==batch.planHash || pending.creationHash!==batch.creationHash || pending.runtimeHash!==batch.runtimeHash)
              throw new Error('The deployment differs from your review. Check the transaction in Explorer.')
            const code=await rpc('eth_getCode',[batch.program,receipt.blockNumber])
            if (await run({action:'codeHash',code})!==batch.runtimeHash)
              throw new Error('The deployed code differs from the compiled Solidity function.')
          }
          const submittedSource=solidity(pending.kind) ? pending.source : undefined
          remember(null)
          batch.gasUsed = Number(receipt.gasUsed)
          return {...data,receipt:{hash,status:'included',submittedSource},index}
        }
      }
      await sleep(2000)
    }
    throw new Error('Still waiting for the receipt. Check the pending transaction again before submitting another.')
  }

  // Known wallet addresses resolve to their spending account. Verify the CREATE2
  // calculation against the router through the connected wallet's own RPC as well.
  async function recipient(to, useWallet) {
    if (!address(to)) throw new Error('Paste a full MinEEZ L2 address (0x and 40 hex digits).')
    const same = a => a?.toLowerCase() === to.toLowerCase()
    if (state.batches.some(b=>same(b.program) || (!b.persistent && same(b.functionAccount))))
      throw new Error('This address was used for a single run. Choose an account that can spend the tokens.')
    if (!useWallet && !same(wallet) && !state.batches.some(b=>same(b.wallet))) return {to}
    if (!deployment.payments) throw new Error('Wallet proxies are unavailable on this deployment. Use a MinEEZ L2 address.')
    if (same(state.user.address) || same(state.proxy?.address) || same(state.account?.address) || same(state.demo.address) ||
        state.batches.some(b=>same(b.walletProxy) || same(b.builderAccount) || b.entries.some(e=>same(e.sender))))
      throw new Error('This is a MinEEZ account. Choose a MinEEZ address as the destination.')
    const resolved = await run({action:'walletAccount',owner:to})
    const result = await rpc('eth_call',[{to:deployment.accounts || deployment.payments,data:'0x7ce38c39'+to.slice(2).padStart(64,'0')},'latest'])
    if (!/^0x[0-9a-f]{64}$/i.test(result) || BigInt(result) !== BigInt(resolved.to))
      throw new Error('Wallet proxy mismatch. Check the Chiado network and refresh.')
    return resolved
  }

  // Review uses reads only. A transaction signature is requested after confirmation.
  async function reviewTransfer(amount, token, to, options={}) {
    const from = options.from || 'user'
    if (from === 'user') requireSavedKey()
    if (!['user','proxy'].includes(from) || pending || state?.readOnly || !state?.[from])
      throw new Error('Sending is unavailable right now.')
    const pair = options.second !== undefined
    if (pair && from !== 'proxy') throw new Error('Use your Chiado wallet proxy for top-ups.')
    const kind = pair ? 'topup' : from === 'proxy' ? 'pay' : 'transfer'
    const user = state[from].address
    const root = state.root
    if (!['A','B'].includes(token)) throw new Error('Choose token A or B.')
    if (!amount || amount <= 0n || amount > 10n**24n)
      throw new Error('Enter a positive amount up to 1,000,000 with at most 18 decimals.')
    if (!pair && amount > BigInt(state[from][token.toLowerCase()])) throw new Error('Insufficient token ' + token + ' balance.')
    const first = await recipient(to,options.wallet)
    const second = pair ? await recipient(options.second,options.secondWallet) : null
    const intent = {kind,user,root,amount:String(amount),token,to:first.to,...(pair && {second:second.to})}
    const checked = await run({action:'reviewTransfer',intent,snapshot:{root,demo:snapshot.demo,wallet}})
    if (root !== state?.root || user !== state[from]?.address) throw new Error('Account changed. Review again.')
    return Object.freeze({...intent,...checked,owner:first.owner,secondOwner:second?.owner})
  }

  async function reviewNative(kind, amount, token, to, options={}) {
    if(!wallet || pending || !state?.user || state.readOnly) throw new Error('Connect a wallet on a signing-enabled site.')
    requireSavedKey()
    if(!['transfer','swap','release','return','withdraw'].includes(kind)) throw new Error('Choose a MinEEZ function.')
    if(typeof amount!=='bigint' || amount<=0n || amount>10n**24n)
      throw new Error('Enter a positive amount up to 1,000,000 with at most 18 decimals.')
    if(!['A','B'].includes(token) || (kind==='swap' && token!=='A')) throw new Error('Choose a supported token.')
    const source=kind==='return'?state.custody:state.user
    if(!source || amount>BigInt(source[token.toLowerCase()])) throw new Error(kind==='return'?
      'There isn’t enough '+token+' in the Chiado proxy. Move tokens there first.':
      'There isn’t enough '+token+' in this ML-DSA account. Send some to it from Chiado first.')
    const root=state.root, user=state.user.address, poster=wallet
    const base={kind,root,user,token,amount:String(amount)}
    const intent=kind==='transfer'?await reviewTransfer(amount,token,to,options):
      kind==='swap'?{...base,quote:String(quote(amount,state.pool))}:
      kind==='withdraw'?{...base,to:wallet}:{...base,proxy:state.l1Proxy}
    if(intent.quote==='0') throw new Error('The exchange would return zero B. Increase the amount.')
    const preview=await run({action:'reviewNative',intent,snapshot:{root,wallet,demo:snapshot.demo,quote:intent.quote}})
    if(poster!==wallet || user!==state?.user?.address || root!==state?.root)
      throw new Error('Account changed. Review again.')
    return Object.freeze({intent:Object.freeze(intent),...preview,poster})
  }

  // The old router can transfer to the wallet's new account even before it
  // is deployed. Never choose a different recipient or combine both assets.
  async function reviewMove(amount, token) {
    if(!state?.account || !state.proxy || !wallet) throw new Error('Connect a wallet with an older proxy balance.')
    const owner=wallet
    const tx=await reviewTransfer(amount,token,owner,{from:'proxy',wallet:true})
    if(wallet!==owner || tx.to!==state?.account?.address || tx.user!==state?.proxy?.address)
      throw new Error('Wallet account changed. Refresh and review again.')
    return tx
  }

  async function reviewProgram(steps) {
    if (!wallet || pending || !state || state.readOnly || !deployment.builder) throw new Error('Connect a wallet on a signing-enabled site.')
    const nonce=hex(crypto.getRandomValues(new Uint8Array(32)))
    const intent={kind:'builder',user:wallet,root:state.root,nonce,steps}
    const report=await run({action:'reviewProgram',intent,snapshot:{root:state.root,wallet}})
    const data='0x80cecc3b'+wallet.slice(2).padStart(64,'0')+nonce.slice(2)+report.planHash.slice(2)
    const result=await rpc('eth_call',[{to:deployment.builder,data},'latest'])
    if (BigInt(result)!==BigInt(report.program)) throw new Error('The predicted contract address differs from the factory.')
    return {...intent,...report}
  }

  async function reviewFunction(compiled,{legacy=false}={}) {
    if (!wallet || pending || !state?.user || !state.proxy || state.readOnly || !deployment.functions)
      throw new Error('Connect a wallet on a signing-enabled site.')
    requireSavedKey()
    const root=state.root, user=wallet, nonce=hex(crypto.getRandomValues(new Uint8Array(32)))
    const {creation,runtime}=compiled
    const persistent=Boolean(deployment.accounts && !legacy)
    const kind=persistent?'persistent':'solidity'
    const {steps,creationHash,runtimeHash}=await run({action:'discoverFunction',creation,runtime,nonce,wallet,kind})
    for (const step of steps) {
      if (step.op!==3) continue
      const same=a=>a?.toLowerCase()===step.to?.toLowerCase()
      if (same(wallet) || same(state.l1Proxy) || state.batches.some(b=>same(b.wallet) || same(b.program) || (!b.persistent && same(b.functionAccount))))
        throw new Error('Use browser, walletProxy or a spendable MinEEZ L2 address for a transfer.')
    }
    const intent={kind,user,root,nonce,steps,creationHash}
    const report=await run({action:'reviewProgram',intent,snapshot:{root,wallet}})
    const owner=user.slice(2).padStart(64,'0')
    const data=(persistent?'0x80cecc3b':'0xe6e1758c')+owner+nonce.slice(2)+creationHash.slice(2)
    const factory=persistent?deployment.accounts:deployment.functions
    const result=await rpc('eth_call',[{to:factory,data},'latest'])
    if (BigInt(result)!==BigInt(persistent?report.program:report.account))
      throw new Error('The predicted address differs from the factory.')
    if (persistent){
      const actual=await rpc('eth_call',[{to:factory,data:'0x7ce38c39'+owner},'latest'])
      if(report.account!==state?.account?.address || BigInt(actual)!==BigInt(report.account))
        throw new Error('The account differs from your L2 wallet address.')
    }
    if (wallet!==user || state?.root!==root) throw new Error('Wallet or balance changed. Review again.')
    return {...intent,...report,compiled,runtimeHash}
  }

  async function post(kind, amount, progress, transfer) {
    if (pending) return track(progress)
    if (state?.readOnly) throw new Error('Signing is disabled on this server.')
    if (!wallet || !state) throw new Error('Connect a wallet to post on Chiado.')
    // Let visitors inspect their local key even on a read-only host. Check the
    // registered attester before building or sharing any signed operation.
    const attester = await api('attester')
    if (attester.address?.toLowerCase() !== deployment.proofSigner.toLowerCase() ||
        attester.rollupId !== deployment.rollupId || attester.chainId !== deployment.chainId)
      throw new Error('The active signer does not match this rollup.')
    const root = await ensureWallet()
    if (root !== state.root) throw new Error('Rollup state changed. Refresh balances first.')
    const reviewed=transfer?.intent?transfer:null
    if(reviewed){
      transfer=reviewed.intent
      if(reviewed.poster!==wallet || transfer.kind!==kind || transfer.user!==state.user.address ||
        transfer.root!==root || transfer.amount!==String(amount) ||
        (kind==='swap' && transfer.quote!==String(quote(amount,state.pool))))
        throw new Error('Account, price or amount changed. Review the L2 transaction again.')
    }
    const walletProxy = payment(kind) || kind === 'proxyFund'
    if (!['fund','demo'].includes(kind) && !walletProxy) requireSavedKey()
    const from = walletProxy ? state.proxy : state.user
    if (sending(kind) && (transfer?.kind !== kind || !from || transfer.user !== from.address ||
        transfer.amount !== String(amount) || transfer.root !== root))
      throw new Error('Account or balance changed. Review the transfer again.')
    const program=kind==='builder' || solidity(kind)
    if (program && (transfer?.kind!==kind || transfer.root!==root || transfer.user!==wallet))
      throw new Error('Wallet or balance changed. Review again.')
    if (layers(kind) && (transfer?.kind!==kind || transfer.root!==root || transfer.user!==state.user.address ||
        (kind==='withdraw'?transfer.to!==wallet:transfer.proxy!==state.l1Proxy) ||
        transfer.amount!==String(amount))) throw new Error('Review the move again.')
    // Send only the typed calls and creation hash to the attester, never the source.
    const intent = solidity(kind) ? {
      kind,user:wallet,root,nonce:transfer.nonce,steps:transfer.steps,creationHash:transfer.creationHash
    } : reviewed || sending(kind) || kind==='builder' || layers(kind) ? transfer : {
      kind:kind === 'proxyFund' ? 'deposit' : kind,amount:String(amount),root,user:from.address,
      quote:quote(amount,state.pool).toString()
    }
    const request = {intent,snapshot:{root,wallet,demo:snapshot.demo,quote:intent.quote}}
    progress(reviewed?'Signing the L2 transaction with this browser’s ML-DSA key.':'Building the batch and witness in your browser.')
    const {witness} = await run({action:'build',...request,...(reviewed && {reviewHash:reviewed.digest})})
    progress('Checking the witness with the test attester.')
    const {proof,digest} = await api('attest',{intent,witness})
    const tx = await run({action:'finish',...request,witness,proof,digest,creation:transfer?.compiled?.creation})
    const destination = kind==='persistent' ? deployment.accounts : kind==='solidity' ? deployment.functions :
      kind==='builder' ? deployment.builder : payment(kind) ? deployment.payments : deployment.gateway
    if (tx.to.toLowerCase() !== destination?.toLowerCase()) throw new Error('Unexpected transaction destination.')
    const params = {from:wallet,to:tx.to,data:tx.data,value:'0x0'}
    // Simulate the final signed EEZ post plus consumption via the wallet's RPC before approval.
    progress('Simulating the wallet call against the current L1 state.')
    const result = await rpc('eth_call',[params,'latest'])
    if (program && BigInt(result)!==BigInt(transfer.program)) throw new Error('Unexpected deployed address.')
    if (await ensureWallet() !== root) throw new Error('State changed during simulation. Refresh and retry.')
    progress('Approve the transaction in your wallet to pay Chiado test gas.')
    const hash = await rpc('eth_sendTransaction',[params])
    if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error('Wallet did not return a transaction hash.')
    const receipt=solidity(kind) ? {account:transfer.account,planHash:transfer.planHash,creationHash:transfer.creationHash,
      runtimeHash:transfer.runtimeHash,source:transfer.compiled.text} : {}
    remember({hash,expected:tx.root,kind,amount:String(amount),program:transfer?.program,token:transfer?.token,...receipt})
    return track(progress)
  }

  async function checkSource(batch,compiled) {
    if (await run({action:'codeHash',code:compiled.creation})!==batch.creationHash ||
        await run({action:'codeHash',code:compiled.runtime})!==batch.runtimeHash)
      throw new Error('The saved function differs from its Chiado deployment.')
  }

  return {connect, disconnect, refresh, checkKey, keyProblem, reviewTransfer, reviewNative, reviewMove, reviewProgram, reviewFunction, checkSource, post,
    get wallet(){return wallet},get newKey(){return newKey},
    get pending(){return pending?.hash},
    get pendingAction(){return pending && {action:pending.kind,n:BigInt(pending.amount)}}}
}
