// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {Test, Vm} from "forge-std/Test.sol";
import {EEZ} from "eez/EEZ.sol";
import {EEZProxy} from "eez/proxy/EEZProxy.sol";
import {CrossChainProxy} from "eez/base/CrossChainProxy.sol";
import {Rollup} from "eez/rollupContract/Rollup.sol";
import {ECDSAProofSystem} from "eez/proofSystems/ECDSAProofSystem.sol";
import {
    ExecutionEntry,
    RollupUpdate,
    L2ToL1Call,
    ExpectedL1ToL2Call,
    StaticExecutionEntry,
    ExpectedRootPerRollup,
    RollupIdWithProofSystems,
    ProofSystemBatchPerVerificationEntries
} from "eez/interfaces/IEEZ.sol";

import {MiniVault} from "../../src/MiniVault.sol";
import {MiniAMM} from "../../src/MiniAMM.sol";
import {TestToken} from "../../src/TestToken.sol";
import {L1Demo} from "../../src/L1Demo.sol";
import {MiniModules} from "../../src/interfaces/IMiniModules.sol";
import {MiniDeployLib} from "../../script/MiniDeployLib.sol";

/// @notice Shared fixture: the eez-mini L1 app on top of the REAL EEZ contracts.
/// @dev `_setUpEEZ` either deploys EEZ behind its production `EEZProxy` (local) or attaches to the
///      live Chiado devnet registry on a fork (overridden in the fork suite). Everything else —
///      Rollup manager behind a TransparentUpgradeableProxy, ECDSAProofSystem, registration, vault
///      initialisation — goes through the same code path the deploy scripts use (`MiniDeployLib`).
///
///      Batches are hand-built, bound to `poster` and SIGNED: the public-input hash is recomputed here exactly as
///      `EEZ._verifyProofSystemBatch` does and signed with the ECDSA proof-system key, so a successful
///      post also proves that our encoding of entries / public inputs matches the deployed EEZ.
abstract contract MiniBase is Test {
    // ── Rolling-hash tags (EEZBase) ──
    uint8 internal constant CALL_BEGIN = 1;
    uint8 internal constant CALL_END = 2;

    address internal constant BRIDGE = MiniModules.BRIDGE;
    address internal constant LEDGER = MiniModules.LEDGER;

    bytes32 internal constant VKEY = keccak256("eez-mini/vkey/v1");
    bytes32 internal constant S0 = keccak256("eez-mini/test/S0");

    EEZ internal eez;
    Rollup internal manager;
    ECDSAProofSystem internal proofSystem;
    uint64 internal rid;

    MiniVault internal vault;
    MiniAMM internal amm;
    TestToken internal tokenA;
    TestToken internal tokenB;
    L1Demo internal demo;

    address internal operator = makeAddr("operator"); // deployer / rollup owner / vault initializer
    address internal demoOwner = makeAddr("demoOwner");
    address internal poster = makeAddr("poster"); // EOA posting batches
    address internal signer;
    uint256 internal signerKey;

    uint256 internal constant LIQ = 100_000 ether;

    function setUp() public virtual {
        _setUpEEZ();
        (signer, signerKey) = makeAddrAndKey("proofSigner");

        vm.startPrank(operator, operator);
        MiniDeployLib.App memory app = MiniDeployLib.deployApp(operator, demoOwner, LIQ, LIQ);
        vault = app.vault;
        amm = app.amm;
        tokenA = app.tokenA;
        tokenB = app.tokenB;
        demo = app.demo;
        (manager, proofSystem) = MiniDeployLib.deployRollupStack(address(eez), operator, operator, signer, VKEY);
        rid = eez.registerRollup(address(manager), S0);
        vault.initialize(address(eez), rid);
        vm.stopPrank();
    }

    /// @dev Local: real EEZ implementation behind the production transparent proxy.
    function _setUpEEZ() internal virtual {
        EEZ implementation = new EEZ(makeAddr("recovery"));
        eez = EEZ(address(new EEZProxy(address(implementation), makeAddr("eezUpgradeOwner"))));
    }

    // ──────────────────────────────────────────────
    //  Views
    // ──────────────────────────────────────────────

    function _root() internal view returns (bytes32 r) {
        (, r,) = eez.rollups(rid);
    }

    function _proxyOf(address l2Account) internal view returns (address) {
        return eez.computeCrossChainProxyAddress(l2Account, rid);
    }

    // ──────────────────────────────────────────────
    //  Hash mirrors (what mini-codec must reproduce)
    // ──────────────────────────────────────────────

    function _callHash(
        address source,
        uint64 sourceRid,
        address target,
        uint64 targetRid,
        bytes memory data
    )
        internal
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(false, source, sourceRid, target, targetRid, uint256(0), uint64(0), data));
    }

    function _seed(uint64 rollupId, bytes32 currentRoot, bytes32 proxyEntryHash) internal pure returns (bytes32) {
        bytes32 roots = keccak256(abi.encodePacked(bytes32(0), rollupId, currentRoot));
        return keccak256(abi.encodePacked(roots, proxyEntryHash));
    }

    function _callBegin(bytes32 prev, bytes32 callHash) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(prev, CALL_BEGIN, callHash));
    }

    function _callEnd(bytes32 prev, bool ok, bytes memory ret) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(prev, CALL_END, ok, ret));
    }

    // ──────────────────────────────────────────────
    //  Entry builders (SPEC §7)
    // ──────────────────────────────────────────────

    function _l2Call(address source, address target, bytes memory data) internal view returns (L2ToL1Call memory c) {
        c = L2ToL1Call({
            revertNextNCalls: 0,
            isStatic: false,
            gas: 0,
            sourceAddress: source,
            sourceRollupId: rid,
            targetAddress: target,
            value: 0,
            data: data
        });
    }

    function _updates(bytes32 before_, bytes32 after_) internal view returns (RollupUpdate[] memory u) {
        u = new RollupUpdate[](1);
        u[0] = RollupUpdate({rollupId: rid, etherDelta: 0, currentRoot: before_, newRoot: after_});
    }

    /// @notice L2Tx entry: proxyEntryHash = 0, calls run on L1, rolling hash = seed + BEGIN/END(true, ret) per call.
    function _l2TxEntry(
        bytes32 before_,
        bytes32 after_,
        L2ToL1Call[] memory calls,
        bytes[] memory rets
    )
        internal
        view
        returns (ExecutionEntry memory e)
    {
        require(calls.length == rets.length, "rets");
        bytes32 h = _seed(rid, before_, bytes32(0));
        for (uint256 i = 0; i < calls.length; i++) {
            h = _callBegin(h, _callHash(calls[i].sourceAddress, rid, calls[i].targetAddress, 0, calls[i].data));
            h = _callEnd(h, true, rets[i]);
        }
        e.rollupUpdates = _updates(before_, after_);
        e.proxyEntryHash = bytes32(0);
        e.l2ToL1Calls = calls;
        e.expectedL1ToL2Calls = new ExpectedL1ToL2Call[](0);
        e.rollingHash = h;
        e.destinationRollupId = rid;
        e.success = true;
        e.returnData = "";
    }

    /// @notice Deferred L1Call entry: L1 `source` calls L2 module `target`; no L1 sub-calls.
    function _l1CallEntry(
        bytes32 before_,
        bytes32 after_,
        address source,
        address target,
        bytes memory data,
        bool success,
        bytes memory result
    )
        internal
        view
        returns (ExecutionEntry memory e)
    {
        bytes32 peh = _callHash(source, 0, target, rid, data);
        e.rollupUpdates = _updates(before_, after_);
        e.proxyEntryHash = peh;
        e.l2ToL1Calls = new L2ToL1Call[](0);
        e.expectedL1ToL2Calls = new ExpectedL1ToL2Call[](0);
        e.rollingHash = _seed(rid, before_, peh);
        e.destinationRollupId = rid;
        e.success = success;
        e.returnData = result;
    }

    // ──────────────────────────────────────────────
    //  Batch: build, compute public input, sign
    // ──────────────────────────────────────────────

    function _batch(
        ExecutionEntry[] memory entries,
        uint256 immediateEntryCount
    )
        internal
        view
        returns (ProofSystemBatchPerVerificationEntries memory b)
    {
        b.expectedRootPerRollup = new ExpectedRootPerRollup[](0);
        b.entries = entries;
        b.staticEntries = new StaticExecutionEntry[](0);
        b.immediateEntryCount = immediateEntryCount;
        b.immediateStaticEntryCount = 0;
        b.proofSystems = new address[](1);
        b.proofSystems[0] = address(proofSystem);
        b.rollupIdsWithProofSystems = new RollupIdWithProofSystems[](1);
        uint64[] memory idx = new uint64[](1);
        b.rollupIdsWithProofSystems[0] = RollupIdWithProofSystems({rollupId: rid, proofSystemIndexes: idx});
        b.blobIndices = new uint256[](0);
        b.callData = abi.encodePacked("eez-mini/batch/v1", uint256(entries.length)); // stand-in for the mini batch encoding
        b.blockNumber = 0;
        b.bindMsgSenderInPublicInput = true; // only `poster` can post it (SPEC §7)
        b.proofs = new bytes[](1);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signerKey, _publicInputsHash(b));
        b.proofs[0] = abi.encodePacked(r, s, v);
    }

    /// @notice Mirror of `EEZ._verifyProofSystemBatch` for one rollup, one proof system, no blobs,
    ///         no static entries, blockNumber 0 (customData = "") and the sender bound to `poster`.
    function _publicInputsHash(ProofSystemBatchPerVerificationEntries memory b) internal view returns (bytes32) {
        bytes32[] memory entryHashes = new bytes32[](b.entries.length);
        for (uint256 i = 0; i < b.entries.length; i++) {
            entryHashes[i] = keccak256(abi.encode(b.entries[i]));
        }
        bytes32[] memory staticHashes = new bytes32[](0);
        bytes32[] memory blobHashes = new bytes32[](0);
        bytes32[] memory customDataHashes = new bytes32[](1);
        customDataHashes[0] = keccak256(abi.encode(rid, bytes("")));
        bytes32 shared = keccak256(
            abi.encodePacked(
                abi.encode(entryHashes),
                abi.encode(staticHashes),
                abi.encode(blobHashes),
                keccak256(b.callData),
                abi.encode(customDataHashes),
                b.bindMsgSenderInPublicInput ? poster : address(0)
            )
        );
        bytes32 acc = keccak256(abi.encode(bytes32(0), rid, VKEY));
        return keccak256(abi.encodePacked(shared, acc));
    }

    function _post(ExecutionEntry[] memory entries, uint256 immediateEntryCount) internal returns (uint256 gasUsed) {
        ProofSystemBatchPerVerificationEntries memory b = _batch(entries, immediateEntryCount);
        vm.prank(poster, poster);
        uint256 g = gasleft();
        eez.postAndVerifyBatch(b);
        gasUsed = g - gasleft();
    }

    function _one(ExecutionEntry memory e) internal pure returns (ExecutionEntry[] memory a) {
        a = new ExecutionEntry[](1);
        a[0] = e;
    }

    function _hasLog(Vm.Log[] memory logs, address emitter, bytes32 topic0) internal pure returns (bool) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == emitter && logs[i].topics.length > 0 && logs[i].topics[0] == topic0) return true;
        }
        return false;
    }

    function _localProxyInitCodeHash() internal pure returns (bytes32) {
        return keccak256(type(CrossChainProxy).creationCode);
    }
}
