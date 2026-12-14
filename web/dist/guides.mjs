import {liveExample} from './solidity.mjs'

// Each link is a mined transaction. The follow-up examples compare the two
// ways to spend without changing what the Solidity examples do.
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

export const spending={
  native:{
    label:'Inspect an ML-DSA transfer',
    detail:'After the send and split examples, the demo key signed a single transfer of its 2 A to the wallet proxy. The publisher paid L1 gas. The ML-DSA signature authorized the payment on L2.'
  },
  pay:{
    label:'Inspect a wallet proxy payment',
    detail:'In an earlier transaction the same Chiado wallet called the payment router to send 0.05 A from its proxy. EEZ applied one L2 transfer. The balance stayed on L2, and the wallet authorized the spend on L1.'
  }
}

// The site and the individual Markdown guides share the exact same examples.
export const guides={
  send:{
    title:'Send to an ML-DSA account',
    summary:'1 A on L2, controlled by a browser key.',
    result:'Your browser account gains 1 A on MinEEZ. The matching token stays locked in the vault on Chiado.',
    next:'The recipient can sign a transfer entirely on L2 with their ML-DSA key. They do not have to call a Chiado contract or authorize the transfer with an Ethereum wallet. Someone still has to publish the batch on Chiado for settlement.',
    steps:[
      ['L1','Get one test token','The Chiado faucet mints 1 A to the fresh account created for this run. Your existing tokens are untouched.'],
      ['L1 → L2','Deposit it','The run account approves the vault for 1 A. The vault locks the token on Chiado and asks the MinEEZ bridge to credit 1 A to the run account on L2.'],
      ['L2 → L1','Read the credit','The L2 ledger returns 1 A to Solidity. The variable n holds that exact result.'],
      ['L2','Send the result','The ledger transfers n to browser. The run account ends empty. The browser key controls the new balance.']
    ],
    evidence:'Look for three L2 calls in order. The bridge credits 1 A, the balance read returns 1 A and the ledger sends 1 A. L2 supply and the vault’s token balance both rise by one.',
    change:'To pay a different person, replace browser in the last line with the full checksummed L2 address they copied from their ML-DSA account. Confirm the recipient in the review. Their key will control the tokens.',
    caution:'Each browser profile, site and connected wallet gets its own random ML-DSA key. Clearing site data can make the balance inaccessible. Your Ethereum wallet cannot regenerate that key.',
    follow:['native'],compare:'proxy'
  },
  proxy:{
    title:'Keep it in my wallet proxy',
    summary:'1 A on L2, controlled by your Chiado wallet.',
    result:'Your wallet proxy gains 1 A on MinEEZ. The token stays on L2. Your Chiado wallet controls it across browsers.',
    next:'Every spend from the proxy requires a cross-chain call. Your Chiado wallet authorizes an L1 transaction, the payment router uses your proxy and EEZ carries the instruction to the L2 ledger. Your browser key cannot spend this balance.',
    steps:[
      ['L1','Identify your proxy','The payment router maps the wallet that calls the factory to one stable proxy address. Builder checks that address before compiling it as walletProxy.'],
      ['L1','Mint 1 A','The faucet provides a fresh test token to this run’s account. You pay only Chiado test gas.'],
      ['L1 → L2','Deposit and read','The vault locks 1 A and credits the temporary account on L2. The ledger returns its new balance to the Solidity function.'],
      ['L2','Credit the wallet proxy','The last line sends that balance to walletProxy. The L2 ledger records the transfer. No ERC-20 is paid out to your Ethereum address.']
    ],
    evidence:'The same three L2 calls run as in the ML-DSA example. Check the last recipient. It should equal your wallet proxy address, and only that L2 balance should gain 1 A.',
    change:'Compare the final line with the ML-DSA example. Changing browser to walletProxy changes who can spend next. The amount, the deposit and the backing stay the same.',
    caution:'At the factory, msg.sender is the calling wallet. Inside executeCrossChain it is the single-use account. Use walletProxy for your wallet’s lasting L2 address. Sending to the raw wallet address would not give the proxy control.',
    follow:['pay'],compare:'send'
  },
  split:{
    title:'Split between both accounts',
    summary:'Deposit 2 A. Give each L2 account 1 A.',
    result:'Your ML-DSA account and wallet proxy each gain 1 A. The Chiado vault holds both tokens. One transaction creates both credits.',
    next:'The browser key can sign the next L2 transfer of its half. The proxy’s half requires a new Chiado transaction through EEZ. Neither key can spend the other account’s funds.',
    steps:[
      ['L1 → L2','Start with 2 A','The faucet mints 2 A. The vault locks both and credits the run account on L2.'],
      ['L2 → L1','Read the deposited amount','Solidity stores the ledger’s answer in n. It uses this returned amount to calculate both payments.'],
      ['L2','Send the first half','The browser account gets n / 2. Solidity rounds down to the nearest base unit.'],
      ['L2','Send the remainder','The wallet proxy gets n - n / 2. This also handles amounts with an odd number of base units.'],
      ['L2 → L1','Check the remainder','The final read must return zero. If any call or check fails, both payments and the deposit revert together.']
    ],
    evidence:'Five L2 entries should be applied. Find the two balance reads returning 2 A and then 0 A. Compare the two different recipient addresses and their +1 A changes.',
    change:'For a 25 / 75 split, replace both occurrences of n / 2 with n / 4. The proxy gets everything left after the first payment.',
    caution:'All transfers come from the temporary account. Even if both destinations belong to you, their spending rules remain separate.',
    follow:['native','pay'],compare:'send'
  },
  withdraw:{
    title:'Withdraw to Chiado',
    summary:'Receive 1 B in your wallet on L1.',
    result:'Your connected wallet receives 1 test B as an ERC-20 on Chiado. Neither of your two L2 accounts gains a token.',
    next:'You can spend the withdrawn B on Chiado with your Ethereum wallet. It no longer needs an EEZ call to move on L1. To hold tokens on L2 under the same wallet’s control, use the proxy example.',
    steps:[
      ['L1 → L2','Mint and deposit 1 B','The faucet mints 1 B to the new account. The vault locks it and credits the corresponding L2 balance.'],
      ['L2 → L1','Check the deposit','The ledger must return exactly 1 B. Otherwise the transaction reverts.'],
      ['L2 → L1','Withdraw the full balance','The vault asks the bridge to burn the L2 credit. It then transfers the backed test B to the wallet that started this run.'],
      ['L2 → L1','Verify the burn','A final balance read must return zero. The vault and L2 supply finish at their starting totals.']
    ],
    evidence:'Four L2 entries show a credit, a read, a burn and a second read. The Chiado receipt shows a token transfer out of the vault. A stored zero balance can change the state root even when supply ends unchanged.',
    change:'To try the same round trip with token A, replace every B with A. Check that the asset is consistent across the deposit, reads and withdrawal.',
    caution:'This example withdraws the token minted in this run. It cannot withdraw your existing ML-DSA or proxy balance.',
    compare:'proxy'
  },
  check:{
    title:'Check available funds',
    summary:'Check for at least 1 A. Move nothing.',
    result:'The contract checks whether your two L2 accounts hold at least 1 A together. Neither account gives the other permission to spend.',
    next:'Nothing changes hands. Each account keeps its own spending rules. A successful deployment still costs test gas on Chiado, so you can also inspect the recorded example for free.',
    steps:[
      ['L2 → L1','Read the proxy first','Solidity asks the ledger for the wallet proxy’s A balance. If it is at least 1 A, the function is done.'],
      ['L2 → L1','Read the browser if needed','When the proxy has less than 1 A, Solidity asks for the browser balance. The second call exists only on this branch.'],
      ['L1','Enforce the condition','The browser balance must cover the shortfall. If the total is too low, review stops before asking your wallet to submit.']
    ],
    evidence:'Look for one or two balance reads. The batch count advances, but the L2 state root, supply and balances stay the same. The recorded example read 0 A and then 1 A.',
    change:'Try this after sending 1 A to your browser, then after funding your wallet proxy. Compare how many calls the review shows each time.',
    caution:'A read through this EEZ proxy consumes a prepared entry. Check code only compiles. Deploying a read-only function still deploys contracts and posts a batch to Chiado.',
    compare:'split'
  }
}

export const shared={
  run:'Load the example and choose Check code to compile locally. Connect a wallet on Chiado with test xDAI, then choose Review transaction. Check the addresses and amounts before choosing Deploy & run on Chiado.',
  eez:'Your browser prepares the L2 calls and results. A test attester verifies and signs the batch. One Chiado transaction deploys your function and its single-use account, posts the batch to EEZ and executes the code. Each matching call can use its L2 result immediately. A failure rolls back the transaction. A mined revert still costs gas.',
  limits:'A and B are test tokens. ONE means one whole token. Only new faucet tokens can be spent in Builder. Your source, comments and bound addresses become public when you deploy. Keep secrets out of the editor.'
}
