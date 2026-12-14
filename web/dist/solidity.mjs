// Files passed to solc and to Sourcify. The editor text is a Solidity free
// function, so the fixed signature needs no visibility modifier.
export const compilerVersion='0.8.34+commit.80d5c536'
export const liveExample='0x5d7059d57c76e02896ed31cc0d31253b08a4299bb16b90a6c3e07b9a2d02893c'
// Only the body belongs to the textarea. These delimiters are part of the
// compiler input regardless of what the visitor types, pastes or deletes.
export const signature='function executeCrossChain() {'
export const indent='  '
export const starterBody='\n'+indent+'// Write code here\n'+indent
export const functionSource=body=>signature+'\n'+body+'\n}'
export const template=functionSource(starterBody)
export function bodyOf(source) {
  if (!source.startsWith(signature+'\n') || !source.endsWith('\n}'))
    throw new Error('Expected the complete executeCrossChain function.')
  return source.slice(signature.length+1,-2)
}

export const examples={
  check:`function executeCrossChain() {
  uint256 held = l2.balanceOf(A, walletProxy);
  if (held < ONE) {
    uint256 extra = l2.balanceOf(A, browser);
    require(extra >= ONE - held, "Need one A in total");
  }
}`,
  send:`function executeCrossChain() {
  uint256 start = l2.balanceOf(A, msg.sender);
  l1.mint(A, ONE);
  l1.deposit(A, ONE);

  uint256 added = l2.balanceOf(A, msg.sender) - start;
  require(l2.transfer(A, browser, added));
}`,
  proxy:`function executeCrossChain() {
  uint256 start = l2.balanceOf(A, msg.sender);
  l1.mint(A, ONE);
  l1.deposit(A, ONE);

  require(l2.balanceOf(A, msg.sender) == start + ONE);
}`,
  split:`function executeCrossChain() {
  uint256 start = l2.balanceOf(A, msg.sender);
  l1.mint(A, 2 * ONE);
  l1.deposit(A, 2 * ONE);

  uint256 added = l2.balanceOf(A, msg.sender) - start;
  require(l2.transfer(A, browser, added / 2));
  require(l2.balanceOf(A, msg.sender) == start + ONE);
}`,
  withdraw:`function executeCrossChain() {
  uint256 start = l2.balanceOf(B, msg.sender);
  l1.mint(B, ONE);
  l1.deposit(B, ONE);

  uint256 added = l2.balanceOf(B, msg.sender) - start;
  l1.withdraw(B, added);
  require(l2.balanceOf(B, msg.sender) == start);
}`,
  spend:`function executeCrossChain() {
  uint256 held = l2.balanceOf(A, msg.sender);
  require(held >= ONE / 2, "Keep at least 0.5 A first");
  require(l2.transfer(A, browser, ONE / 2));
}`,
  redeem:`function executeCrossChain() {
  uint256 held = l2.balanceOf(A, msg.sender);
  require(held >= ONE / 2, "Keep at least 0.5 A first");
  l1.withdraw(A, ONE / 2);
}`
}

// Same ABI as contracts/src/interfaces/IMiniModules.sol. These are native Rust
// modules exposed by EEZ. A ledger read consumes a normal entry, not STATICCALL.
export const ledger=`interface IMiniLedger {
    function balanceOf(address token, address owner)
        external returns (uint256);

    function transfer(address token, address to, uint256 amount)
        external returns (bool);
}`
export const bridge=`interface IMiniBridge {
    function mint(address token, address to, uint256 amount)
        external returns (bool);

    function burn(address token, address from, uint256 amount)
        external returns (bool);
}`

const funds=`interface ITestFunds {
    function mint(address token, uint256 amount) external;
    function deposit(address token, uint256 amount) external;
    function withdraw(address token, uint256 amount) external;
}`
const license='// SPDX-License-Identifier: UNLICENSED\npragma solidity 0.8.34;\n'
const preamble=license+'import {A, B, ONE, browser, walletProxy, l1, l2} from "./MinEEZ.sol";\n\n'
// Preserve the original source bytes when reproducing a historical function.
const legacyHeader=`// Each transaction gets its own call account. It is msg.sender while
// executeCrossChain runs. It checks every argument and forwards the calls.`
const accountHeader=`// The wallet's account is msg.sender for every run. Only the current
// function can ask it to make the agreed calls, in order.`
const bindings=`library l1 {
    function mint(address token, uint256 amount) internal {
        ITestFunds(msg.sender).mint(token, amount);
    }

    function deposit(address token, uint256 amount) internal {
        ITestFunds(msg.sender).deposit(token, amount);
    }

    function withdraw(address token, uint256 amount) internal {
        ITestFunds(msg.sender).withdraw(token, amount);
    }
}

library l2 {
    function balanceOf(address token, address owner) internal returns (uint256) {
        return IMiniLedger(msg.sender).balanceOf(token, owner);
    }

    function transfer(address token, address to, uint256 amount) internal returns (bool) {
        return IMiniLedger(msg.sender).transfer(token, to, amount);
    }
}`
const wrapper=license+`import {executeCrossChain as runFunction} from "./Function.sol";

contract CrossChainDemo {
    bool public executed;

    function executeCrossChain() external {
        require(!executed, "Already executed");
        executed = true;
        runFunction();
    }
}
`

export function compilerInput(text,deployment,state){
  if (typeof text!=='string' || new TextEncoder().encode(text).length>4096)
    throw new Error('Keep your function below 4,096 bytes.')
  const literal=address=>{
    if(!/^0x[0-9a-f]{40}$/i.test(address)) throw new Error('Missing contract address.')
    return 'address(bytes20(hex"'+address.slice(2)+'"))'
  }
  // With no wallet the editor can check syntax only. A deployment is always
  // recompiled with actual addresses from the verified state.
  const proxy=state?.account || state?.proxy
  const constants=[
    'address constant A = '+literal(deployment.tokenA)+';',
    'address constant B = '+literal(deployment.tokenB)+';',
    'uint256 constant ONE = 1e18;',
    'address constant browser = '+(state?.user?literal(state.user.address):'address(0)')+';',
    'address constant walletProxy = '+(proxy?literal(proxy.address):'address(0)')+';'
  ]
  const header=state?.account?accountHeader:legacyHeader
  const support=license+'\n'+[constants.join('\n'),ledger,bridge,funds,header+'\n'+bindings].join('\n\n')+'\n'
  return {
    compilerVersion,contractIdentifier:'CrossChainDemo.sol:CrossChainDemo',
    stdJsonInput:{language:'Solidity',sources:{
      'Function.sol':{content:preamble+text+'\n'},
      'MinEEZ.sol':{content:support},
      'CrossChainDemo.sol':{content:wrapper}
    },settings:{evmVersion:'prague',optimizer:{enabled:true,runs:200},outputSelection:{
        'Function.sol':{'':['ast']},
        'CrossChainDemo.sol':{'CrossChainDemo':['evm.bytecode.object','evm.deployedBytecode.object']}
      }}}
  }
}

function lineAt(input,offset) {
  const text=input.stdJsonInput.sources['Function.sol'].content
  const prefix=new TextDecoder().decode(new TextEncoder().encode(text).slice(0,offset))
  return Math.max(1,prefix.split('\n').length-preamble.split('\n').length+1)
}

// This code editor is scoped to one function using the documented calls. Use
// solc's typed syntax tree for diagnostics. Execution and discovery use the EVM.
function validate(input,ast) {
  const bad=(item,reason)=>{
    throw new Error('Line '+lineAt(input,Number(item.src.split(':')[0]))+' · '+reason)
  }
  const fn=ast.nodes[2]
  if(ast.nodes.length!==3 || fn?.nodeType!=='FunctionDefinition' || fn.name!=='executeCrossChain' ||
     fn.parameters.parameters.length || fn.returnParameters.parameters.length || !fn.body)
    throw new Error('Keep one function named executeCrossChain() with no arguments or return values.')
  if(!fn.body.statements.length) throw new Error('Add a call inside the braces or choose an example.')
  let calls=0
  function visit(item){
    if (!item || typeof item!=='object') return
    if (['InlineAssembly','NewExpression','TryStatement','FunctionCallOptions','FunctionTypeName','EmitStatement'].includes(item.nodeType))
      bad(item,'Use the supplied l1 and l2 methods and local Solidity calculations.')
    if (item.nodeType==='MemberAccess') {
      const owner=item.expression.name, member=item.memberName
      if (owner==='l2' && ['balanceOf','transfer'].includes(member)) calls++
      else if (owner==='l1' && ['deposit','withdraw'].includes(member)) calls++
      else if (!(owner==='msg' && member==='sender') && !(owner==='l1' && member==='mint'))
        bad(item,'Only l1, l2 and msg.sender are available here.')
    }
    if (item.nodeType==='FunctionCall'){
      const e=item.expression
      if (e.nodeType!=='MemberAccess' && e.nodeType!=='ElementaryTypeNameExpression' &&
          !(e.nodeType==='Identifier' && ['require','assert','revert'].includes(e.name)))
        bad(item,'Use l1, l2, require or assert. External contracts are outside this demo.')
    }
    for (const child of Object.values(item)) visit(child)
  }
  visit(fn.body)
  if (!calls) throw new Error('Include at least one L2 call. Deposit, read a balance, transfer or withdraw.')
}

export function checkedOutput(input,output) {
  const error=output.errors?.find(e=>e.severity==='error')
  if(error){
    const location=error.sourceLocation
    const prefix=location?.file==='Function.sol'?'Line '+lineAt(input,location.start)+' · ':''
    const message=error.message.includes('"mint"') || error.message.includes('"deposit"') ?
      'Use l1.mint(A, ONE) for the faucet and l1.deposit(A, ONE) to credit L2.' : error.message
    throw new Error(prefix+message)
  }
  validate(input,output.sources['Function.sol'].ast)
  const evm=output.contracts['CrossChainDemo.sol'].CrossChainDemo.evm
  const creation='0x'+evm.bytecode.object, runtime='0x'+evm.deployedBytecode.object
  if (creation.length>2+8192*2) throw new Error('The compiled contract exceeds 8 KiB. Shorten your function.')
  return {creation,runtime,input,text:input.stdJsonInput.sources['Function.sol'].content.slice(preamble.length,-1)}
}

export async function compileFunction(text,deployment,state){
  const input=compilerInput(text,deployment,state)
  const output=await new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./compiler.js',import.meta.url))
    const stop=()=>{clearTimeout(timer);worker.terminate()}
    const timer=setTimeout(()=>{stop();reject(new Error('The compiler timed out. Check your connection or shorten the function.'))},45000)
    worker.onmessage=({data})=>{stop();if(data.error) reject(new Error(data.error));else resolve(data.output)}
    worker.onerror=()=>{stop();reject(new Error('The local Solidity compiler failed to load. Refresh and retry.'))}
    worker.postMessage(input)
  })
  return checkedOutput(input,output)
}
