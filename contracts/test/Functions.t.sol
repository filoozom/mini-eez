// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {ExecutionEntry, ProofSystemBatchPerVerificationEntries as Batch} from "eez/interfaces/IEEZ.sol";
import {Vm} from "forge-std/Test.sol";
import {MiniBase} from "./helpers/MiniBase.sol";
import {MiniGateway} from "../src/MiniGateway.sol";
import {MiniProgram} from "../src/MiniProgram.sol";
import {MiniFunctions, IBuilderGateway} from "../src/MiniFunctions.sol";
import {MiniFunctionAccount, ITestFunds} from "../src/MiniFunctionAccount.sol";
import {IMiniBridge, IMiniLedger} from "../src/interfaces/IMiniModules.sol";

contract WithdrawFunction {
    address private immutable token;
    uint256 public result;

    constructor(address token_) {
        token = token_;
    }

    function executeCrossChain() external {
        ITestFunds(msg.sender).mint(token, 1 ether);
        ITestFunds(msg.sender).deposit(token, 1 ether);
        result = IMiniLedger(msg.sender).balanceOf(token, msg.sender);
        require(result == 1 ether, "unexpected return value");
        ITestFunds(msg.sender).withdraw(token, result);
        require(IMiniLedger(msg.sender).balanceOf(token, msg.sender) == 0, "funds left");
    }
}

contract PrematureFunction {
    constructor() {
        ITestFunds(msg.sender).mint(address(1), 1);
    }
}

contract SkipFunction {
    function executeCrossChain() external {}
}

contract FunctionsTest is MiniBase {
    MiniFunctions private factory;
    address private wallet = makeAddr("wallet");
    bytes32 private constant NONCE = keccak256("test function");
    bytes32 private constant S1 = keccak256("deposit");
    bytes32 private constant S2 = keccak256("withdraw");
    address private account;
    address private token;
    bytes private creation;

    function setUp() public override {
        super.setUp();
        MiniGateway gateway = new MiniGateway(vault, amm, tokenA, address(tokenB), address(proofSystem));
        factory = new MiniFunctions(IBuilderGateway(address(gateway)));
        poster = address(factory);
        token = address(tokenA);
        creation = abi.encodePacked(type(WithdrawFunction).creationCode, abi.encode(token));
        account = factory.accountFor(wallet, NONCE, keccak256(creation));
    }

    function _steps() private view returns (MiniProgram.Step[] memory s) {
        s = new MiniProgram.Step[](5);
        s[0] = MiniProgram.Step(MiniProgram.Action.Mint, token, address(0), 1 ether);
        s[1] = MiniProgram.Step(MiniProgram.Action.Deposit, token, address(0), 1 ether);
        s[2] = MiniProgram.Step(MiniProgram.Action.BalanceOf, token, address(0), 0);
        s[3] = MiniProgram.Step(MiniProgram.Action.Withdraw, token, address(0), 1 ether);
        s[4] = s[2];
    }

    function _entries(uint256 result) private view returns (ExecutionEntry[] memory e) {
        e = new ExecutionEntry[](4);
        bytes memory read = abi.encodeCall(IMiniLedger.balanceOf, (token, account));
        bytes memory deposit = abi.encodeCall(IMiniBridge.mint, (token, account, 1 ether));
        bytes memory withdraw = abi.encodeCall(IMiniBridge.burn, (token, account, 1 ether));
        e[0] = _l1CallEntry(S0, S1, address(vault), BRIDGE, deposit, true, abi.encode(true));
        e[1] = _l1CallEntry(S1, S1, account, LEDGER, read, true, abi.encode(result));
        e[2] = _l1CallEntry(S1, S2, address(vault), BRIDGE, withdraw, true, abi.encode(true));
        e[3] = _l1CallEntry(S2, S2, account, LEDGER, read, true, abi.encode(0));
    }

    function test_DeploysGivenCodeAndWithdrawsReturnedBalance() public {
        Batch memory b = _batch(_entries(1 ether), 0);
        MiniProgram.Step[] memory s = _steps();
        uint256 before_ = tokenA.balanceOf(address(vault));
        assertEq(account.code.length, 0);
        vm.recordLogs();
        vm.prank(wallet);
        address program = factory.deployFunction(b, NONCE, creation, s);
        assertEq(program, vm.computeCreateAddress(account, 1));
        assertEq(WithdrawFunction(program).result(), 1 ether);
        assertEq(MiniFunctionAccount(account).wallet(), wallet);
        assertEq(MiniFunctionAccount(account).cursor(), 5);
        assertEq(tokenA.balanceOf(wallet), 1 ether);
        assertEq(tokenA.balanceOf(account), 0);
        assertEq(tokenA.balanceOf(address(vault)), before_);
        assertEq(_root(), S2);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 n;
        for (uint256 i; i < logs.length; ++i) {
            Vm.Log memory l = logs[i];
            if (l.emitter == address(eez) && l.topics[0] == keccak256("ExecutionConsumed(bytes32,uint64,uint256)")) {
                assertEq(l.topics[1], b.entries[n].proxyEntryHash);
                assertEq(uint256(l.topics[2]), rid);
                assertEq(uint256(l.topics[3]), n++);
            }
        }
        assertEq(n, 4);
        Vm.Log memory deployed = logs[logs.length - 2];
        assertEq(deployed.emitter, address(factory));
        assertEq(deployed.topics[0], MiniFunctions.FunctionExecuted.selector);
        assertEq(address(uint160(uint256(deployed.topics[1]))), wallet);
        assertEq(address(uint160(uint256(deployed.topics[2]))), program);
        assertEq(deployed.topics[3], NONCE);
        assertEq(deployed.data, abi.encode(account, keccak256(creation), program.codehash, s));
        assertEq(logs[logs.length - 1].topics[0], MiniFunctions.BrowserBatch.selector);
        vm.expectRevert(MiniFunctionAccount.Unauthorized.selector);
        vm.prank(program);
        MiniFunctionAccount(account).withdraw(token, 1);
        vm.expectRevert(MiniFunctionAccount.Unauthorized.selector);
        vm.prank(wallet);
        MiniFunctionAccount(account).install(creation);
        vm.expectRevert(MiniFunctionAccount.Unauthorized.selector);
        vm.prank(address(factory));
        MiniFunctionAccount(account).run(wallet, s);
    }

    function test_FailedConditionRevertsDeploymentEscrowAndRoot() public {
        Batch memory b = _batch(_entries(0), 0);
        MiniProgram.Step[] memory s = _steps();
        uint256 supply = tokenA.totalSupply();
        vm.expectRevert("unexpected return value");
        vm.prank(wallet);
        factory.deployFunction(b, NONCE, creation, s);
        assertEq(_root(), S0);
        assertEq(tokenA.totalSupply(), supply);
        assertEq(account.code.length, 0);
        assertEq(vm.computeCreateAddress(account, 1).code.length, 0);
    }

    function test_CannotSkipOrChangeAnApprovedCall() public {
        Batch memory b = _batch(_entries(1 ether), 0);
        MiniProgram.Step[] memory s = _steps();
        vm.expectRevert(abi.encodeWithSelector(MiniFunctionAccount.UnexpectedCall.selector, 0));
        vm.prank(wallet);
        factory.deployFunction(b, NONCE, type(SkipFunction).creationCode, s);
        s[3].amount = 2 ether;
        vm.expectRevert(abi.encodeWithSelector(MiniFunctionAccount.UnexpectedCall.selector, 3));
        vm.prank(wallet);
        factory.deployFunction(b, NONCE, creation, s);
        assertEq(_root(), S0);
        assertEq(tokenA.balanceOf(wallet), 0);
        assertEq(account.code.length, 0);
    }

    function test_BindsAccountToWalletNonceAndBytecode() public {
        assertTrue(factory.accountFor(address(42), NONCE, keccak256(creation)) != account);
        assertTrue(factory.accountFor(wallet, bytes32(uint256(1)), keccak256(creation)) != account);
        assertTrue(factory.accountFor(wallet, NONCE, keccak256(type(SkipFunction).creationCode)) != account);
        Batch memory b = _batch(_entries(1 ether), 0);
        MiniProgram.Step[] memory s = _steps();
        vm.expectRevert();
        vm.prank(address(42));
        factory.deployFunction(b, NONCE, creation, s);
        vm.expectRevert(MiniFunctionAccount.DeploymentFailed.selector);
        vm.prank(wallet);
        factory.deployFunction(b, NONCE, type(PrematureFunction).creationCode, s);
        assertEq(_root(), S0);
    }

    function test_RejectsInvalidEnvelopeAndEmptyCode() public {
        Batch memory b = _batch(_entries(1 ether), 0);
        MiniProgram.Step[] memory s = _steps();
        vm.expectRevert(MiniFunctions.InvalidBatch.selector);
        factory.deployFunction(b, NONCE, "", s);
        vm.expectRevert(MiniFunctions.InvalidBatch.selector);
        factory.deployFunction(b, bytes32(0), creation, s);
        vm.expectRevert(MiniFunctions.InvalidBatch.selector);
        factory.deployFunction(b, NONCE, creation, new MiniProgram.Step[](9));
        b.bindMsgSenderInPublicInput = false;
        vm.expectRevert(MiniFunctions.InvalidBatch.selector);
        factory.deployFunction(b, NONCE, creation, s);
        b.bindMsgSenderInPublicInput = true;
        b.entries[0].success = false;
        vm.expectRevert(MiniFunctions.InvalidBatch.selector);
        factory.deployFunction(b, NONCE, creation, s);
        assertEq(_root(), S0);
    }
}
