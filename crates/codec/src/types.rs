//! Solidity mirrors of the EEZ L1 structs (`src/interfaces/IEEZ.sol`), the
//! `postAndVerifyBatch` entry point, a few view helpers, and the EEZ events a
//! follower reads back.
//!
//! Field order and types are copied verbatim from the protocol sources; the
//! golden vectors in `tests/vectors/` prove the ABI encodings byte-for-byte.

#![allow(missing_docs)]

use alloy_sol_types::sol;

sol! {
    /// A participating rollup + the subset of the batch's `proofSystems[]` it accepts.
    #[derive(Debug, PartialEq, Eq, Default)]
    struct RollupIdWithProofSystems {
        uint64 rollupId;
        uint64[] proofSystemIndexes;
    }

    /// A rollup's expected root.
    #[derive(Debug, PartialEq, Eq, Default)]
    struct ExpectedRootPerRollup {
        uint64 rollupId;
        bytes32 root;
    }

    /// A rollup's state transition for one entry.
    #[derive(Debug, PartialEq, Eq, Default)]
    struct RollupUpdate {
        uint64 rollupId;
        int192 etherDelta;
        bytes32 currentRoot;
        bytes32 newRoot;
    }

    /// A cross-chain call executed on L1 on behalf of a caller from another rollup.
    #[derive(Debug, PartialEq, Eq, Default)]
    struct L2ToL1Call {
        uint16 revertNextNCalls;
        bool isStatic;
        uint64 gas;
        address sourceAddress;
        uint64 sourceRollupId;
        address targetAddress;
        uint256 value;
        bytes data;
    }

    /// Pre-computed result of a reentrant L1→L2 call (unused by eez-mini, kept for completeness).
    #[derive(Debug, PartialEq, Eq, Default)]
    struct ExpectedL1ToL2Call {
        bytes32 expectedL1toL2Hash;
        L2ToL1Call[] l2ToL1Calls;
        bytes32 revertedOrStaticRollingHash;
        bool success;
        bytes returnData;
    }

    /// A pre-computed top-level execution entry.
    #[derive(Debug, PartialEq, Eq, Default)]
    struct ExecutionEntry {
        RollupUpdate[] rollupUpdates;
        bytes32 proxyEntryHash;
        L2ToL1Call[] l2ToL1Calls;
        ExpectedL1ToL2Call[] expectedL1ToL2Calls;
        bytes32 rollingHash;
        uint64 destinationRollupId;
        bool success;
        bytes returnData;
    }

    /// A pre-computed top-level static entry (unused by eez-mini, kept for completeness).
    #[derive(Debug, PartialEq, Eq, Default)]
    struct StaticExecutionEntry {
        ExpectedRootPerRollup[] expectedRoots;
        bytes32 proxyEntryHash;
        L2ToL1Call[] l2ToL1Calls;
        bytes32 rollingHash;
        uint64 destinationRollupId;
        bool success;
        bytes returnData;
    }

    /// One batch's payload for `postAndVerifyBatch`.
    #[derive(Debug, PartialEq, Eq, Default)]
    struct ProofSystemBatchPerVerificationEntries {
        ExpectedRootPerRollup[] expectedRootPerRollup;
        ExecutionEntry[] entries;
        StaticExecutionEntry[] staticEntries;
        uint256 immediateEntryCount;
        uint256 immediateStaticEntryCount;
        address[] proofSystems;
        RollupIdWithProofSystems[] rollupIdsWithProofSystems;
        uint256[] blobIndices;
        bytes callData;
        bytes[] proofs;
        uint64 blockNumber;
        bool bindMsgSenderInPublicInput;
    }

    /// `EEZ.postAndVerifyBatch(batch)`.
    #[derive(Debug, PartialEq, Eq)]
    function postAndVerifyBatch(ProofSystemBatchPerVerificationEntries batch) external;

    /// Test dApp gateway: EEZ receives the inner post from the gateway.
    function postSwap(ProofSystemBatchPerVerificationEntries batch) external;
    function postAndDeposit(ProofSystemBatchPerVerificationEntries batch, address recipient, uint256 amount) external;
    function postAndSwap(ProofSystemBatchPerVerificationEntries batch, uint256 amount, uint256 minOut) external;
    /// The wallet proxy debits its own L2 balance through the EEZ ledger proxy.
    function pay(ProofSystemBatchPerVerificationEntries batch, address token, address to, uint256 amount) external;
    /// A target for each recipient and a cap on the combined debit.
    function topUpPair(ProofSystemBatchPerVerificationEntries batch, address token, address first, address second, uint256 target, uint256 maxSpend) external;
    #[derive(Debug, PartialEq, Eq)]
    struct BuilderStep { uint8 op; address token; address account; uint256 amount; }
    function deployAndRun(ProofSystemBatchPerVerificationEntries batch, bytes32 nonce, BuilderStep[] steps) external returns(address);
    event ProgramExecuted(address indexed wallet, address indexed program, bytes32 indexed nonce, BuilderStep[] steps);
    function deployFunction(ProofSystemBatchPerVerificationEntries batch, bytes32 nonce, bytes creation, BuilderStep[] steps) external returns(address);
    event FunctionExecuted(address indexed wallet, address indexed program, bytes32 indexed nonce, address account, bytes32 creationHash, bytes32 runtimeHash, BuilderStep[] steps);
    event BrowserBatch(address indexed wallet, bytes post, bytes32 settledRoot);

    /// `EEZ.executeL2Txs(rollupId)`.
    #[derive(Debug, PartialEq, Eq)]
    function executeL2Txs(uint64 rollupId) external returns (bytes result);

    /// `EEZ.computeCrossChainProxyAddress(originalAddress, originalRollupId)` (view).
    #[derive(Debug, PartialEq, Eq)]
    function computeCrossChainProxyAddress(address originalAddress, uint64 originalRollupId) external view returns (address);

    /// `EEZ.getOrCreateCrossChainProxy(originalAddress, originalRollupId)`.
    #[derive(Debug, PartialEq, Eq)]
    function getOrCreateCrossChainProxy(address originalAddress, uint64 originalRollupId) external returns (address proxy);

    /// `EEZ.PROXY_INIT_CODE_HASH()` (view).
    #[derive(Debug, PartialEq, Eq)]
    function PROXY_INIT_CODE_HASH() external view returns (bytes32);

    /// `EEZ.rollups(rollupId)` (public mapping getter).
    #[derive(Debug, PartialEq, Eq)]
    function rollups(uint64 rollupId) external view returns (address rollupContract, bytes32 root, uint256 etherBalance);

    /// `EEZ.registerRollup(rollupContract, initialRoot)`.
    #[derive(Debug, PartialEq, Eq)]
    function registerRollup(address rollupContract, bytes32 initialRoot) external returns (uint64 rollupId);

    /// `IProofSystem.verify(proof, publicInputsHash)` (view).
    #[derive(Debug, PartialEq, Eq)]
    function verify(bytes proof, bytes32 publicInputsHash) external view returns (bool valid);

    // ── Events (EEZ.sol) ──

    #[derive(Debug, PartialEq, Eq)]
    event RollupCreated(uint64 indexed rollupId, address indexed rollupContract, bytes32 initialRoot);

    #[derive(Debug, PartialEq, Eq)]
    event RootUpdated(uint64 indexed rollupId, bytes32 newRoot);

    #[derive(Debug, PartialEq, Eq)]
    event BatchPosted(bytes32 sharedPublicInput, uint64[] rollupIds);

    #[derive(Debug, PartialEq, Eq)]
    event L2TxSkipped(uint256 indexed entryIndex, bytes revertData);

    #[derive(Debug, PartialEq, Eq)]
    event L2TxExecuted(uint64 indexed rollupId);

    #[derive(Debug, PartialEq, Eq)]
    event ExecutionConsumed(bytes32 indexed crossChainCallHash, uint64 indexed rollupId, uint256 indexed entryQueueIndex);

    #[derive(Debug, PartialEq, Eq)]
    event L2ExecutionPerformed(uint64 indexed rollupId, bytes32 newRoot, uint256 etherBalance);

    #[derive(Debug, PartialEq, Eq)]
    event EntryExecuted(uint256 indexed entryIndex, bytes32 rollingHash);

    #[derive(Debug, PartialEq, Eq)]
    event CallResult(uint256 indexed entryIndex, uint256 indexed l2ToL1CallNumber, bool success, bytes returnData);
}
