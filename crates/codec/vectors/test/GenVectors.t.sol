// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {Test, Vm} from "forge-std/Test.sol";
import {EEZ, ProofSystemBatchPerVerificationEntries, RollupIdWithProofSystems} from "eez/EEZ.sol";
import {
    ExecutionEntry,
    RollupUpdate,
    L2ToL1Call,
    ExpectedL1ToL2Call,
    StaticExecutionEntry,
    ExpectedRootPerRollup
} from "eez/interfaces/IEEZ.sol";
import {ECDSAProofSystem} from "eez/proofSystems/ECDSAProofSystem.sol";
import {Rollup} from "eez/rollupContract/Rollup.sol";
import {deployRollup} from "eez-deployment/RollupDeployment.sol";
import {TestHashes} from "eez-test/TestHashes.sol";
import {Echo, RecordingProofSystem} from "../src/Helpers.sol";

/// @notice Golden-vector generator for `mini-codec`. Every test deploys the REAL EEZ + Rollup
///         manager + ECDSAProofSystem, posts real batches, asserts EEZ accepted them, and dumps
///         inputs + contract-produced outputs (call hashes, abi encodings, emitted logs, the
///         publicInputsHash EEZ fed the verifier, calldata, proxy addresses) to ../tests/vectors.
contract GenVectors is Test, TestHashes {
    // ── fixed actors / constants ──
    address constant BRIDGE = address(0xE0001);
    address constant LEDGER = address(0xE0002);
    address constant L2_USER = 0x1111111111111111111111111111111111111111;
    address constant TOKEN = 0x2222222222222222222222222222222222222222;
    bytes32 constant VK = keccak256("eez-mini/test-vkey");
    uint256 constant SIGNER_PK = 0xA11CE;

    EEZ eez;
    ECDSAProofSystem ecdsa;
    RecordingProofSystem recorder;
    Rollup manager;
    Echo echo;
    uint64 rid;
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");
    Vm.Log[] registerLogs;

    function setUp() public {
        eez = new EEZ(makeAddr("recovery"));
        ecdsa = new ECDSAProofSystem(owner, vm.addr(SIGNER_PK));
        recorder = new RecordingProofSystem();
        echo = new Echo();
        address[] memory psList = new address[](2);
        psList[0] = address(ecdsa);
        psList[1] = address(recorder);
        bytes32[] memory vks = new bytes32[](2);
        vks[0] = VK;
        vks[1] = VK;
        manager = deployRollup(address(eez), owner, 1, psList, vks);
        vm.recordLogs();
        vm.prank(owner);
        rid = eez.registerRollup(address(manager), _root(0));
        Vm.Log[] memory l = vm.getRecordedLogs();
        for (uint256 i = 0; i < l.length; i++) {
            registerLogs.push(l[i]);
        }
    }

    // ══════════════════════════════════════════════════════════════════════
    //  1. Pure helpers of the real contract: call hashes + proxy addresses
    // ══════════════════════════════════════════════════════════════════════

    function test_static_vectors() public {
        string memory ch = "[";
        ch = string.concat(ch, _callHashJson(false, L2_USER, rid, address(echo), 0, 0, 0, ""), ",");
        ch = string.concat(ch, _callHashJson(true, BRIDGE, 7, TOKEN, 0, 0, 0, hex"70a08231"), ",");
        ch = string.concat(
            ch,
            _callHashJson(false, alice, 0, LEDGER, rid, 1 ether, 0, abi.encodeWithSignature("x(uint256)", 42)),
            ","
        );
        ch = string.concat(ch, _callHashJson(false, alice, 3, BRIDGE, 9, 0, 250_000, new bytes(100)), ",");
        ch = string.concat(
            ch,
            _callHashJson(
                true, address(type(uint160).max), type(uint64).max, address(0), type(uint64).max, type(uint256).max,
                type(uint64).max, hex"ff"
            )
        );
        ch = string.concat(ch, "]");

        address[4] memory origs = [L2_USER, BRIDGE, LEDGER, alice];
        uint64[4] memory rids = [rid, rid, rid, uint64(42)];
        string memory px = "[";
        for (uint256 i = 0; i < 4; i++) {
            address p = eez.computeCrossChainProxyAddress(origs[i], rids[i]);
            px = string.concat(
                px,
                i == 0 ? "" : ",",
                '{"original":"',
                vm.toString(origs[i]),
                '","rollup_id":',
                vm.toString(rids[i]),
                ',"proxy":"',
                vm.toString(p),
                '"}'
            );
        }
        // One proxy actually deployed through EEZ, to show computed == deployed.
        address deployed = eez.getOrCreateCrossChainProxy(LEDGER, rid);
        assertEq(deployed, eez.computeCrossChainProxyAddress(LEDGER, rid));
        px = string.concat(px, "]");

        string memory json = string.concat(
            '{"eez":"',
            vm.toString(address(eez)),
            '","proxy_init_code_hash":"',
            vm.toString(eez.PROXY_INIT_CODE_HASH()),
            '","deployed_ledger_proxy":"',
            vm.toString(deployed),
            '","call_hashes":',
            ch,
            ',"proxies":',
            px,
            ',"register_logs":',
            _logsJson(registerLogs),
            ',"rollup_id":',
            vm.toString(rid),
            ',"rollup_manager":"',
            vm.toString(address(manager)),
            '","initial_root":"',
            vm.toString(_root(0)),
            '"}'
        );
        vm.writeFile("../tests/vectors/static.json", json);
    }

    // ══════════════════════════════════════════════════════════════════════
    //  2. Main batch: 3 immediate L2Tx entries (3, 1, 0 calls) + 2 deferred L1→L2 entries
    //     (one success, one failing with newRoot == currentRoot), consumed via the proxy.
    // ══════════════════════════════════════════════════════════════════════

    function test_main_batch() public {
        // ── entry 0: L2Tx, 3 calls (non-empty / empty / word return) ──
        L2ToL1Call[] memory c0 = new L2ToL1Call[](3);
        bytes[] memory r0 = new bytes[](3);
        c0[0] = _call(L2_USER, address(echo), abi.encodeCall(Echo.echo, (bytes("hello eez-mini"))));
        r0[0] = abi.encode(bytes("hello eez-mini"));
        c0[1] = _call(BRIDGE, address(echo), abi.encodeCall(Echo.ping, ()));
        r0[1] = "";
        c0[2] = _call(L2_USER, address(echo), abi.encodeCall(Echo.add, (2, 3)));
        r0[2] = abi.encode(uint256(5));
        // ── entry 1: L2Tx, 1 call with long return data ──
        L2ToL1Call[] memory c1 = new L2ToL1Call[](1);
        bytes[] memory r1 = new bytes[](1);
        bytes memory long = new bytes(70);
        for (uint256 i = 0; i < 70; i++) {
            long[i] = bytes1(uint8(i + 1));
        }
        c1[0] = _call(BRIDGE, address(echo), abi.encodeCall(Echo.echo, (long)));
        r1[0] = abi.encode(long);
        // ── entry 2: L2Tx, 0 calls ──
        L2ToL1Call[] memory c2 = new L2ToL1Call[](0);
        bytes[] memory r2 = new bytes[](0);

        bytes memory okData = abi.encodeWithSignature("transfer(address,address,uint256)", TOKEN, L2_USER, 7);
        bytes memory okRet = abi.encode(true);
        bytes memory failData = abi.encodeWithSignature("transfer(address,address,uint256)", TOKEN, L2_USER, 1e30);
        bytes memory failRet = abi.encodeWithSignature("Error(string)", "insufficient balance");

        ExecutionEntry[] memory entries = new ExecutionEntry[](5);
        entries[0] = _l2txEntry(_root(0), _root(1), c0, r0);
        entries[1] = _l2txEntry(_root(1), _root(2), c1, r1);
        entries[2] = _l2txEntry(_root(2), _root(3), c2, r2);
        entries[3] = _l1CallEntry(_root(3), _root(4), alice, LEDGER, okData, true, okRet);
        entries[4] = _l1CallEntry(_root(4), _root(4), alice, LEDGER, failData, false, failRet);

        bytes memory batchCallData = hex"01c0ffee00112233445566778899aabbccddeeff";
        ProofSystemBatchPerVerificationEntries memory b = _batch(entries, 3, batchCallData, 0, true); // sender-bound, as eez-mini posts

        // Dry run with the recording PS → publicInputsHash; sign it; post for real with ECDSA.
        bytes32 pih = _recordPublicInputsHash(b);
        bytes memory proof = _sign(pih);
        b.proofSystems[0] = address(ecdsa);
        b.proofs[0] = proof;
        b.rollupIdsWithProofSystems[0].proofSystemIndexes[0] = 0;

        bytes memory cd = abi.encodeCall(EEZ.postAndVerifyBatch, (b));
        vm.recordLogs();
        uint256 g = gasleft();
        (bool ok, bytes memory err) = address(eez).call(cd);
        g = g - gasleft();
        require(ok, string(err));
        Vm.Log[] memory postLogs = vm.getRecordedLogs();
        assertEq(_liveRoot(), _root(3), "3 immediate L2Txs applied");
        assertEq(echo.count(), 4, "4 real L1 calls ran");
        assertEq(_count(postLogs, keccak256("L2TxSkipped(uint256,bytes)")), 0);
        assertEq(_count(postLogs, keccak256("L2TxExecuted(uint64)")), 0, "immediate L2Tx does not emit L2TxExecuted");

        // Deferred entry 3, consumed by alice through the LEDGER proxy in the same block.
        address proxy = eez.getOrCreateCrossChainProxy(LEDGER, rid);
        vm.recordLogs();
        vm.prank(alice);
        (bool ok3, bytes memory ret3) = proxy.call(okData);
        Vm.Log[] memory consumeLogs = vm.getRecordedLogs();
        assertTrue(ok3);
        assertEq(ret3, okRet);
        assertEq(_liveRoot(), _root(4));

        // Deferred entry 4 (success=false, newRoot == currentRoot): matched, run, verified, reverted.
        vm.recordLogs();
        vm.prank(alice);
        (bool ok4, bytes memory ret4) = proxy.call(failData);
        Vm.Log[] memory failLogs = vm.getRecordedLogs();
        assertFalse(ok4);
        assertEq(ret4, failRet);
        assertEq(_liveRoot(), _root(4));
        assertEq(failLogs.length, 0, "a success=false entry leaves no logs");
        // ...and since its cursor advance rolled back too, it can be consumed (and revert) again.
        vm.prank(alice);
        (bool ok4b, bytes memory ret4b) = proxy.call(failData);
        assertFalse(ok4b);
        assertEq(ret4b, failRet);

        string memory ej = "[";
        ej = string.concat(ej, _l2txEntryJson(entries[0], c0, r0), ",");
        ej = string.concat(ej, _l2txEntryJson(entries[1], c1, r1), ",");
        ej = string.concat(ej, _l2txEntryJson(entries[2], c2, r2), ",");
        ej = string.concat(ej, _l1CallEntryJson(entries[3], alice, LEDGER, okData), ",");
        ej = string.concat(ej, _l1CallEntryJson(entries[4], alice, LEDGER, failData), "]");

        string memory json = string.concat(
            '{"eez":"',
            vm.toString(address(eez)),
            '","rollup_id":',
            vm.toString(rid),
            ',"vkey":"',
            vm.toString(VK),
            '","ecdsa_proof_system":"',
            vm.toString(address(ecdsa)),
            '","signer":"',
            vm.toString(vm.addr(SIGNER_PK)),
            '","poster":"',
            vm.toString(address(this)),
            '","entries":',
            ej
        );
        json = string.concat(
            json,
            ',"immediate_entry_count":3,"batch_call_data":"',
            vm.toString(batchCallData),
            '","proof":"',
            vm.toString(proof),
            '","public_inputs_hash":"',
            vm.toString(pih),
            '","calldata":"',
            vm.toString(cd),
            '","post_gas_used_excl_intrinsic":',
            vm.toString(g),
            ',"ledger_proxy":"',
            vm.toString(proxy),
            '","post_logs":',
            _logsJson(postLogs),
            ',"consume_ok_logs":',
            _logsJson(consumeLogs),
            ',"consume_ok_return":"',
            vm.toString(ret3),
            '","consume_fail_revert":"',
            vm.toString(ret4),
            '"}'
        );
        vm.writeFile("../tests/vectors/main.json", json);
    }

    // ══════════════════════════════════════════════════════════════════════
    //  3. Skips, executeL2Txs, block binding + sender binding, setRoot.
    // ══════════════════════════════════════════════════════════════════════

    function test_skip_and_misc() public {
        vm.roll(100);
        bytes32 bh = keccak256("block 90 hash");
        vm.setBlockhash(90, bh);

        L2ToL1Call[] memory c0 = new L2ToL1Call[](1);
        bytes[] memory r0 = new bytes[](1);
        c0[0] = _call(L2_USER, address(echo), abi.encodeCall(Echo.add, (40, 2)));
        r0[0] = abi.encode(uint256(42));
        L2ToL1Call[] memory none = new L2ToL1Call[](0);
        bytes[] memory noneR = new bytes[](0);

        ExecutionEntry[] memory entries = new ExecutionEntry[](4);
        entries[0] = _l2txEntry(_root(0), _root(1), c0, r0);
        // entry 1: L2Tx with a wrong rolling hash → skipped (L2TxSkipped(1, RollingHashMismatch()))
        entries[1] = _l2txEntry(_root(1), _root(2), none, noneR);
        entries[1].rollingHash = keccak256("wrong");
        // entry 2: deferred L1→L2 entry (never consumed here)
        entries[2] = _l1CallEntry(
            _root(1), _root(7), alice, LEDGER, abi.encodeWithSignature("balanceOf(address,address)", TOKEN, alice), true,
            abi.encode(uint256(0))
        );
        // entry 3: deferred L2Tx (after a non-L2Tx entry) → only runs via executeL2Txs
        entries[3] = _l2txEntry(_root(1), _root(5), none, noneR);

        bytes memory batchCallData = hex"02";
        ProofSystemBatchPerVerificationEntries memory b = _batch(entries, 2, batchCallData, 90, true);
        bytes32 pih = _recordPublicInputsHash(b);
        b.proofSystems[0] = address(ecdsa);
        b.proofs[0] = _sign(pih);

        bytes memory cd = abi.encodeCall(EEZ.postAndVerifyBatch, (b));
        vm.recordLogs();
        (bool ok, bytes memory err) = address(eez).call(cd);
        require(ok, string(err));
        Vm.Log[] memory postLogs = vm.getRecordedLogs();
        assertEq(_liveRoot(), _root(1));
        assertEq(_count(postLogs, keccak256("L2TxSkipped(uint256,bytes)")), 1);

        vm.recordLogs();
        eez.executeL2Txs(rid);
        Vm.Log[] memory execLogs = vm.getRecordedLogs();
        assertEq(_liveRoot(), _root(5));

        // A leading L2Tx run where every entry fails aborts the whole post.
        vm.roll(101);
        ExecutionEntry[] memory bad = new ExecutionEntry[](1);
        bad[0] = _l2txEntry(_root(5), _root(6), none, noneR);
        bad[0].rollingHash = keccak256("wrong");
        ProofSystemBatchPerVerificationEntries memory b2 = _batch(bad, 1, "", 0, false);
        b2.proofSystems[0] = address(ecdsa);
        b2.proofs[0] = _sign(_recordPublicInputsHash(b2));
        vm.expectRevert(EEZ.AllImmediateL2TxsFailed.selector);
        eez.postAndVerifyBatch(b2);

        // An immediate L2Tx whose currentRoot is stale is skipped (RootMismatch), not fatal,
        // as long as another leading L2Tx succeeds.
        ExecutionEntry[] memory mixed = new ExecutionEntry[](2);
        mixed[0] = _l2txEntry(_root(5), _root(6), none, noneR);
        mixed[1] = _l2txEntry(_root(5), _root(7), none, noneR); // stale pre-state after entry 0
        ProofSystemBatchPerVerificationEntries memory b3 = _batch(mixed, 2, "", 0, false);
        b3.proofSystems[0] = address(ecdsa);
        b3.proofs[0] = _sign(_recordPublicInputsHash(b3));
        vm.recordLogs();
        eez.postAndVerifyBatch(b3);
        Vm.Log[] memory mixedLogs = vm.getRecordedLogs();
        assertEq(_liveRoot(), _root(6));

        // setRoot escape hatch (next block) → RootUpdated.
        vm.roll(102);
        vm.recordLogs();
        vm.prank(owner);
        manager.setRoot(_root(9));
        Vm.Log[] memory setRootLogs = vm.getRecordedLogs();

        string memory json = string.concat(
            '{"rollup_id":',
            vm.toString(rid),
            ',"vkey":"',
            vm.toString(VK),
            '","poster":"',
            vm.toString(address(this)),
            '","custom_data":"',
            vm.toString(abi.encode(uint256(0), bh)),
            '","entries_abi":[',
            _abiList(entries),
            '],"batch_call_data":"',
            vm.toString(batchCallData),
            '","public_inputs_hash":"',
            vm.toString(pih),
            '","calldata":"',
            vm.toString(cd)
        );
        json = string.concat(
            json,
            '","post_logs":',
            _logsJson(postLogs),
            ',"execute_l2txs_logs":',
            _logsJson(execLogs),
            ',"stale_root_post_logs":',
            _logsJson(mixedLogs),
            ',"set_root_logs":',
            _logsJson(setRootLogs),
            "}"
        );
        vm.writeFile("../tests/vectors/skip.json", json);
    }

    // ══════════════════════════════════════════════════════════════════════
    //  4. Gas: one L2Tx entry with 5 calls (cold proxies, then warm in the next block).
    // ══════════════════════════════════════════════════════════════════════

    function test_gas_five_calls() public {
        uint256 cold = _postFiveCalls(_root(0), _root(1));
        vm.roll(block.number + 1);
        uint256 warm = _postFiveCalls(_root(1), _root(2));
        string memory json = string.concat(
            '{"note":"postAndVerifyBatch execution gas (excludes 21000 intrinsic + calldata), 1 L2Tx entry with 5 calls to a trivial target, ECDSA proof system",',
            '"cold_two_new_proxies":',
            vm.toString(cold),
            ',"warm_existing_proxies":',
            vm.toString(warm),
            "}"
        );
        vm.writeFile("../tests/vectors/gas.json", json);
    }

    function _postFiveCalls(bytes32 before, bytes32 afterRoot) internal returns (uint256 g) {
        L2ToL1Call[] memory c = new L2ToL1Call[](5);
        bytes[] memory r = new bytes[](5);
        for (uint256 i = 0; i < 5; i++) {
            if (i % 2 == 0) {
                c[i] = _call(L2_USER, address(echo), abi.encodeCall(Echo.add, (i, 1)));
                r[i] = abi.encode(i + 1);
            } else {
                c[i] = _call(BRIDGE, address(echo), abi.encodeCall(Echo.echo, (abi.encode(TOKEN, L2_USER, i))));
                r[i] = abi.encode(abi.encode(TOKEN, L2_USER, i));
            }
        }
        ExecutionEntry[] memory entries = new ExecutionEntry[](1);
        entries[0] = _l2txEntry(before, afterRoot, c, r);
        ProofSystemBatchPerVerificationEntries memory b = _batch(entries, 1, new bytes(200), 0, false);
        b.proofSystems[0] = address(ecdsa);
        b.proofs[0] = _sign(_recordPublicInputsHash(b));
        bytes memory cd = abi.encodeCall(EEZ.postAndVerifyBatch, (b));
        g = gasleft();
        (bool ok,) = address(eez).call(cd);
        g = g - gasleft();
        require(ok, "post failed");
        assertEq(_liveRoot(), afterRoot);
    }

    // ══════════════════════════════════════════════════════════════════════
    //  Builders
    // ══════════════════════════════════════════════════════════════════════

    function _root(uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("eez-mini/root/", i));
    }

    function _liveRoot() internal view returns (bytes32 root) {
        (, root,) = eez.rollups(rid);
    }

    function _call(address src, address target, bytes memory data) internal view returns (L2ToL1Call memory) {
        return L2ToL1Call({
            revertNextNCalls: 0,
            isStatic: false,
            gas: 0,
            sourceAddress: src,
            sourceRollupId: rid,
            targetAddress: target,
            value: 0,
            data: data
        });
    }

    function _updates(bytes32 before, bytes32 afterRoot) internal view returns (RollupUpdate[] memory u) {
        u = new RollupUpdate[](1);
        u[0] = RollupUpdate({rollupId: rid, etherDelta: 0, currentRoot: before, newRoot: afterRoot});
    }

    function _l2txEntry(
        bytes32 before,
        bytes32 afterRoot,
        L2ToL1Call[] memory calls,
        bytes[] memory rets
    )
        internal
        view
        returns (ExecutionEntry memory e)
    {
        e.rollupUpdates = _updates(before, afterRoot);
        e.proxyEntryHash = bytes32(0);
        e.l2ToL1Calls = calls;
        e.expectedL1ToL2Calls = new ExpectedL1ToL2Call[](0);
        bytes32 h = _hEntryBegin(e.rollupUpdates, bytes32(0));
        for (uint256 i = 0; i < calls.length; i++) {
            // Hash with the REAL contract's computeCrossChainCallHash (target rollup 0, gas 0).
            h = _hCallBegin(
                h,
                eez.computeCrossChainCallHash(
                    false, calls[i].sourceAddress, calls[i].sourceRollupId, calls[i].targetAddress, 0, 0, 0, calls[i].data
                )
            );
            h = _hCallEnd(h, true, rets[i]);
        }
        e.rollingHash = h;
        e.destinationRollupId = rid;
        e.success = true;
        e.returnData = "";
    }

    function _l1CallEntry(
        bytes32 before,
        bytes32 afterRoot,
        address l1Caller,
        address l2Target,
        bytes memory data,
        bool success,
        bytes memory ret
    )
        internal
        view
        returns (ExecutionEntry memory e)
    {
        e.rollupUpdates = _updates(before, afterRoot);
        e.proxyEntryHash = eez.computeCrossChainCallHash(false, l1Caller, 0, l2Target, rid, 0, 0, data);
        e.l2ToL1Calls = new L2ToL1Call[](0);
        e.expectedL1ToL2Calls = new ExpectedL1ToL2Call[](0);
        e.rollingHash = _hEntryBegin(e.rollupUpdates, e.proxyEntryHash);
        e.destinationRollupId = rid;
        e.success = success;
        e.returnData = ret;
    }

    /// Batch using the RECORDING proof system (index 0); the caller swaps in ECDSA + a signature.
    function _batch(
        ExecutionEntry[] memory entries,
        uint256 immediate,
        bytes memory callData,
        uint64 blockNumber,
        bool bindSender
    )
        internal
        view
        returns (ProofSystemBatchPerVerificationEntries memory b)
    {
        b.expectedRootPerRollup = new ExpectedRootPerRollup[](0);
        b.entries = entries;
        b.staticEntries = new StaticExecutionEntry[](0);
        b.immediateEntryCount = immediate;
        b.immediateStaticEntryCount = 0;
        b.proofSystems = new address[](1);
        b.proofSystems[0] = address(recorder);
        uint64[] memory idx = new uint64[](1);
        b.rollupIdsWithProofSystems = new RollupIdWithProofSystems[](1);
        b.rollupIdsWithProofSystems[0] = RollupIdWithProofSystems({rollupId: rid, proofSystemIndexes: idx});
        b.blobIndices = new uint256[](0);
        b.callData = callData;
        b.proofs = new bytes[](1);
        b.proofs[0] = "";
        b.blockNumber = blockNumber;
        b.bindMsgSenderInPublicInput = bindSender;
    }

    /// Posts `b` against the recording PS (expected to revert with the publicInputsHash).
    function _recordPublicInputsHash(ProofSystemBatchPerVerificationEntries memory b) internal returns (bytes32) {
        address saved = b.proofSystems[0];
        b.proofSystems[0] = address(recorder);
        try eez.postAndVerifyBatch(b) {
            revert("recording PS did not revert");
        } catch (bytes memory err) {
            require(bytes4(err) == RecordingProofSystem.PublicInputsHash.selector, "unexpected revert");
            b.proofSystems[0] = saved;
            return abi.decode(_tail(err), (bytes32));
        }
    }

    function _tail(bytes memory err) internal pure returns (bytes memory t) {
        t = new bytes(err.length - 4);
        for (uint256 i = 0; i < t.length; i++) {
            t[i] = err[i + 4];
        }
    }

    /// ECDSAProofSystem verifies `ECDSA.recover(publicInputsHash, proof)` — raw hash, no prefix.
    function _sign(bytes32 h) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER_PK, h);
        return abi.encodePacked(r, s, v);
    }

    function _count(Vm.Log[] memory logs, bytes32 topic0) internal pure returns (uint256 n) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics.length > 0 && logs[i].topics[0] == topic0) n++;
        }
    }

    // ══════════════════════════════════════════════════════════════════════
    //  JSON
    // ══════════════════════════════════════════════════════════════════════

    function _callHashJson(
        bool isStatic,
        address src,
        uint64 srcRid,
        address target,
        uint64 targetRid,
        uint256 value,
        uint64 gas_,
        bytes memory data
    )
        internal
        view
        returns (string memory)
    {
        bytes32 h = eez.computeCrossChainCallHash(isStatic, src, srcRid, target, targetRid, value, gas_, data);
        string memory a = string.concat(
            '{"is_static":',
            isStatic ? "true" : "false",
            ',"source":"',
            vm.toString(src),
            '","source_rollup":"',
            vm.toString(srcRid),
            '","target":"',
            vm.toString(target),
            '","target_rollup":"',
            vm.toString(targetRid)
        );
        return string.concat(
            a,
            '","value":"',
            vm.toString(value),
            '","call_gas":"',
            vm.toString(gas_),
            '","data":"',
            vm.toString(data),
            '","hash":"',
            vm.toString(h),
            '"}'
        );
    }

    function _entryCommonJson(ExecutionEntry memory e) internal pure returns (string memory) {
        return string.concat(
            '"rollup_id":',
            vm.toString(e.rollupUpdates[0].rollupId),
            ',"root_before":"',
            vm.toString(e.rollupUpdates[0].currentRoot),
            '","root_after":"',
            vm.toString(e.rollupUpdates[0].newRoot),
            '","rolling_hash":"',
            vm.toString(e.rollingHash),
            '","abi":"',
            vm.toString(abi.encode(e)),
            '","hash":"',
            vm.toString(keccak256(abi.encode(e))),
            '"'
        );
    }

    function _l2txEntryJson(
        ExecutionEntry memory e,
        L2ToL1Call[] memory calls,
        bytes[] memory rets
    )
        internal
        pure
        returns (string memory)
    {
        string memory cs = "[";
        string memory rs = "[";
        for (uint256 i = 0; i < calls.length; i++) {
            cs = string.concat(
                cs,
                i == 0 ? "" : ",",
                '{"source":"',
                vm.toString(calls[i].sourceAddress),
                '","target":"',
                vm.toString(calls[i].targetAddress),
                '","data":"',
                vm.toString(calls[i].data),
                '"}'
            );
            rs = string.concat(rs, i == 0 ? "" : ",", '"', vm.toString(rets[i]), '"');
        }
        return string.concat(
            '{"kind":"l2tx",', _entryCommonJson(e), ',"calls":', cs, "]", ',"results":', rs, "]}"
        );
    }

    function _l1CallEntryJson(
        ExecutionEntry memory e,
        address l1Caller,
        address l2Target,
        bytes memory data
    )
        internal
        pure
        returns (string memory)
    {
        return string.concat(
            '{"kind":"l1call",',
            _entryCommonJson(e),
            ',"l1_caller":"',
            vm.toString(l1Caller),
            '","l2_target":"',
            vm.toString(l2Target),
            '","data":"',
            vm.toString(data),
            '","proxy_entry_hash":"',
            vm.toString(e.proxyEntryHash),
            '","success":',
            e.success ? "true" : "false",
            ',"return_data":"',
            vm.toString(e.returnData),
            '"}'
        );
    }

    function _abiList(ExecutionEntry[] memory es) internal pure returns (string memory s) {
        for (uint256 i = 0; i < es.length; i++) {
            s = string.concat(s, i == 0 ? "" : ",", '"', vm.toString(abi.encode(es[i])), '"');
        }
    }

    function _logsJson(Vm.Log[] memory logs) internal pure returns (string memory s) {
        s = "[";
        for (uint256 i = 0; i < logs.length; i++) {
            string memory ts = "[";
            for (uint256 j = 0; j < logs[i].topics.length; j++) {
                ts = string.concat(ts, j == 0 ? "" : ",", '"', vm.toString(logs[i].topics[j]), '"');
            }
            s = string.concat(
                s,
                i == 0 ? "" : ",",
                '{"address":"',
                vm.toString(logs[i].emitter),
                '","topics":',
                ts,
                '],"data":"',
                vm.toString(logs[i].data),
                '"}'
            );
        }
        s = string.concat(s, "]");
    }
}
