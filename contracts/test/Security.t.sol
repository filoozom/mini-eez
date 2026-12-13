// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {Vm} from "forge-std/Test.sol";
import {console2} from "forge-std/console2.sol";
import {EEZ} from "eez/EEZ.sol";
import {EEZBase} from "eez/base/EEZBase.sol";
import {Rollup} from "eez/rollupContract/Rollup.sol";
import {ECDSAProofSystem} from "eez/proofSystems/ECDSAProofSystem.sol";
import {
    ExecutionEntry,
    RollupUpdate,
    L2ToL1Call,
    ExpectedL1ToL2Call,
    RollupIdWithProofSystems,
    ProofSystemBatchPerVerificationEntries
} from "eez/interfaces/IEEZ.sol";
import {ProxyAdmin} from "@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol";

import {MiniBase} from "./helpers/MiniBase.sol";
import {MiniVault} from "../src/MiniVault.sol";
import {IMiniBridge, IMiniLedger} from "../src/interfaces/IMiniModules.sol";
import {MiniDeployLib} from "../script/MiniDeployLib.sol";
import {LIVE_EEZ} from "./Fork.t.sol";

/// @notice A third-party poster contract: re-posts someone else's signed batch and, as the meta-hook
///         receiver, consumes nothing (so every entry it moved into the transient prefix is dropped).
contract MetaHookPoster {
    function post(EEZ eez, ProofSystemBatchPerVerificationEntries calldata b) external {
        eez.postAndVerifyBatch(b);
    }

    function executeMetaCrossChainTransactions() external {}
}

/// @notice Security review PoCs and checks of the EEZ semantics the Rust side (`mini_core::replay`, the
///         follower) relies on. Runs locally against the protocol checkout and, with MINI_FORK=1, against
///         the live Chiado registry (which runs the deployed revision bd8e195).
abstract contract SecurityBase is MiniBase {
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal attacker = makeAddr("attacker");

    bytes32 internal constant S1 = keccak256("eez-mini/test/S1");
    bytes32 internal constant S2 = keccak256("eez-mini/test/S2");

    // ── entry helpers ──

    function _mintE(address to, uint256 amt, bytes32 a, bytes32 b) internal view returns (ExecutionEntry memory) {
        return _l1CallEntry(
            a, b, address(vault), BRIDGE, abi.encodeCall(IMiniBridge.mint, (address(tokenA), to, amt)), true, abi.encode(true)
        );
    }

    function _burnE(address from, uint256 amt, bytes32 a, bytes32 b) internal view returns (ExecutionEntry memory) {
        return _l1CallEntry(
            a, b, address(vault), BRIDGE, abi.encodeCall(IMiniBridge.burn, (address(tokenA), from, amt)), true, abi.encode(true)
        );
    }

    function _readE(address who, bytes32 r) internal view returns (ExecutionEntry memory) {
        return _l1CallEntry(
            r, r, who, LEDGER, abi.encodeCall(IMiniLedger.balanceOf, (address(tokenA), who)), true, abi.encode(uint256(0))
        );
    }

    function _failingTransferE(address who, bytes32 r) internal view returns (ExecutionEntry memory) {
        return _l1CallEntry(
            r,
            r,
            who,
            LEDGER,
            abi.encodeCall(IMiniLedger.transfer, (address(tokenA), alice, 5)),
            false,
            abi.encodeWithSignature("Error(string)", "insufficient balance")
        );
    }

    function _two(ExecutionEntry memory a, ExecutionEntry memory b) internal pure returns (ExecutionEntry[] memory es) {
        es = new ExecutionEntry[](2);
        es[0] = a;
        es[1] = b;
    }

    function _postAs(address who, ProofSystemBatchPerVerificationEntries memory b) internal {
        vm.prank(who, who);
        eez.postAndVerifyBatch(b);
    }

    function _deposit(address who, uint256 amt, address l2Recipient) internal {
        tokenA.mint(who, amt);
        vm.prank(who, who);
        tokenA.approve(address(vault), amt);
        vm.prank(who, who);
        vault.deposit(address(tokenA), amt, l2Recipient);
    }

    function _ledger() internal returns (IMiniLedger) {
        return IMiniLedger(eez.getOrCreateCrossChainProxy(LEDGER, rid));
    }

    function _consumedIdx(Vm.Log[] memory logs) internal view returns (uint256[] memory out) {
        uint256 n;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(eez) && logs[i].topics[0] == EEZ.ExecutionConsumed.selector) n++;
        }
        out = new uint256[](n);
        n = 0;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(eez) && logs[i].topics[0] == EEZ.ExecutionConsumed.selector) {
                out[n++] = uint256(logs[i].topics[3]);
            }
        }
    }

    // ══════════════════════════════════════════════
    //  E. Proof / batch replay: fixed by binding the poster (`bindMsgSenderInPublicInput = true`)
    // ══════════════════════════════════════════════

    /// @notice REGRESSION (E1, was HIGH): a third party re-posting a historical batch of deferred entries
    ///         verbatim in a later block used to be accepted (BatchPosted for our rollup → follower halts on
    ///         "posted entries do not match"). The proof now commits to the poster, so the re-post fails
    ///         verification and nothing reaches the follower.
    function test_E1_ReplayOldDeferredBatch_LaterBlock_FailsVerification() public {
        ProofSystemBatchPerVerificationEntries memory b1 = _batch(_one(_mintE(alice, 10 ether, S0, S1)), 0);
        _postAs(poster, b1);
        _deposit(alice, 10 ether, alice);
        assertEq(_root(), S1);

        vm.roll(block.number + 5);
        vm.prank(attacker, attacker);
        vm.expectRevert(EEZ.InvalidProof.selector);
        eez.postAndVerifyBatch(b1); // verbatim replay by a third party
        assertEq(_root(), S1);
    }

    /// @notice REGRESSION (E1, cont.): after a root cycle (mint then burn → S0) the stale entry could be
    ///         consumed again through a replayed post. The replay no longer verifies; a deposit then has no entry.
    function test_E1_ReplayedStaleEntry_AfterRootCycle_FailsVerification() public {
        ProofSystemBatchPerVerificationEntries memory b1 = _batch(_one(_mintE(alice, 10 ether, S0, S1)), 0);
        _postAs(poster, b1);
        _deposit(alice, 10 ether, alice);
        vm.roll(block.number + 1);
        _postAs(poster, _batch(_one(_burnE(alice, 10 ether, S1, S0)), 0));
        vm.prank(alice, alice);
        vault.withdraw(address(tokenA), 10 ether, alice);
        assertEq(_root(), S0);

        vm.roll(block.number + 1);
        vm.prank(attacker, attacker);
        vm.expectRevert(EEZ.InvalidProof.selector);
        eez.postAndVerifyBatch(b1);
        tokenA.mint(bob, 10 ether);
        vm.prank(bob, bob);
        tokenA.approve(address(vault), 10 ether);
        vm.prank(bob, bob);
        vm.expectRevert();
        vault.deposit(address(tokenA), 10 ether, alice);
        assertEq(_root(), S0, "root unchanged");
    }

    /// @notice REGRESSION (E2): a second post in the same block that would supersede the sequencer's queue
    ///         must come from the bound poster; any other sender (EOA, or unbinding the flag) fails.
    function test_E2_SameBlockRepost_FromOtherSender_Fails() public {
        ProofSystemBatchPerVerificationEntries memory old = _batch(_one(_readE(carol, S2)), 0); // any old batch
        _postAs(poster, _batch(_one(_mintE(alice, 10 ether, S0, S1)), 0));
        vm.prank(attacker, attacker);
        vm.expectRevert(EEZ.InvalidProof.selector);
        eez.postAndVerifyBatch(old);
        old.bindMsgSenderInPublicInput = false; // unbinding changes the public input too
        vm.prank(attacker, attacker);
        vm.expectRevert(EEZ.InvalidProof.selector);
        eez.postAndVerifyBatch(old);
        _deposit(alice, 10 ether, alice); // the sequencer's queue is intact
        assertEq(_root(), S1);
    }

    /// @notice REGRESSION (E3): re-posting a seen batch from a contract with a larger `immediateEntryCount`
    ///         (meta-hook prefix that drops the deferred entries) fails: msg.sender is the contract. The
    ///         sequencer's own post then goes through.
    function test_E3_RepostViaContract_WithLargerImmediateCount_Fails() public {
        ExecutionEntry[] memory es =
            _two(_l2TxEntry(S0, S1, new L2ToL1Call[](0), new bytes[](0)), _mintE(alice, 10 ether, S1, S2));
        ProofSystemBatchPerVerificationEntries memory b = _batch(es, 1);

        b.immediateEntryCount = 2;
        MetaHookPoster mp = new MetaHookPoster();
        vm.prank(attacker, attacker);
        vm.expectRevert(EEZ.InvalidProof.selector);
        mp.post(eez, b);
        assertEq(_root(), S0);

        b.immediateEntryCount = 1;
        _postAs(poster, b);
        assertEq(_root(), S1);
        _deposit(alice, 10 ether, alice);
        assertEq(_root(), S2);
    }

    /// @notice Any sender other than the bound poster fails verification (fixed senders: the fork suite
    ///         runs this too, so no fuzzing over random accounts).
    function test_E_OnlyBoundPosterCanPost() public {
        ProofSystemBatchPerVerificationEntries memory b = _batch(_one(_readE(carol, S0)), 0);
        address[4] memory others = [attacker, operator, signer, address(0xdead)];
        for (uint256 i = 0; i < others.length; i++) {
            vm.prank(others[i], others[i]);
            vm.expectRevert(EEZ.InvalidProof.selector);
            eez.postAndVerifyBatch(b);
        }
        _postAs(poster, b);
    }

    // ══════════════════════════════════════════════
    //  B. Nobody else can obtain the BRIDGE proxy's authority over the vault
    // ══════════════════════════════════════════════

    function _attackerRollup() internal returns (uint64 rid2, ECDSAProofSystem ps2, uint256 key2) {
        address s2;
        (s2, key2) = makeAddrAndKey("attackerSigner");
        vm.startPrank(attacker, attacker);
        Rollup m2;
        (m2, ps2) = MiniDeployLib.deployRollupStack(address(eez), attacker, attacker, s2, VKEY);
        rid2 = eez.registerRollup(address(m2), S0);
        vm.stopPrank();
    }

    function _releaseCall(uint64 sourceRid) internal view returns (L2ToL1Call memory c) {
        c = L2ToL1Call({
            revertNextNCalls: 0,
            isStatic: false,
            gas: 0,
            sourceAddress: BRIDGE,
            sourceRollupId: sourceRid,
            targetAddress: address(vault),
            value: 0,
            data: abi.encodeCall(MiniVault.release, (address(tokenA), attacker, 1_000 ether))
        });
    }

    function _batchWith(
        uint64 r,
        ECDSAProofSystem ps,
        uint256 key,
        ExecutionEntry[] memory entries
    )
        internal
        view
        returns (ProofSystemBatchPerVerificationEntries memory b)
    {
        b = _batch(entries, entries.length); // shape only; fix rollup / PS / proof below
        b.proofSystems[0] = address(ps);
        b.rollupIdsWithProofSystems[0].rollupId = r;
        bytes32[] memory eh = new bytes32[](entries.length);
        for (uint256 i = 0; i < entries.length; i++) {
            eh[i] = keccak256(abi.encode(entries[i]));
        }
        bytes32[] memory cdh = new bytes32[](1);
        cdh[0] = keccak256(abi.encode(r, bytes("")));
        bytes32 shared = keccak256(
            abi.encodePacked(
                abi.encode(eh),
                abi.encode(new bytes32[](0)),
                abi.encode(new bytes32[](0)),
                keccak256(b.callData),
                abi.encode(cdh),
                attacker // bound sender: posted by the attacker
            )
        );
        bytes32 pih = keccak256(abi.encodePacked(shared, keccak256(abi.encode(bytes32(0), r, VKEY))));
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(key, pih);
        b.proofs[0] = abi.encodePacked(rr, s, v);
    }

    /// @notice Another rollup on the same registry makes "BRIDGE" (its own) call `vault.release`: EEZ
    ///         executes it from proxy(BRIDGE, rid2), which is NOT `vault.bridgeProxy` → `NotBridge`. Even
    ///         with a rolling hash that expects the failure, nothing leaves the vault.
    function test_B_OtherRollupBridge_IsADifferentProxy() public {
        tokenA.mint(address(vault), 1_000 ether);
        (uint64 rid2, ECDSAProofSystem ps2, uint256 key2) = _attackerRollup();
        assertTrue(eez.computeCrossChainProxyAddress(BRIDGE, rid2) != vault.bridgeProxy());

        L2ToL1Call[] memory calls = new L2ToL1Call[](1);
        calls[0] = _releaseCall(rid2);
        ExecutionEntry memory e;
        e.rollupUpdates = new RollupUpdate[](1);
        e.rollupUpdates[0] = RollupUpdate({rollupId: rid2, etherDelta: 0, currentRoot: S0, newRoot: S1});
        e.l2ToL1Calls = calls;
        e.expectedL1ToL2Calls = new ExpectedL1ToL2Call[](0);
        e.destinationRollupId = rid2;
        e.success = true;
        bytes32 h = _seed(rid2, S0, bytes32(0));
        h = _callBegin(h, _callHash(BRIDGE, rid2, address(vault), 0, calls[0].data));
        e.rollingHash = _callEnd(h, false, abi.encodeWithSelector(MiniVault.NotBridge.selector));

        _postAs(attacker, _batchWith(rid2, ps2, key2, _one(e)));
        (, bytes32 r2,) = eez.rollups(rid2);
        assertEq(r2, S1, "attacker entry executed");
        assertEq(tokenA.balanceOf(address(vault)), 1_000 ether, "vault untouched");
        assertEq(tokenA.balanceOf(attacker), 0);
    }

    /// @notice ... and claiming OUR rollup id as the call source is rejected at validation, and adding our
    ///         rollup to the batch requires a proof system OUR manager accepts.
    function test_B_OtherRollup_CannotClaimOurRollupAsSource() public {
        (uint64 rid2, ECDSAProofSystem ps2, uint256 key2) = _attackerRollup();
        L2ToL1Call[] memory calls = new L2ToL1Call[](1);
        calls[0] = _releaseCall(rid);
        ExecutionEntry memory e;
        e.rollupUpdates = new RollupUpdate[](1);
        e.rollupUpdates[0] = RollupUpdate({rollupId: rid2, etherDelta: 0, currentRoot: S0, newRoot: S1});
        e.l2ToL1Calls = calls;
        e.expectedL1ToL2Calls = new ExpectedL1ToL2Call[](0);
        e.destinationRollupId = rid2;
        e.success = true;
        ProofSystemBatchPerVerificationEntries memory b = _batchWith(rid2, ps2, key2, _one(e));
        vm.prank(attacker, attacker);
        vm.expectRevert(abi.encodeWithSelector(EEZ.CallSourceNotVerified.selector, rid));
        eez.postAndVerifyBatch(b);

        // put our rollup into the batch too (attacker's proof system for both)
        e.rollupUpdates = new RollupUpdate[](2);
        e.rollupUpdates[0] = RollupUpdate({rollupId: rid, etherDelta: 0, currentRoot: S0, newRoot: S1});
        e.rollupUpdates[1] = RollupUpdate({rollupId: rid2, etherDelta: 0, currentRoot: S0, newRoot: S1});
        b = _batchWith(rid2, ps2, key2, _one(e));
        b.rollupIdsWithProofSystems = new RollupIdWithProofSystems[](2);
        b.rollupIdsWithProofSystems[0] = RollupIdWithProofSystems({rollupId: rid, proofSystemIndexes: new uint64[](1)});
        b.rollupIdsWithProofSystems[1] = RollupIdWithProofSystems({rollupId: rid2, proofSystemIndexes: new uint64[](1)});
        vm.prank(attacker, attacker);
        vm.expectRevert(abi.encodeWithSelector(Rollup.ProofSystemNotAllowed.selector, address(ps2)));
        eez.postAndVerifyBatch(b);
    }

    /// @notice Phase-2 front-running: only the manager's owner can register it (the registry forwards the
    ///         registrant), and only the deployer can initialise the vault.
    function test_B_RegistrationAndInit_CannotBeFrontRun() public {
        vm.startPrank(operator, operator);
        (Rollup m,) = MiniDeployLib.deployRollupStack(address(eez), operator, operator, signer, VKEY);
        MiniVault v = new MiniVault(operator);
        vm.stopPrank();
        vm.prank(attacker, attacker);
        vm.expectRevert(abi.encodeWithSelector(Rollup.UnauthorizedRegistrantAccount.selector, attacker));
        eez.registerRollup(address(m), keccak256("evil root"));
        vm.prank(attacker, attacker);
        vm.expectRevert(MiniVault.NotInitializer.selector);
        v.initialize(address(eez), rid);
    }

    /// @notice Trust model (info): the Rollup owner can rewrite the root at will (`setRoot` escape hatch) —
    ///         i.e. mint any L2 balance and drain the vault — and the ProxyAdmin owner can upgrade the manager.
    ///         With the deploy script defaults both are the deployer EOA.
    function test_E_OwnerPowers() public {
        vm.roll(block.number + 1);
        vm.prank(attacker, attacker);
        vm.expectRevert();
        manager.setRoot(keccak256("x"));
        vm.prank(operator, operator);
        manager.setRoot(keccak256("x"));
        assertEq(_root(), keccak256("x"));
        address admin = address(uint160(uint256(vm.load(address(manager), bytes32(uint256(keccak256("eip1967.proxy.admin")) - 1)))));
        assertEq(ProxyAdmin(admin).owner(), operator, "manager upgradeable by the deployer");
        assertEq(proofSystem.owner(), operator, "proof-system signer rotatable by the deployer");
    }

    // ══════════════════════════════════════════════
    //  C. EEZ consumption semantics assumed by mini_core::replay (+ the Rust EEZ model in
    //     crates/core/tests/adversarial.rs)
    // ══════════════════════════════════════════════

    /// @notice The queue cursor only moves forward: consuming entry 1 first makes entry 0 unconsumable
    ///         although its root still matches. `ExecutionConsumed.entryQueueIndex` is the queue position.
    function test_C_CursorSkipsEarlierEntries() public {
        _postAs(poster, _batch(_two(_readE(bob, S0), _readE(carol, S0)), 0));
        IMiniLedger l = _ledger();
        vm.recordLogs();
        vm.prank(carol, carol);
        l.balanceOf(address(tokenA), carol);
        uint256[] memory idx = _consumedIdx(vm.getRecordedLogs());
        assertEq(idx.length, 1);
        assertEq(idx[0], 1, "queue index of the consumed entry");
        vm.prank(bob, bob);
        vm.expectRevert(EEZBase.ExecutionNotFound.selector);
        l.balanceOf(address(tokenA), bob);
    }

    /// @notice A failing entry reverts the caller with its returnData, leaves the cursor where it was and stays
    ///         consumable; it never emits a surviving ExecutionConsumed; later entries remain reachable.
    function test_C_FailingEntry_DoesNotAdvanceCursor() public {
        _postAs(poster, _batch(_two(_failingTransferE(bob, S0), _readE(bob, S0)), 0));
        IMiniLedger l = _ledger();
        bytes memory err = abi.encodeWithSignature("Error(string)", "insufficient balance");
        for (uint256 i = 0; i < 2; i++) {
            vm.prank(bob, bob);
            vm.expectRevert(err);
            l.transfer(address(tokenA), alice, 5);
        }
        assertEq(eez.entryQueueIndex(rid), 0);
        vm.recordLogs();
        vm.prank(bob, bob);
        l.balanceOf(address(tokenA), bob);
        assertEq(_consumedIdx(vm.getRecordedLogs())[0], 1);
        vm.prank(bob, bob);
        vm.expectRevert(EEZBase.ExecutionNotFound.selector);
        l.transfer(address(tokenA), alice, 5);
    }

    /// @notice The same call hash twice in one batch with a root cycle in between: each call consumes the next
    ///         entry whose root is live; a read pinned to S0 sitting after the cycle can be taken out of order.
    function test_C_DuplicateHashes_AndRootCycle() public {
        ExecutionEntry[] memory es = new ExecutionEntry[](4);
        es[0] = _mintE(alice, 1 ether, S0, S1);
        es[1] = _burnE(alice, 1 ether, S1, S0);
        es[2] = _readE(bob, S0);
        es[3] = _mintE(alice, 1 ether, S0, S1);
        _postAs(poster, _batch(es, 0));
        // bob's read first: skips entries 0 and 1 (root S0 matches entry 2), cursor → 3
        IMiniLedger l = _ledger();
        vm.recordLogs();
        vm.prank(bob, bob);
        l.balanceOf(address(tokenA), bob);
        assertEq(_consumedIdx(vm.getRecordedLogs())[0], 2);
        // the deposit now matches entry 3 (same hash as entry 0)
        vm.recordLogs();
        _deposit(alice, 1 ether, alice);
        assertEq(_consumedIdx(vm.getRecordedLogs())[0], 3);
        assertEq(_root(), S1);
        // nothing left: a withdraw (entry 1) is behind the cursor
        vm.prank(alice, alice);
        vm.expectRevert(EEZBase.ExecutionNotFound.selector);
        vault.withdraw(address(tokenA), 1 ether, alice);
    }

    /// @notice Front-running a shared-source entry: the deposit entry's hash binds (token, recipient, amount)
    ///         but not the depositor, so anyone making the identical deposit consumes it (paying for it; the
    ///         intended depositor's tx then reverts — griefing only). A withdraw entry binds the L2 account
    ///         (`from = msg.sender` of the vault call) so it cannot be taken by someone else.
    function test_C_FrontRunSharedSourceEntries() public {
        _postAs(poster, _batch(_two(_mintE(alice, 3 ether, S0, S1), _burnE(alice, 1 ether, S1, S2)), 0));
        _deposit(bob, 3 ether, alice); // bob takes alice's deposit entry; alice is credited, bob paid
        assertEq(_root(), S1);
        vm.prank(bob, bob);
        vm.expectRevert(EEZBase.ExecutionNotFound.selector);
        vault.withdraw(address(tokenA), 1 ether, bob); // burn(token, bob, 1) ≠ burn(token, alice, 1)
        vm.prank(alice, alice);
        vault.withdraw(address(tokenA), 1 ether, alice);
        assertEq(_root(), S2);
        assertEq(tokenA.balanceOf(address(vault)), 2 ether, "vault == L2 supply");
    }
}

contract SecurityLocalTest is SecurityBase {}

/// @dev `MINI_FORK=1 forge test --match-contract SecurityForkTest` — same suite against the live registry.
contract SecurityForkTest is SecurityBase {
    function _setUpEEZ() internal override {
        if (!vm.envOr("MINI_FORK", false)) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(vm.envOr("CHIADO_RPC", string("https://rpc.chiadochain.net")));
        eez = EEZ(LIVE_EEZ);
    }

    function setUp() public override {
        if (!vm.envOr("MINI_FORK", false)) {
            vm.skip(true);
            return;
        }
        super.setUp();
        console2.log("fork block", block.number, "fresh rollup id", rid);
    }
}
