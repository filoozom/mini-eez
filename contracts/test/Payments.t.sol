// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {ExecutionEntry, ProofSystemBatchPerVerificationEntries as Batch} from "eez/interfaces/IEEZ.sol";
import {Vm} from "forge-std/Test.sol";
import {MiniBase} from "./helpers/MiniBase.sol";
import {MiniGateway, MiniPayments, MiniWallet, IMiniLedger} from "../src/MiniPayments.sol";

contract PaymentsTest is MiniBase {
    MiniPayments private router;
    address private wallet = makeAddr("wallet");
    address private other = makeAddr("other");
    address private first = makeAddr("first");
    address private second = makeAddr("second");
    address private account;
    address private token;
    bytes32 private constant S1 = keccak256("first transfer");
    bytes32 private constant S2 = keccak256("second transfer");

    function setUp() public override {
        super.setUp();
        router = new MiniPayments(new MiniGateway(vault, amm, tokenA, address(tokenB), address(proofSystem)));
        poster = address(router);
        account = router.accountFor(wallet);
        token = address(tokenA);
    }

    function _read(bytes32 root, address who, uint256 balance) private view returns (ExecutionEntry memory) {
        return _l1CallEntry(
            root, root, account, LEDGER, abi.encodeCall(IMiniLedger.balanceOf, (token, who)), true, abi.encode(balance)
        );
    }

    function _write(
        bytes32 from,
        bytes32 to,
        address recipient,
        uint256 n
    )
        private
        view
        returns (ExecutionEntry memory)
    {
        return _l1CallEntry(
            from,
            to,
            account,
            LEDGER,
            abi.encodeCall(IMiniLedger.transfer, (token, recipient, n)),
            true,
            abi.encode(true)
        );
    }

    // Signed EEZ entry fixtures test the L1 contract in isolation. e2e/web.sh builds the
    // same eight entries from actual trie balances, replays the receipts and checks roots.
    function _pair(uint256 after_) private view returns (Batch memory) {
        ExecutionEntry[] memory e = new ExecutionEntry[](8);
        e[0] = _read(S0, account, 18);
        e[1] = _read(S0, first, 3);
        e[2] = _read(S0, second, 6);
        e[3] = _write(S0, S1, first, 7);
        e[4] = _write(S1, S2, second, 4);
        e[5] = _read(S2, first, 10);
        e[6] = _read(S2, second, 10);
        e[7] = _read(S2, account, after_);
        return _batch(e, 0);
    }

    function test_OnlyWalletCanTriggerItsLedgerTransfer() public {
        assertTrue(account != wallet && account != router.accountFor(other));
        assertEq(account.code.length, 0);
        Batch memory b = _batch(_one(_write(S0, S1, first, 7)), 0);
        vm.expectRevert();
        vm.prank(other);
        router.pay(b, token, first, 7);
        vm.expectRevert();
        vm.prank(wallet);
        router.pay(b, token, second, 7);
        vm.expectRevert();
        vm.prank(wallet);
        router.pay(b, token, first, 8);
        assertEq(_root(), S0);
        assertEq(account.code.length, 0);
        assertEq(router.accountFor(other).code.length, 0);
        vm.prank(wallet);
        router.pay(b, token, first, 7);
        assertEq(_root(), S1);
        assertEq(MiniWallet(account).router(), address(router));
        assertEq(address(MiniWallet(account).ledger()), address(router.ledger()));
        vm.expectRevert(MiniWallet.Unauthorized.selector);
        vm.prank(wallet);
        MiniWallet(account).transfer(token, first, 7);
        vm.expectRevert(MiniWallet.Unauthorized.selector);
        vm.prank(other);
        MiniWallet(account).topUpPair(token, first, second, 10, 11);
    }

    function test_UsesBothBalanceResultsAndConsumesEightCalls() public {
        Batch memory b = _pair(7);
        vm.recordLogs();
        vm.prank(wallet);
        router.topUpPair(b, token, first, second, 10, 11);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 n;
        uint256 payments;
        for (uint256 i; i < logs.length; ++i) {
            Vm.Log memory l = logs[i];
            if (l.emitter == address(eez) && l.topics[0] == keccak256("ExecutionConsumed(bytes32,uint64,uint256)")) {
                assertEq(l.topics[1], b.entries[n].proxyEntryHash);
                assertEq(uint256(l.topics[2]), rid);
                assertEq(uint256(l.topics[3]), n++);
            }
            if (l.emitter == account && l.topics[0] == keccak256("Payment(address,address,uint256)")) {
                assertEq(address(uint160(uint256(l.topics[2]))), payments == 0 ? first : second);
                assertEq(abi.decode(l.data, (uint256)), payments++ == 0 ? 7 : 4);
            }
        }
        assertEq(n, 8);
        assertEq(payments, 2);
        assertEq(_root(), S2);
        assertEq(logs[logs.length - 1].emitter, address(router));
        assertEq(logs[logs.length - 1].topics[0], keccak256("BrowserBatch(address,bytes,bytes32)"));
    }

    function test_RevertsBothTransfersOnBadReadback() public {
        Batch memory b = _pair(8);
        vm.expectRevert(MiniWallet.UnexpectedBalance.selector);
        vm.prank(wallet);
        router.topUpPair(b, token, first, second, 10, 11);
        assertEq(_root(), S0);
        assertEq(account.code.length, 0);
    }

    function test_RejectsBudgetOverrunAndInvalidEnvelope() public {
        Batch memory b = _pair(7);
        vm.expectRevert(MiniWallet.LimitExceeded.selector);
        vm.prank(wallet);
        router.topUpPair(b, token, first, second, 10, 10);
        vm.expectRevert(MiniWallet.InvalidPayment.selector);
        vm.prank(wallet);
        router.topUpPair(b, token, first, first, 10, 11);
        vm.expectRevert(MiniPayments.InvalidBatch.selector);
        vm.prank(wallet);
        router.pay(b, token, first, 7);
        b.immediateEntryCount = 1;
        vm.expectRevert(MiniPayments.InvalidBatch.selector);
        vm.prank(wallet);
        router.topUpPair(b, token, first, second, 10, 11);
        b.immediateEntryCount = 0;
        b.bindMsgSenderInPublicInput = false;
        vm.expectRevert(MiniPayments.InvalidBatch.selector);
        vm.prank(wallet);
        router.topUpPair(b, token, first, second, 10, 11);
        assertEq(_root(), S0);
        assertEq(account.code.length, 0);
    }
}
