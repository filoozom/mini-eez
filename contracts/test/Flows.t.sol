// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {Vm} from "forge-std/Test.sol";
import {console2} from "forge-std/console2.sol";
import {EEZ} from "eez/EEZ.sol";
import {EEZBase} from "eez/base/EEZBase.sol";
import {ExecutionEntry, L2ToL1Call, ProofSystemBatchPerVerificationEntries} from "eez/interfaces/IEEZ.sol";

import {MiniBase} from "./helpers/MiniBase.sol";
import {MiniGateway} from "../src/MiniGateway.sol";
import {MiniVault} from "../src/MiniVault.sol";
import {MiniAMM} from "../src/MiniAMM.sol";
import {L1Demo} from "../src/L1Demo.sol";
import {IMiniBridge, IMiniLedger} from "../src/interfaces/IMiniModules.sol";

/// @notice End-to-end flows at the EEZ level with hand-built, signed batches.
///         (A) L2 → L1: one immediate L2Tx entry running bridge-out → swap → bridge-in.
///         (B) L1 → L2: deferred L1Call entries consumed by `L1Demo.roundTrip` in the same block.
/// @dev Abstract so the same suite runs locally (`FlowsLocalTest`) and on a Chiado fork against the
///      live devnet registry (`FlowsForkTest`).
abstract contract FlowsBase is MiniBase {
    address internal user = makeAddr("l2user"); // an L2 account (no L1 key needed)
    address internal alice = makeAddr("alice");
    address internal frontRunner = makeAddr("frontRunner");

    bytes32 internal constant S1 = keccak256("eez-mini/test/S1");
    bytes32 internal constant S2 = keccak256("eez-mini/test/S2");
    bytes32 internal constant S3 = keccak256("eez-mini/test/S3");

    // ── Flow A pieces ──

    struct FlowA {
        uint256 amountIn;
        uint256 amountOut;
        uint256 minOut;
        L2ToL1Call[] calls;
        bytes[] rets;
    }

    /// @dev The five L1 calls of the demo L2 transaction (SPEC §5): BridgeOut(OwnProxy) A, L1Call approve,
    ///      L1Call swap, L1Call approve, BridgeIn B. `amountOut` is what the composer's simulation saw.
    function _flowA(uint256 amountIn, uint256 amountOut) internal view returns (FlowA memory f) {
        f.amountIn = amountIn;
        f.amountOut = amountOut;
        f.minOut = amountOut * 99 / 100;
        address up = _proxyOf(user);
        f.calls = new L2ToL1Call[](5);
        f.rets = new bytes[](5);
        f.calls[0] = _l2Call(
            BRIDGE, address(vault), abi.encodeCall(MiniVault.releaseToProxy, (address(tokenA), user, amountIn))
        );
        f.rets[0] = abi.encode(true);
        f.calls[1] = _l2Call(user, address(tokenA), abi.encodeWithSignature("approve(address,uint256)", amm, amountIn));
        f.rets[1] = abi.encode(true);
        f.calls[2] =
            _l2Call(user, address(amm), abi.encodeCall(MiniAMM.swapExactIn, (address(tokenA), amountIn, f.minOut, up)));
        f.rets[2] = abi.encode(amountOut);
        f.calls[3] =
            _l2Call(user, address(tokenB), abi.encodeWithSignature("approve(address,uint256)", vault, amountOut));
        f.rets[3] = abi.encode(true);
        f.calls[4] = _l2Call(BRIDGE, address(vault), abi.encodeCall(MiniVault.pull, (address(tokenB), user, amountOut)));
        f.rets[4] = abi.encode(amountOut);
    }

    function _frontRun(uint256 amountA) internal {
        vm.startPrank(frontRunner, frontRunner);
        tokenA.mint(frontRunner, amountA);
        tokenA.approve(address(amm), amountA);
        amm.swapExactIn(address(tokenA), amountA, 0, frontRunner);
        vm.stopPrank();
    }

    // ══════════════════════════════════════════════
    //  (A) L2 → L1 round trip as ONE immediate L2Tx
    // ══════════════════════════════════════════════

    function test_FlowA_L2TxRoundTrip() public {
        tokenA.mint(address(vault), 1_000 ether); // inventory backing earlier L2 deposits (part of S0)
        uint256 amountIn = 100 ether;
        uint256 quoted = amm.getAmountOut(address(tokenA), amountIn);
        FlowA memory f = _flowA(amountIn, quoted);
        ExecutionEntry memory e = _l2TxEntry(S0, S1, f.calls, f.rets);

        uint256 vaultA = tokenA.balanceOf(address(vault));
        uint256 vaultB = tokenB.balanceOf(address(vault));
        address up = _proxyOf(user);
        assertEq(up.code.length, 0, "user proxy not yet deployed");

        vm.recordLogs();
        uint256 gasPost = _post(_one(e), 1);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        console2.log("gas flowA postAndVerifyBatch (1 immediate L2Tx, 5 L1 calls):", gasPost);

        assertEq(_root(), S1, "root advanced");
        assertEq(tokenA.balanceOf(address(vault)), vaultA - amountIn, "vault A released");
        assertEq(tokenB.balanceOf(address(vault)), vaultB + quoted, "vault B pulled");
        assertEq(tokenA.balanceOf(up), 0, "proxy A spent");
        assertEq(tokenB.balanceOf(up), 0, "proxy B pulled");
        assertGt(up.code.length, 0, "user proxy deployed");
        assertEq(tokenA.allowance(up, address(amm)), 0, "allowance consumed");

        assertTrue(_hasLog(logs, address(eez), EEZ.EntryExecuted.selector), "EntryExecuted");
        assertTrue(_hasLog(logs, address(eez), EEZ.L2ExecutionPerformed.selector), "L2ExecutionPerformed");
        assertTrue(_hasLog(logs, address(eez), EEZ.BatchPosted.selector), "BatchPosted");
        assertFalse(_hasLog(logs, address(eez), EEZ.L2TxSkipped.selector), "no skip");
        // FINDING: the immediate path does NOT emit `L2TxExecuted` — that event only fires from the
        // permissionless `executeL2Txs(rid)` (queued L2Txs). Followers must key on EntryExecuted /
        // L2ExecutionPerformed(rid, newRoot, ·) for immediate L2Txs.
        assertFalse(_hasLog(logs, address(eez), EEZ.L2TxExecuted.selector), "no L2TxExecuted on immediate path");
        assertTrue(_hasLog(logs, address(vault), MiniVault.ReleasedToProxy.selector), "ReleasedToProxy");
        assertTrue(_hasLog(logs, address(vault), MiniVault.Pulled.selector), "Pulled");
    }

    /// @notice Price moved between the composer's simulation and the post: the swap returns a different
    ///         amount, the pull of the simulated amount fails, the rolling hash diverges → the entry
    ///         reverts inside EEZ's try/catch. As it is the ONLY leading L2Tx, EEZ unwinds the whole post
    ///         with `AllImmediateL2TxsFailed()` — nothing moves and the root stays.
    function test_FlowA_PriceMoved_SoleEntry_RevertsWholePost() public {
        tokenA.mint(address(vault), 1_000 ether);
        uint256 amountIn = 100 ether;
        FlowA memory f = _flowA(amountIn, amm.getAmountOut(address(tokenA), amountIn));
        ExecutionEntry memory e = _l2TxEntry(S0, S1, f.calls, f.rets);

        _frontRun(5_000 ether);

        uint256 vaultA = tokenA.balanceOf(address(vault));
        ProofSystemBatchPerVerificationEntries memory b = _batch(_one(e), 1); // signs; build before prank
        vm.prank(poster, poster);
        vm.expectRevert(EEZ.AllImmediateL2TxsFailed.selector);
        eez.postAndVerifyBatch(b);

        assertEq(_root(), S0, "root unchanged");
        assertEq(tokenA.balanceOf(address(vault)), vaultA, "vault unchanged");
        assertEq(eez.lastVerifiedBlock(rid), 0, "not verified");
    }

    /// @notice Same mismatch, but the failing L2Tx is NOT the only one: entry 0 (a plain bridge-out to
    ///         alice, S0→S1) commits, entry 1 (the swap tx, S1→S2) is skipped with
    ///         `L2TxSkipped(1, RollingHashMismatch())`, the post SUCCEEDS and the root stays at S1.
    ///         Any later entry pinned to S2 can then never match (RootMismatch / ExecutionNotFound).
    function test_FlowA_PriceMoved_SecondEntry_SkippedPostSucceeds() public {
        tokenA.mint(address(vault), 1_000 ether);
        L2ToL1Call[] memory c0 = new L2ToL1Call[](1);
        bytes[] memory r0 = new bytes[](1);
        c0[0] = _l2Call(BRIDGE, address(vault), abi.encodeCall(MiniVault.release, (address(tokenA), alice, 7 ether)));
        r0[0] = abi.encode(true);

        uint256 amountIn = 100 ether;
        FlowA memory f = _flowA(amountIn, amm.getAmountOut(address(tokenA), amountIn));

        ExecutionEntry[] memory es = new ExecutionEntry[](2);
        es[0] = _l2TxEntry(S0, S1, c0, r0);
        es[1] = _l2TxEntry(S1, S2, f.calls, f.rets);

        _frontRun(5_000 ether);
        uint256 vaultA = tokenA.balanceOf(address(vault));

        vm.expectEmit(true, false, false, true, address(eez));
        emit EEZ.L2TxSkipped(1, abi.encodeWithSelector(EEZBase.RollingHashMismatch.selector));
        _post(es, 2);

        assertEq(_root(), S1, "only entry 0 applied");
        assertEq(tokenA.balanceOf(alice), 7 ether, "entry 0 effects kept");
        assertEq(tokenA.balanceOf(address(vault)), vaultA - 7 ether, "entry 1 effects rolled back");
        assertEq(tokenA.balanceOf(_proxyOf(user)), 0, "no dangling tokens at user proxy");
    }

    /// @notice A call that reverts on L1 is not fatal by itself: CALL_END(false, revertData) is folded.
    ///         If the composer's simulation predicted the failure, the entry matches. eez-mini's STF
    ///         rejects such txs (SPEC §5 "every L1 call succeeded"), so this only documents EEZ behaviour.
    function test_FlowA_UnauthorizedPull_IsAFailedCallNotAFailedEntry() public {
        // user (not BRIDGE) calls vault.release: NotBridge revert, captured in the rolling hash.
        L2ToL1Call[] memory c = new L2ToL1Call[](1);
        c[0] = _l2Call(user, address(vault), abi.encodeCall(MiniVault.release, (address(tokenA), user, 1)));
        ExecutionEntry memory e = _l2TxEntry(S0, S1, c, new bytes[](1));
        // rebuild the rolling hash with CALL_END(false, NotBridge())
        bytes32 h = _seed(rid, S0, bytes32(0));
        h = _callBegin(h, _callHash(user, rid, address(vault), 0, c[0].data));
        h = _callEnd(h, false, abi.encodeWithSelector(MiniVault.NotBridge.selector));
        e.rollingHash = h;
        _post(_one(e), 1);
        assertEq(_root(), S1);
    }

    // ══════════════════════════════════════════════
    //  (B) L1 → L2: deferred entries consumed by L1Demo.roundTrip
    // ══════════════════════════════════════════════

    struct FlowB {
        uint256 balA;
        uint256 amountIn;
        uint256 amountOut;
        uint256 balBBefore;
        ExecutionEntry[] entries;
    }

    /// @dev Four deferred entries, one per top-level L1→L2 call of `roundTrip`, roots chained
    ///      r0 → r0 (read) → r1 (burn) → r2 (mint) → r2 (read).
    function _flowB(
        bytes32 r0,
        bytes32 r1,
        bytes32 r2,
        uint256 balA,
        uint256 amountIn,
        uint256 amountOut,
        uint256 balBBefore
    )
        internal
        view
        returns (FlowB memory f)
    {
        (f.balA, f.amountIn, f.amountOut, f.balBBefore) = (balA, amountIn, amountOut, balBBefore);
        address d = address(demo);
        f.entries = new ExecutionEntry[](4);
        f.entries[0] = _l1CallEntry(
            r0, r0, d, LEDGER, abi.encodeCall(IMiniLedger.balanceOf, (address(tokenA), d)), true, abi.encode(balA)
        );
        f.entries[1] = _l1CallEntry(
            r0,
            r1,
            address(vault),
            BRIDGE,
            abi.encodeCall(IMiniBridge.burn, (address(tokenA), d, amountIn)),
            true,
            abi.encode(true)
        );
        f.entries[2] = _l1CallEntry(
            r1,
            r2,
            address(vault),
            BRIDGE,
            abi.encodeCall(IMiniBridge.mint, (address(tokenB), d, amountOut)),
            true,
            abi.encode(true)
        );
        f.entries[3] = _l1CallEntry(
            r2,
            r2,
            d,
            LEDGER,
            abi.encodeCall(IMiniLedger.balanceOf, (address(tokenB), d)),
            true,
            abi.encode(balBBefore + amountOut)
        );
    }

    // Browser path. In each case EEZ authenticates the gateway and the wallet pays for one tx.
    function _gateway() internal returns (MiniGateway gateway) {
        gateway = new MiniGateway(vault, amm, tokenA, address(tokenB), address(proofSystem));
        poster = address(gateway);
    }

    function _depositBatch(
        address recipient,
        uint256 n
    )
        internal
        view
        returns (ProofSystemBatchPerVerificationEntries memory)
    {
        bytes memory data = abi.encodeCall(IMiniBridge.mint, (address(tokenA), recipient, n));
        ExecutionEntry memory e = _l1CallEntry(S0, S1, address(vault), BRIDGE, data, true, abi.encode(true));
        return _batch(_one(e), 0);
    }

    function test_BrowserDeposit() public {
        MiniGateway gateway = _gateway();
        ProofSystemBatchPerVerificationEntries memory b = _depositBatch(user, 100 ether);
        vm.recordLogs();
        vm.prank(alice);
        gateway.postAndDeposit(b, user, 100 ether);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        Vm.Log memory last = logs[logs.length - 1];
        assertEq(last.emitter, address(gateway));
        assertEq(last.topics[0], keccak256("BrowserBatch(address,bytes,bytes32)"));
        assertEq(last.topics[1], bytes32(uint256(uint160(alice))));
        (bytes memory data, bytes32 root) = abi.decode(last.data, (bytes, bytes32));
        assertEq(data, abi.encodeCall(EEZ.postAndVerifyBatch, (b)));
        assertEq(root, S1);
        assertEq(_root(), S1);
        assertEq(tokenA.balanceOf(address(vault)), 100 ether);
        assertEq(tokenA.balanceOf(address(gateway)), 0);
        assertEq(tokenA.allowance(address(gateway), address(vault)), 0);
    }

    function test_BrowserSwapL2() public {
        MiniGateway gateway = _gateway();
        tokenA.mint(address(vault), 500 ether);
        uint256 out = amm.getAmountOut(address(tokenA), 100 ether);
        FlowA memory f = _flowA(100 ether, out);
        ProofSystemBatchPerVerificationEntries memory b = _batch(_one(_l2TxEntry(S0, S1, f.calls, f.rets)), 1);
        vm.prank(alice);
        gateway.postSwap(b);
        assertEq(_root(), S1);
        assertEq(tokenA.balanceOf(address(vault)), 400 ether);
        assertEq(tokenB.balanceOf(address(vault)), out);
    }

    function test_BrowserSwapL1IsolatesWallets() public {
        MiniGateway gateway = _gateway();
        tokenA.mint(address(vault), 500 ether);
        demo = L1Demo(gateway.demoFor(alice));
        assertTrue(address(demo) != gateway.demoFor(frontRunner));
        uint256 out = amm.getAmountOut(address(tokenA), 100 ether);
        FlowB memory f = _flowB(S0, S1, S2, 500 ether, 100 ether, out, 0);
        ProofSystemBatchPerVerificationEntries memory b = _batch(f.entries, 0);
        vm.expectRevert();
        vm.prank(frontRunner);
        gateway.postAndSwap(b, 100 ether, out);
        assertEq(_root(), S0);
        assertEq(gateway.demoFor(frontRunner).code.length, 0);
        assertEq(address(demo).code.length, 0);
        vm.prank(alice);
        gateway.postAndSwap(b, 100 ether, out);
        assertEq(demo.owner(), address(gateway));
        assertEq(_root(), S2);
        assertEq(tokenA.balanceOf(address(vault)), 400 ether);
        assertEq(tokenB.balanceOf(address(vault)), out);
    }

    function test_BrowserRejectsUnboundAndMisrouted() public {
        MiniGateway gateway = _gateway();
        ProofSystemBatchPerVerificationEntries memory b = _depositBatch(user, 100 ether);
        vm.expectRevert();
        gateway.postAndDeposit(b, alice, 100 ether);
        vm.expectRevert();
        gateway.postAndDeposit(b, user, 1 ether);
        vm.expectRevert(MiniGateway.InvalidBatch.selector);
        gateway.postSwap(b);
        b.bindMsgSenderInPublicInput = false;
        vm.expectRevert(MiniGateway.InvalidBatch.selector);
        gateway.postAndDeposit(b, user, 100 ether);
        assertEq(_root(), S0);
        assertEq(tokenA.balanceOf(address(vault)), 0);
    }

    function test_BrowserRejectsStaleSwap() public {
        MiniGateway gateway = _gateway();
        tokenA.mint(address(vault), 500 ether);
        FlowA memory f = _flowA(100 ether, amm.getAmountOut(address(tokenA), 100 ether));
        ProofSystemBatchPerVerificationEntries memory b = _batch(_one(_l2TxEntry(S0, S1, f.calls, f.rets)), 1);
        _frontRun(2000 ether);
        vm.expectRevert();
        gateway.postSwap(b);
        assertEq(_root(), S0);
        assertEq(tokenA.balanceOf(address(vault)), 500 ether);
        assertEq(tokenB.balanceOf(address(vault)), 0);
    }

    function test_FlowB_L1DemoRoundTrip() public {
        // S0 already holds demo's L2 balance of 500 A, backed by the vault.
        tokenA.mint(address(vault), 500 ether);
        uint256 amountIn = 200 ether;
        uint256 out = amm.getAmountOut(address(tokenA), amountIn);
        FlowB memory f = _flowB(S0, S1, S2, 500 ether, amountIn, out, 0);

        uint256 gasPost = _post(f.entries, 0);
        assertEq(eez.queueLength(rid), 4, "4 deferred entries queued");

        uint256 vaultA = tokenA.balanceOf(address(vault));
        vm.recordLogs();
        vm.prank(demoOwner, demoOwner);
        uint256 g = gasleft();
        (uint256 balA, uint256 amountOut, uint256 balB) = demo.roundTrip(address(tokenA), address(tokenB), amountIn, 0);
        uint256 gasConsume = g - gasleft();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        console2.log("gas flowB postAndVerifyBatch (4 deferred entries):", gasPost);
        console2.log("gas flowB L1Demo.roundTrip (4 top-level L1->L2 calls):", gasConsume);

        assertEq(balA, 500 ether, "result of call 1 returned to L1");
        assertEq(amountOut, out, "swap output");
        assertEq(balB, out, "result of call 4 returned to L1");
        assertEq(_root(), S2, "root advanced S0->S2");
        assertEq(eez.entryQueueIndex(rid), 4, "all entries consumed");
        assertEq(tokenA.balanceOf(address(vault)), vaultA - amountIn, "vault A released");
        assertEq(tokenB.balanceOf(address(vault)), out, "vault B escrowed");
        assertEq(tokenA.balanceOf(address(demo)), 0);
        assertEq(tokenB.balanceOf(address(demo)), 0);
        assertTrue(_hasLog(logs, address(demo), L1Demo.RoundTrip.selector), "RoundTrip event");
        assertTrue(_hasLog(logs, address(vault), MiniVault.Withdrawn.selector), "Withdrawn");
        assertTrue(_hasLog(logs, address(vault), MiniVault.Deposited.selector), "Deposited");
    }

    function test_FlowB_NoBatch_Reverts() public {
        tokenA.mint(address(vault), 500 ether);
        vm.prank(demoOwner, demoOwner);
        vm.expectRevert(abi.encodeWithSelector(EEZ.ExecutionNotInCurrentBlock.selector, rid));
        demo.roundTrip(address(tokenA), address(tokenB), 1 ether, 0);
    }

    function test_FlowB_NextBlock_Reverts() public {
        tokenA.mint(address(vault), 500 ether);
        uint256 out = amm.getAmountOut(address(tokenA), 200 ether);
        _post(_flowB(S0, S1, S2, 500 ether, 200 ether, out, 0).entries, 0);
        vm.roll(block.number + 1);
        vm.prank(demoOwner, demoOwner);
        vm.expectRevert(abi.encodeWithSelector(EEZ.ExecutionNotInCurrentBlock.selector, rid));
        demo.roundTrip(address(tokenA), address(tokenB), 200 ether, 0);
        assertEq(_root(), S0);
    }

    /// @notice Price moved between post and consumption: the mint calldata (amountOut) no longer matches
    ///         entry 3's proxyEntryHash → `ExecutionNotFound` → the whole L1 tx reverts, incl. the read,
    ///         the burn and the swap. Root and balances unchanged; the entries stay unconsumed.
    function test_FlowB_PriceMoved_RevertsAtomically() public {
        tokenA.mint(address(vault), 500 ether);
        uint256 out = amm.getAmountOut(address(tokenA), 200 ether);
        _post(_flowB(S0, S1, S2, 500 ether, 200 ether, out, 0).entries, 0);
        _frontRun(5_000 ether);
        uint256 vaultA = tokenA.balanceOf(address(vault));
        vm.prank(demoOwner, demoOwner);
        vm.expectRevert(EEZBase.ExecutionNotFound.selector);
        demo.roundTrip(address(tokenA), address(tokenB), 200 ether, 0);
        assertEq(_root(), S0);
        assertEq(tokenA.balanceOf(address(vault)), vaultA);
        assertEq(eez.entryQueueIndex(rid), 0);
    }

    function test_FlowB_NotOwner_Reverts() public {
        vm.prank(alice);
        vm.expectRevert(L1Demo.NotOwner.selector);
        demo.roundTrip(address(tokenA), address(tokenB), 1 ether, 0);
    }

    /// @notice L2 says "no" (burn fails: insufficient L2 balance). The composer posts the L1Call entry
    ///         with success=false and returnData = Error(string); the vault call reverts with that data.
    function test_FlowB_L2CallFails_RevertsWithL2Error() public {
        bytes memory err = abi.encodeWithSignature("Error(string)", "insufficient balance");
        ExecutionEntry memory e = _l1CallEntry(
            S0,
            S0,
            address(vault),
            BRIDGE,
            abi.encodeCall(IMiniBridge.burn, (address(tokenA), alice, 1 ether)),
            false,
            err
        );
        _post(_one(e), 0);
        vm.prank(alice);
        vm.expectRevert(bytes("insufficient balance"));
        vault.withdraw(address(tokenA), 1 ether, alice);
    }

    /// @notice Plain deposit + withdraw from an EOA through the vault, each one deferred entry.
    function test_DepositThenWithdraw() public {
        tokenA.mint(alice, 10 ether);
        ExecutionEntry[] memory es = new ExecutionEntry[](2);
        es[0] = _l1CallEntry(
            S0,
            S1,
            address(vault),
            BRIDGE,
            abi.encodeCall(IMiniBridge.mint, (address(tokenA), alice, 10 ether)),
            true,
            abi.encode(true)
        );
        es[1] = _l1CallEntry(
            S1,
            S2,
            address(vault),
            BRIDGE,
            abi.encodeCall(IMiniBridge.burn, (address(tokenA), alice, 4 ether)),
            true,
            abi.encode(true)
        );
        _post(es, 0);
        vm.startPrank(alice, alice);
        tokenA.approve(address(vault), 10 ether);
        vault.deposit(address(tokenA), 10 ether, alice);
        vault.withdraw(address(tokenA), 4 ether, alice);
        vm.stopPrank();
        assertEq(_root(), S2);
        assertEq(tokenA.balanceOf(address(vault)), 6 ether);
        assertEq(tokenA.balanceOf(alice), 4 ether);
    }

    // ══════════════════════════════════════════════
    //  Combined batch: L2Tx (immediate) first, then L1Call entries (deferred) — SPEC §7 layout
    // ══════════════════════════════════════════════

    function test_Combined_L2TxThenL1Calls() public {
        tokenA.mint(address(vault), 1_000 ether); // backs user's and demo's L2 A balances
        // L2Tx: flow A, S0 → S1
        uint256 inA = 100 ether;
        (uint256 r0, uint256 r1) = _reservesAB();
        uint256 outA = _quote(inA, r0, r1);
        FlowA memory fa = _flowA(inA, outA);
        // L1Calls: flow B on top of S1 (AMM state after flow A's swap)
        uint256 inB = 200 ether;
        uint256 outB = _quote(inB, r0 + inA, r1 - outA);
        FlowB memory fb = _flowB(S1, S2, S3, 500 ether, inB, outB, 0);

        ExecutionEntry[] memory es = new ExecutionEntry[](5);
        es[0] = _l2TxEntry(S0, S1, fa.calls, fa.rets);
        for (uint256 i = 0; i < 4; i++) {
            es[i + 1] = fb.entries[i];
        }
        uint256 gasPost = _post(es, 1);
        console2.log("gas combined post (1 immediate L2Tx + 4 deferred):", gasPost);
        assertEq(_root(), S1);

        vm.prank(demoOwner, demoOwner);
        (uint256 balA, uint256 amountOut, uint256 balB) = demo.roundTrip(address(tokenA), address(tokenB), inB, 0);
        assertEq(balA, 500 ether);
        assertEq(amountOut, outB);
        assertEq(balB, outB);
        assertEq(_root(), S3);
        assertEq(tokenB.balanceOf(address(vault)), outA + outB, "vault B == L2 B supply");
    }

    function _reservesAB() internal view returns (uint256 rA, uint256 rB) {
        return amm.token0() == address(tokenA) ? (amm.reserve0(), amm.reserve1()) : (amm.reserve1(), amm.reserve0());
    }

    function _quote(uint256 amountIn, uint256 rIn, uint256 rOut) internal pure returns (uint256) {
        uint256 x = amountIn * 997;
        return x * rOut / (rIn * 1000 + x);
    }
}

contract FlowsLocalTest is FlowsBase {}
