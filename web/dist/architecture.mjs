import {$, $$, icon, node, press} from './ui.mjs'

export const routes = {
  user: [
    ['vault','Release A','Release A from the vault','The L2 ledger burns 100 A. Its bridge calls the vault on Chiado, which releases the matching tokens to a proxy for the L2 user.','releaseToProxy()','100 A released','The vault releases A to the L2 user’s proxy.'],
    ['approve','Allow pool','Give the pool permission','The proxy gives the pool permission to spend exactly 100 A. The other funds in the vault stay where they are.','approve(pool, 100 A)','Allowance set','The proxy approves the pool to spend A.'],
    ['pool','Swap','Trade A for B','The pool takes 100 A and returns B. Its reserves set the price and the pool takes a 0.3% fee. The output becomes an input to the last call.','swapExactIn()','99.600698 B returned','The pool trades A for B on L1.'],
    ['unlock','Allow vault','Approve the return trip','Token B is now at the user’s L1 proxy. The proxy authorizes the vault to take the quoted amount.','approve(vault, quote)','Allowance set','The proxy allows the vault to collect B.'],
    ['ledger','Credit B','Credit the actual output','The vault pulls the amount returned by the pool. The ledger credits precisely that much B to the original account on L2.','pull(swap.result)','99.600698 B credited','L2 credits the amount the swap returned.']
  ],
  demo: [
    ['read','Read A','Read the contract’s balance','An L1 contract asks the L2 ledger how much A it owns. The sequencer has prepared the result, which EEZ checks when the contract calls.','balanceOf(A, demo)','300 A available','The contract reads its L2 balance of A.'],
    ['burn','Burn A','Release funds for the swap','The vault requests a 100 A burn on L2, then releases the escrowed tokens to the L1 contract. The contract trades those tokens in the pool on Chiado.','burn(A, demo, 100)','200 A left on L2','The vault burns A on L2 and the contract swaps it.'],
    ['mint','Mint B','Back the new balance','The L1 contract deposits the B it received. The vault asks the rollup to credit the same amount to the contract’s own L2 balance.','mint(B, demo, output)','99.402191 B credited','The vault deposits B and credits it on L2.'],
    ['ledger','Read B','Read the new balance','The contract reads its new balance before returning. All four prepared calls take effect together when the L1 transaction succeeds.','balanceOf(B, demo)','99.402191 B on L2','The contract reads its updated B balance.']
  ]
}

export function setupArchitecture() {
  let origin = 'user', selected = 0
  function select(index) {
    selected = index
    const steps = routes[origin]
    const [, , title, explanation, method, result] = steps[selected]
    press('.step', 'step', String(index))
    $('#step-location').textContent = 'Call ' + (index + 1) + ' of ' + steps.length + (origin === 'user' ? ' · on L1' : ' · on L2')
    $('#step-title').textContent = title
    $('#step-text').textContent = explanation
    $('#step-code').textContent = method
    $('#step-result').textContent = result
    $('#step-advance').textContent = selected === steps.length - 1 ? 'Start again' : 'Next step'
  }
  function change(route) {
    origin = route
    press('[data-route]', 'route', origin)
    const user = route === 'user'
    $('#auth-type').textContent = user ? 'ML-DSA-44' : 'Contract call'
    $('#auth-title').textContent = user ? 'Your L2 account' : 'Your L1 contract'
    $('#auth-description').textContent = user
      ? 'Your browser signs the five operations and a one-time transaction number with a separate key. The rollup checks that signature.'
      : 'The gateway selects the contract for your Ethereum address. The contract spends its own L2 balance without an ML-DSA signature.'
    $('#route-summary').textContent = user
      ? 'One signed L2 transaction makes five calls on L1. The swap output comes straight back to the same L2 account.'
      : 'One L1 contract makes four calls to L2. It reads a balance, trades through the pool on Chiado and checks the new balance before it returns.'
    $('#route-flow').replaceChildren(...routes[route].map(([symbol, name], i) => {
      const button = node('button','step')
      const box = node('span','icon')
      box.append(icon(symbol))
      button.append(box, node('span','',name))
      button.dataset.step = i
      button.onclick = () => select(i)
      return button
    }))
    select(0)
  }
  for (const button of $$('[data-route]')) button.onclick = () => change(button.dataset.route)
  $('#step-advance').onclick = () => select((selected + 1) % routes[origin].length)
  change('user')
}
