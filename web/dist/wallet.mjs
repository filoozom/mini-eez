import {quote} from './ui.mjs'

const address = x => /^0x[0-9a-f]{40}$/i.test(x)
const sleep = n => new Promise(resolve => setTimeout(resolve, n))
const hex = data => '0x' + Array.from(data, b => b.toString(16).padStart(2,'0')).join('')
const layers = kind => kind === 'release' || kind === 'return'
const payment = kind => kind === 'pay' || kind === 'topup'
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

  // Keep only the public receipt reference and display fields across a tab reload.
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
      if (saved && (['deposit','fund','proxyFund','swap','demo'].includes(saved.kind) || sending(saved.kind) || layers(saved.kind) || saved.kind==='builder') &&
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
    if (!response.ok || data.error) throw new Error(data.error || 'Unable to reach the Chiado service.')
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
    progress('Waiting for the wallet transaction to settle.',hash)
    for (let i=0; i<80; i++) {
      if (Number(await rpc('eth_chainId')) !== 10200) throw new Error('Switch back to Chiado to check the receipt.')
      const receipt = await rpc('eth_getTransactionReceipt',[hash])
      if (receipt) {
        if (Number(receipt.status) !== 1) {
          remember(null)
          throw new Error('The wallet transaction reverted. Refresh the quote before retrying.')
        }
        progress('Checking the posted batch and vault inventory.',hash)
        const data = await refresh()
        const index = data.batches.findIndex(b => b.post.toLowerCase() === hash.toLowerCase())
        if (index >= 0) {
          const batch = data.batches[index]
          if (batch.blockHash.toLowerCase() !== receipt.blockHash.toLowerCase() ||
              batch.wallet.toLowerCase() !== wallet.toLowerCase() || expected !== batch.settledRoot)
            throw new Error('The wallet receipt and replay disagree. Inspect activity before continuing.')
          if (pending.kind==='builder' && batch.program?.toLowerCase()!==pending.program?.toLowerCase())
            throw new Error('Check the program deployment in Activity before continuing.')
          remember(null)
          batch.gasUsed = Number(receipt.gasUsed)
          return {...data,receipt:{hash,status:'included'},index}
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
    if (!useWallet && !same(wallet) && !state.batches.some(b=>same(b.wallet))) return {to}
    if (!deployment.payments) throw new Error('Wallet proxies are unavailable on this deployment. Use a MinEEZ L2 address.')
    if (same(state.user.address) || same(state.proxy?.address) || same(state.demo.address))
      throw new Error('This is a MinEEZ account. Choose a MinEEZ address as the destination.')
    const resolved = await run({action:'walletAccount',owner:to})
    const result = await rpc('eth_call',[{to:deployment.payments,data:'0x7ce38c39'+to.slice(2).padStart(64,'0')},'latest'])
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
    const walletProxy = payment(kind) || kind === 'proxyFund'
    if (!['fund','demo'].includes(kind) && !walletProxy) requireSavedKey()
    const from = walletProxy ? state.proxy : state.user
    if (sending(kind) && (transfer?.kind !== kind || !from || transfer.user !== from.address ||
        transfer.amount !== String(amount) || transfer.root !== root))
      throw new Error('Account or balance changed. Review the transfer again.')
    if (kind==='builder' && (transfer?.kind!==kind || transfer.root!==root || transfer.user!==wallet))
      throw new Error('Wallet or balance changed. Review again.')
    if (layers(kind) && (transfer?.kind!==kind || transfer.root!==root || transfer.user!==state.user.address ||
        transfer.proxy!==state.l1Proxy || transfer.amount!==String(amount))) throw new Error('Review the move again.')
    const intent = sending(kind) || kind==='builder' || layers(kind) ? transfer : {
      kind:kind === 'proxyFund' ? 'deposit' : kind,amount:String(amount),root,user:from.address,
      quote:quote(amount,state.pool).toString()
    }
    const request = {intent,snapshot:{root,wallet,demo:snapshot.demo,quote:intent.quote}}
    progress('Building the batch and witness in your browser.')
    const {witness} = await run({action:'build',...request})
    progress('Checking the witness with the test attester.')
    const {proof,digest} = await api('attest',{intent,witness})
    const tx = await run({action:'finish',...request,witness,proof,digest})
    const destination = kind==='builder' ? deployment.builder : payment(kind) ? deployment.payments : deployment.gateway
    if (tx.to.toLowerCase() !== destination?.toLowerCase()) throw new Error('Unexpected transaction destination.')
    const params = {from:wallet,to:tx.to,data:tx.data,value:'0x0'}
    // Simulate the final signed EEZ post plus consumption via the wallet's RPC before approval.
    progress('Simulating the wallet call against the current L1 state.')
    const result = await rpc('eth_call',[params,'latest'])
    if (kind==='builder' && BigInt(result)!==BigInt(transfer.program)) throw new Error('Unexpected deployed address.')
    if (await ensureWallet() !== root) throw new Error('State changed during simulation. Refresh and retry.')
    progress('Approve the transaction in your wallet to pay Chiado test gas.')
    const hash = await rpc('eth_sendTransaction',[params])
    if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error('Wallet did not return a transaction hash.')
    remember({hash,expected:tx.root,kind,amount:String(amount),program:transfer?.program,token:transfer?.token})
    return track(progress)
  }

  return {connect, disconnect, refresh, checkKey, keyProblem, reviewTransfer, reviewProgram, post,
    get wallet(){return wallet},get newKey(){return newKey},
    get pending(){return pending?.hash},
    get pendingAction(){return pending && {action:pending.kind,n:BigInt(pending.amount)}}}
}
