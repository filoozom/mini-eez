// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {ExecutionEntry, ProofSystemBatchPerVerificationEntries as Batch} from "eez/interfaces/IEEZ.sol";
import {MiniBase} from "./helpers/MiniBase.sol";
import {MiniGateway} from "../src/MiniGateway.sol";
import {MiniProgram} from "../src/MiniProgram.sol";
import {MiniAccounts, IBuilderGateway} from "../src/MiniAccounts.sol";
import {MiniAccount} from "../src/MiniAccount.sol";
import {ITestFunds} from "../src/MiniFunctionAccount.sol";
import {IMiniBridge, IMiniLedger} from "../src/interfaces/IMiniModules.sol";

contract KeepTokens {
    address private immutable token;

    constructor(address token_) {
        token = token_;
    }

    function executeCrossChain() external {
        ITestFunds(msg.sender).mint(token, 2 ether);
        ITestFunds(msg.sender).deposit(token, 2 ether);
    }

    function spendAgain(address account) external {
        ITestFunds(account).withdraw(token, 1 ether);
    }
}

contract SpendTokens {
    address private immutable token;
    address private immutable recipient;

    constructor(address token_, address recipient_) {
        token = token_;
        recipient = recipient_;
    }

    function executeCrossChain() external {
        uint256 n = IMiniLedger(msg.sender).balanceOf(token, msg.sender);
        require(n == 2 ether, "unexpected account balance");
        require(IMiniLedger(msg.sender).transfer(token, recipient, n / 2));
        ITestFunds(msg.sender).withdraw(token, n / 2);
    }
}

contract MissingSteps {
    function executeCrossChain() external {}
}

contract ConstructorCall {
    constructor() {
        ITestFunds(msg.sender).mint(address(1), 1);
    }
}

contract TwoRuns {
    struct Run {
        Batch batch;
        bytes32 nonce;
        bytes creation;
        MiniProgram.Step[] steps;
    }

    function both(MiniAccounts factory, Run calldata first, Run calldata second) external {
        address old = factory.deployFunction(first.batch, first.nonce, first.creation, first.steps);
        _checkClosed(old, factory.accountFor(address(this)));
        factory.deployFunction(second.batch, second.nonce, second.creation, second.steps);
        _checkClosed(old, factory.accountFor(address(this)));
    }

    function _checkClosed(address old, address account) private {
        (bool ok, bytes memory reason) = old.call(abi.encodeCall(KeepTokens.spendAgain, (account)));
        require(!ok && bytes4(reason) == MiniAccount.Unauthorized.selector, "permission survived run");
    }
}

contract AccountsTest is MiniBase {
    MiniAccounts private factory;
    address private wallet = makeAddr("wallet");
    address private recipient = makeAddr("recipient");
    bytes32 private constant S1 = keccak256("kept");
    bytes32 private constant S2 = keccak256("sent");
    bytes32 private constant S3 = keccak256("withdrawn");
    address private account;
    address private token;

    function setUp() public override {
        super.setUp();
        MiniGateway gateway = new MiniGateway(vault, amm, tokenA, address(tokenB), address(proofSystem));
        factory = new MiniAccounts(IBuilderGateway(address(gateway)));
        poster = address(factory);
        token = address(tokenA);
        account = factory.accountFor(wallet);
    }

    function _keep() private view returns (TwoRuns.Run memory r) {
        r.creation = abi.encodePacked(type(KeepTokens).creationCode, abi.encode(token));
        r.nonce = keccak256("first run");
        r.steps = new MiniProgram.Step[](2);
        r.steps[0] = MiniProgram.Step(MiniProgram.Action.Mint, token, address(0), 2 ether);
        r.steps[1] = MiniProgram.Step(MiniProgram.Action.Deposit, token, address(0), 2 ether);
        ExecutionEntry[] memory e = new ExecutionEntry[](1);
        bytes memory deposit = abi.encodeCall(IMiniBridge.mint, (token, account, 2 ether));
        e[0] = _l1CallEntry(S0, S1, address(vault), BRIDGE, deposit, true, abi.encode(true));
        r.batch = _batch(e, 0);
    }

    function _spend() private view returns (TwoRuns.Run memory r) {
        r.creation = abi.encodePacked(type(SpendTokens).creationCode, abi.encode(token, recipient));
        r.nonce = keccak256("second run");
        r.steps = new MiniProgram.Step[](3);
        r.steps[0] = MiniProgram.Step(MiniProgram.Action.BalanceOf, token, address(0), 0);
        r.steps[1] = MiniProgram.Step(MiniProgram.Action.Transfer, token, recipient, 1 ether);
        r.steps[2] = MiniProgram.Step(MiniProgram.Action.Withdraw, token, address(0), 1 ether);
        ExecutionEntry[] memory e = new ExecutionEntry[](3);
        bytes memory read = abi.encodeCall(IMiniLedger.balanceOf, (token, account));
        bytes memory send = abi.encodeCall(IMiniLedger.transfer, (token, recipient, 1 ether));
        bytes memory withdraw = abi.encodeCall(IMiniBridge.burn, (token, account, 1 ether));
        e[0] = _l1CallEntry(S1, S1, account, LEDGER, read, true, abi.encode(2 ether));
        e[1] = _l1CallEntry(S1, S2, account, LEDGER, send, true, abi.encode(true));
        e[2] = _l1CallEntry(S2, S3, address(vault), BRIDGE, withdraw, true, abi.encode(true));
        r.batch = _batch(e, 0);
    }

    function _run(TwoRuns.Run memory r) private returns (address) {
        vm.prank(wallet);
        return factory.deployFunction(r.batch, r.nonce, r.creation, r.steps);
    }

    function test_DepositSurvivesAndNewProgramCanSpend() public {
        uint256 escrow = tokenA.balanceOf(address(vault));
        assertEq(account.code.length, 0);
        TwoRuns.Run memory first = _keep();
        address old = _run(first);
        assertEq(old, factory.programFor(wallet, first.nonce, keccak256(first.creation)));
        assertEq(MiniAccount(account).wallet(), wallet);
        assertEq(address(MiniAccount(account).factory()), address(factory));
        assertEq(_root(), S1);
        assertEq(tokenA.balanceOf(address(vault)), escrow + 2 ether);
        vm.expectRevert(MiniAccount.Unauthorized.selector);
        KeepTokens(old).spendAgain(account);
        TwoRuns.Run memory second = _spend();
        address fresh = _run(second);
        assertEq(fresh, factory.programFor(wallet, second.nonce, keccak256(second.creation)));
        assertNotEq(fresh, old);
        assertEq(factory.accountFor(wallet), account);
        assertNotEq(factory.accountFor(recipient), account);
        assertEq(_root(), S3);
        assertEq(tokenA.balanceOf(address(vault)), escrow + 1 ether);
        assertEq(tokenA.balanceOf(wallet), 1 ether);
        vm.expectRevert(MiniAccount.Unauthorized.selector);
        vm.prank(fresh);
        MiniAccount(account).withdraw(token, 1);
    }

    function test_ContractWalletCanUseTwoProgramsInOneTransaction() public {
        TwoRuns owner = new TwoRuns();
        account = factory.accountFor(address(owner));
        owner.both(factory, _keep(), _spend());
        assertEq(MiniAccount(account).wallet(), address(owner));
        assertEq(_root(), S3);
        assertEq(tokenA.balanceOf(address(owner)), 1 ether);
    }

    function test_OnlyFactoryMaySelectProgramAndWallet() public {
        _run(_keep());
        TwoRuns.Run memory second = _spend();
        vm.expectRevert(MiniAccount.Unauthorized.selector);
        vm.prank(wallet);
        MiniAccount(account).install(wallet, second.nonce, second.creation);
        vm.expectRevert(MiniAccount.Unauthorized.selector);
        vm.prank(wallet);
        MiniAccount(account).run(recipient, second.steps);
        vm.expectRevert(MiniAccount.Unauthorized.selector);
        vm.prank(address(factory));
        MiniAccount(account).install(recipient, second.nonce, second.creation);
        vm.expectRevert();
        vm.prank(recipient);
        factory.deployFunction(second.batch, second.nonce, second.creation, second.steps);
        assertEq(_root(), S1);
        assertEq(MiniAccount(account).wallet(), wallet);
    }

    function test_RejectChangedRecipientAmountAndMissingCalls() public {
        _run(_keep());
        TwoRuns.Run memory second = _spend();
        second.steps[1].account = makeAddr("different");
        vm.expectRevert(abi.encodeWithSelector(MiniAccount.UnexpectedCall.selector, 1));
        _run(second);
        second.steps[1].account = recipient;
        second.steps[2].amount = 2 ether;
        vm.expectRevert(abi.encodeWithSelector(MiniAccount.UnexpectedCall.selector, 2));
        _run(second);
        second.creation = type(MissingSteps).creationCode;
        vm.expectRevert(abi.encodeWithSelector(MiniAccount.UnexpectedCall.selector, 0));
        _run(second);
        assertEq(_root(), S1);
        assertEq(tokenA.balanceOf(wallet), 0);
        _run(_spend());
        assertEq(_root(), S3);
    }

    function test_ConstructorHasNoPermissionsAndOnlyValidBatchIsPosted() public {
        TwoRuns.Run memory first = _keep();
        first.creation = type(ConstructorCall).creationCode;
        vm.expectRevert(MiniAccount.DeploymentFailed.selector);
        _run(first);
        first.batch.bindMsgSenderInPublicInput = false;
        vm.expectRevert(MiniAccounts.InvalidBatch.selector);
        _run(first);
        first.batch.bindMsgSenderInPublicInput = true;
        first.batch.entries[0].success = false;
        vm.expectRevert(MiniAccounts.InvalidBatch.selector);
        _run(first);
        assertEq(account.code.length, 0);
        assertEq(_root(), S0);
    }
}
