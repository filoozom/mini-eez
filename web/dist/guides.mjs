import {liveExample} from './solidity.mjs'

// Historical receipts keep the original STF walkthroughs reproducible.
export const receipts={
  send:'0xcfc368f1b0e27b1f1cea66ca22425535c5c9ca19dfff44a872cc169cde68de29',
  proxy:'0x1f955900c5019d62d79a0e564c47850c9a4194620097d88943fd1c9484e1489d',
  split:'0xce2e372f57648b4c50ce018fcff8c9d680ae4dc7108e8ce68d4a7924ab782598',
  withdraw:'0x44128232f4aa54f84dfcd1cfd6c3b18cb127e92a13af7f0832172e7ca573f052',
  check:liveExample,
  toL1:'0xbd9a692603e091c2edef4f95857c63e0ae171671272631391a7d9334a373f612',
  toL2:'0x0cf2141e577d6324db1f79bd1c655b05b4fb2e16b3f2faa2fea24a3a9e7e0ccf',
  native:'0x8b7dad561ee87415dc89fdd1819f7b0654352a40faa62ef1403f69de370c42e1',
  pay:'0xd96ecdf2d682e345acb01fc7661f7d2c75e2276ad8169249c63ade4a24513748'
}

// Public Chiado receipts reproduced by web/check-accounts.mjs.
export const demos={
  send:'0x36d289155f1c464a4b81d1cc015c47482d0d6c86cd2ff79a94568158568e51f7',
  check:'0xa9e175de06fa4125ff0e2f9fecba6bb2da7c647e296ac02cf70b6734b3971bc4',
  proxy:'0xdcc36a8d7dc94d50649b28f04ae4a9a1f8ca8ede307ee3628152acde9d0689b6',
  spend:'0xfe5fd87f0e941cd99fc1cdb7c094c83ba8b66fa7d8843f7e6d508b9cdb80b49e',
  redeem:'0x940ba2dac6ffc8ae25a5ce599da7d4ceb6e38ae1825dcac6c09ca6cbd522b3dd',
  split:'0xf46b2fb02fe1260a3119d9d36f67f801cdb76a0c1325878502be7f4871941e01',
  withdraw:'0x61610f0b2aaa118ec9bd3656cf842ff96d66fe336f8b27701a5d769ad4273377',
  release:'0x2c4ec68a0c0ae59cea3d3a4b482d064efb37a15cdda0294bdec88f79274d73a6',
  return:'0xb8188039c4a205f4117ce676a5486f0a6bc6d39ffc6a669e19c66f5b1f63caeb',
  swap:'0x55739b36c33b20174f4f43b7d7987fbacd3177ab28187743b7056a7ccafc1cbf',
  direct:'0x9087a3390830f7726478a4b573d695a6602ccdbc07e605b5ac4e27275f8d8a1f',
  transfer:'0x2b4c6e12da72a3b567d8e3dd8dc3d9fc2d912212e5e75ac56d8eb5727fd9c900'
}

export const spending={
  transfer:{
    label:'Inspect an ML-DSA transfer',
    detail:'The browser key can authorize a transfer within L2. This example sends A to the Chiado wallet’s L2 account. The vault stays unchanged.'
  },
  spend:{
    label:'Inspect the next function',
    detail:'The same wallet runs a second function to spend 0.5 A from its existing L2 balance. Compare the two different deployed functions and the one account they use.'
  },
  redeem:{
    label:'Inspect a withdrawal of existing A',
    detail:'This time the wallet asks the vault to release 0.5 A. The amount leaves L2 and becomes a real test ERC-20 in the wallet on Chiado.'
  },
  swap:{
    label:'See the five calls to Chiado',
    detail:'One signed L2 transaction releases A, trades on Chiado and deposits the B output. Its last operation uses the amount returned by the exchange.'
  }
}

const start=['L1 → L2','Remember the starting balance','The function calls the MinEEZ ledger through EEZ. Solidity stores the result in start, so it can tell how much this run added.']
const mint=n=>['L1','Get '+n+' from the faucet','Mint test ERC-20s to the wallet’s account contract on Chiado. This step uses no L2 entry.']
const deposit=n=>['L1 → L2','Deposit '+n,'The vault takes the tokens on Chiado. Through EEZ it asks the MinEEZ bridge to credit the same amount to the wallet on L2.']
const added=['L2 → L1','Measure the increase','The ledger returns the balance after the deposit. Solidity subtracts start to get just the newly deposited amount.']
const held=['L1 → L2','Read the wallet’s L2 balance','Solidity asks the MinEEZ ledger for the balance of msg.sender. That is your reusable wallet account on L2.']
const minimum=['L1','Check for at least 0.5 A','The function stops if the balance is too low. Review catches this before submission. Run Keep A on L2 first if you need funds.']
const local='The recipient can authorize another transfer entirely on L2 with the ML-DSA key. Someone still has to publish the batch on Chiado. This site asks your wallet to pay that gas.'
const proxy='Every spend from the proxy starts with a transaction from your Chiado wallet. Its address stays the same across browsers. There is no separate wallet to install or key to save.'
const keyWarning='The browser key is random and local to this site, browser profile and connected wallet. Clearing site data can lock you out. Your Ethereum wallet cannot regenerate that key.'
const released='Your connected Chiado wallet controls the ERC-20 directly on L1. It can transfer it on Chiado without another MinEEZ transaction.'

// The website and the standalone Markdown guides use the same code and descriptions.
export const guides={
  send:{
    title:'Send to an ML-DSA account',
    summary:'Mint 1 A and give the browser key control.',
    result:'Your browser account gains 1 A on MinEEZ. The matching token stays locked in the vault on Chiado.',
    next:local,
    steps:[start,mint('1 A'),deposit('1 A'),added,
      ['L2','Send only the increase','The ledger moves the new 1 A to browser. If your wallet held 10 A before this run, it still holds 10 A afterwards.']],
    evidence:'Look for four L2 entries. The two reads surround the deposit. The transfer goes to the ML-DSA address. Supply rises by 1 A.',
    change:'To pay a different browser, replace browser with the checksummed ML-DSA address copied from that browser. Compare the whole address in the review.',
    caution:keyWarning,
    compare:'proxy',follow:['transfer','swap']
  },
  proxy:{
    title:'Keep A on L2',
    summary:'Mint 1 A for your Chiado wallet to spend later.',
    result:'Your wallet’s L2 balance grows by 1 A. The vault holds the backing on Chiado. You can spend it from your next function.',
    next:proxy,
    steps:[start,mint('1 A'),deposit('1 A'),
      ['L2 → L1','Check the new balance','Solidity checks that the balance rose by exactly 1 A. The deposit already credited msg.sender. There is no need to transfer to yourself.']],
    evidence:'Look for a read, a deposit and another read. The second answer is 1 A higher. The ML-DSA balance stays the same.',
    change:'Run this twice. The second function has a new contract address, but the opening balance includes the earlier deposit. Then try Spend existing A.',
    caution:'The tokens are still on MinEEZ. To receive a real test ERC-20 on Chiado, use Withdraw existing A.',
    compare:'send',follow:['spend','redeem']
  },
  spend:{
    title:'Spend existing A',
    summary:'Send 0.5 A from your wallet on L2 to this browser.',
    result:'Requires 0.5 A in your wallet’s L2 account. Your browser gains 0.5 A. The vault and total L2 supply stay unchanged.',
    next:local,
    steps:[held,minimum,['L2','Send 0.5 A to the browser','The ledger debits the same account that received your earlier deposit. The new function has no permission to spend anything beyond the calls in this run.']],
    evidence:'You should see one balance read and one L2 transfer. Compare the account address with Keep A on L2. No tokens are minted, deposited or released.',
    change:'Try ONE / 4 in both the minimum check and the transfer to send 0.25 A. Review the change in your existing balance.',
    caution:keyWarning,
    compare:'redeem',follow:['transfer']
  },
  redeem:{
    title:'Withdraw existing A',
    summary:'Take 0.5 A out of L2 into your Chiado wallet.',
    result:'Requires 0.5 A in your wallet’s L2 account. Your wallet receives 0.5 A as a test ERC-20 on Chiado.',
    next:released,
    steps:[held,minimum,['L1 → L2','Burn 0.5 A of L2 credit','The vault calls the bridge through EEZ to reduce the wallet’s balance and L2 supply.'],['L1','Release the backing','The vault sends the tokens to the wallet that started the function. Both steps settle together.']],
    evidence:'Find the balance read and bridge burn. The vault transfer on Chiado has the connected wallet as its recipient. L2 supply falls by 0.5 A.',
    change:'Change both occurrences of ONE / 2 to ONE to withdraw 1 A if the account has enough. The recipient stays fixed to your wallet.',
    caution:'This function can only use the wallet’s L2 balance. To withdraw from the browser account, choose MinEEZ · L2 and Withdraw to my wallet.',
    compare:'spend'
  },
  split:{
    title:'Split between both accounts',
    summary:'Mint 2 A. Keep 1 A and send 1 A to the browser.',
    result:'Each account gains 1 A on L2. The Chiado vault holds 2 more A. Any earlier balance stays in place.',
    next:'The ML-DSA share can move with an L2 signature. Every spend from the wallet’s share needs a Chiado transaction through EEZ.',
    steps:[start,mint('2 A'),deposit('2 A'),added,
      ['L2','Send half to the browser','Solidity divides the increase by two. The other half stays where the vault credited it.'],
      ['L2 → L1','Verify the remainder','The last read must equal start plus 1 A. A failed check reverts the entire transaction.']],
    evidence:'Look for five L2 calls. The new wallet balance is the opening balance plus 1 A. The browser also gains 1 A. Both changes use the same deposit.',
    change:'To give the browser a quarter, use added / 4 for the payment and start + 3 * ONE / 2 for the final balance check.',
    caution:'Changing the share without updating the final check causes the function to revert.',
    compare:'spend',follow:['transfer']
  },
  withdraw:{
    title:'Deposit and withdraw B',
    summary:'Try a round trip with 1 new B and no starting funds.',
    result:'Your Chiado wallet receives 1 new B. The wallet’s L2 balance and L2 supply finish where they started.',
    next:released,
    steps:[start,mint('1 B'),deposit('1 B'),added,
      ['L2 → L1','Withdraw the increase','The bridge burns the newly credited B and the vault pays your Chiado wallet.'],
      ['L2 → L1','Check the original balance','The final read must equal start. Any earlier B is still on L2.']],
    evidence:'Look for three balance reads, a credit and a burn. The Chiado receipt shows the vault receiving and releasing 1 B. Writing an explicit zero for the first time can still change the state root.',
    change:'Replace B with A throughout to try the same round trip with the other token.',
    caution:'This example creates fresh B. Choose Withdraw existing A to take tokens from a previous run.',
    compare:'redeem'
  },
  check:{
    title:'Check available funds',
    summary:'Read one or two balances without spending.',
    result:'Check for at least 1 A across your two L2 accounts. No tokens move. A successful run still posts one batch.',
    next:'Neither account changes control. The function can read both balances. Only the ML-DSA key can spend the browser balance.',
    steps:[held,['L1','Decide whether a second read is needed','If the wallet already holds 1 A, Solidity skips the second call. Otherwise it calculates the shortfall.'],
      ['L1 → L2','Read the browser balance if needed','The second read must cover the shortfall. Review reports an error if both balances together are too low.']],
    evidence:'Find one or two balance reads and an unchanged state root. Each call returns its result to Solidity before the function continues.',
    change:'Change both uses of ONE to 2 * ONE. Review the result without sending a transaction.',
    caution:'A read can still cost gas when you publish it. Use the balances displayed in Builder for a free check.',
    compare:'proxy'
  }
}

export const shared={
  run:'Load the example and choose Check code to compile locally. Connect a wallet on Chiado with test xDAI, then choose Review transaction. Check the addresses and amounts before choosing Deploy & run on Chiado.',
  eez:'Your browser prepares the L2 calls and results. A test attester verifies and signs the batch. One Chiado transaction deploys your function, posts the batch to EEZ and executes the code. Your wallet’s account is created on first use and reused on later runs. Each matching call can use its L2 result immediately. A failure rolls back the transaction. A mined revert still costs gas.',
  limits:'A and B are test tokens. ONE means one whole token. You can use at most eight helper calls. Deposit everything you mint. Your source, comments and addresses become public when you deploy. Keep secrets out of the editor.'
}
