// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {ExecutionEntry, ProofSystemBatchPerVerificationEntries as Batch} from "eez/interfaces/IEEZ.sol";
import {MiniProgram, IProgramVault} from "./MiniProgram.sol";
import {IMiniLedger, IEEZProxyFactory, MiniModules} from "./interfaces/IMiniModules.sol";

interface IBuilderRegistry is IEEZProxyFactory {
    function postAndVerifyBatch(Batch calldata batch) external;
    function rollups(uint64 id) external view returns (address manager, bytes32 root, uint256 balance);
}

interface IBuilderGateway {
    function eez() external view returns (IBuilderRegistry);
    function rid() external view returns (uint64);
    function proofSystem() external view returns (address);
    function vault() external view returns (IProgramVault);
    function tokenA() external view returns (address);
    function tokenB() external view returns (address);
}

/// @notice A fixed EEZ poster for the website's transaction builder.
/// A single wallet transaction creates a plan-specific L1 contract, posts its
/// attested batch and executes the plan. A failed step rolls back all three.
contract MiniBuilder {
    IBuilderRegistry public immutable eez;
    uint64 public immutable rid;
    address public immutable proofSystem;
    IProgramVault public immutable vault;
    address public immutable tokenA;
    address public immutable tokenB;
    IMiniLedger public immutable ledger;
    bytes32 public constant programInitCodeHash = keccak256(type(MiniProgram).creationCode);
    bool private transient running;

    event ProgramExecuted(
        address indexed wallet, address indexed program, bytes32 indexed nonce, MiniProgram.Step[] steps
    );
    event BrowserBatch(address indexed wallet, bytes post, bytes32 settledRoot);

    error InvalidBatch();
    error Unsettled();
    error Reentrant();

    constructor(IBuilderGateway gateway) {
        IBuilderRegistry registry = gateway.eez();
        uint64 rollup = gateway.rid();
        eez = registry;
        rid = rollup;
        proofSystem = gateway.proofSystem();
        vault = gateway.vault();
        tokenA = gateway.tokenA();
        tokenB = gateway.tokenB();
        ledger = IMiniLedger(registry.computeCrossChainProxyAddress(MiniModules.LEDGER, rollup));
    }

    function programFor(address wallet, bytes32 nonce, bytes32 planHash) public view returns (address) {
        bytes32 salt = keccak256(abi.encode(wallet, nonce, planHash));
        return
            address(
                uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, programInitCodeHash))))
            );
    }

    function deployAndRun(
        Batch calldata batch,
        bytes32 nonce,
        MiniProgram.Step[] calldata steps
    )
        external
        returns (address)
    {
        if (running) revert Reentrant();
        running = true;
        if (steps.length == 0 || steps.length > 8 || nonce == bytes32(0)) revert InvalidBatch();
        _check(batch, steps.length);
        if (eez.getOrCreateCrossChainProxy(MiniModules.LEDGER, rid) != address(ledger)) revert InvalidBatch();

        bytes32 salt = keccak256(abi.encode(msg.sender, nonce, keccak256(abi.encode(steps))));
        MiniProgram program = new MiniProgram{salt: salt}();
        eez.postAndVerifyBatch(batch);
        uint256 calls = program.run(msg.sender, steps, tokenA, tokenB, vault, ledger);
        if (calls != batch.entries.length) revert Unsettled();
        (, bytes32 root,) = eez.rollups(rid);
        if (root != batch.entries[calls - 1].rollupUpdates[0].newRoot) revert Unsettled();
        emit ProgramExecuted(msg.sender, address(program), nonce, steps);
        emit BrowserBatch(msg.sender, abi.encodeCall(IBuilderRegistry.postAndVerifyBatch, (batch)), root);
        running = false;
        return address(program);
    }

    // Only one registered rollup and one trusted proof system. The batch cannot
    // execute immediate entries, arbitrary outgoing calls, static calls or ETH moves.
    function _check(Batch calldata b, uint256 count) private view {
        if (
            b.entries.length == 0 || b.entries.length > count || b.immediateEntryCount != 0
                || b.immediateStaticEntryCount != 0 || b.staticEntries.length != 0
                || b.expectedRootPerRollup.length != 0 || b.blobIndices.length != 0 || b.blockNumber != 0
                || !b.bindMsgSenderInPublicInput || b.proofs.length != 1 || b.proofSystems.length != 1
                || b.proofSystems[0] != proofSystem || b.rollupIdsWithProofSystems.length != 1
                || b.rollupIdsWithProofSystems[0].rollupId != rid
                || b.rollupIdsWithProofSystems[0].proofSystemIndexes.length != 1
                || b.rollupIdsWithProofSystems[0].proofSystemIndexes[0] != 0
        ) revert InvalidBatch();
        for (uint256 i; i < b.entries.length; ++i) {
            ExecutionEntry calldata entry = b.entries[i];
            if (
                entry.proxyEntryHash == bytes32(0) || !entry.success || entry.destinationRollupId != rid
                    || entry.rollupUpdates.length != 1 || entry.rollupUpdates[0].rollupId != rid
                    || entry.rollupUpdates[0].etherDelta != 0 || entry.l2ToL1Calls.length != 0
                    || entry.expectedL1ToL2Calls.length != 0
            ) revert InvalidBatch();
        }
    }
}
