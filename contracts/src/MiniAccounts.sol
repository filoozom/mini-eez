// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {ExecutionEntry, ProofSystemBatchPerVerificationEntries as Batch} from "eez/interfaces/IEEZ.sol";
import {MiniProgram, IProgramVault} from "./MiniProgram.sol";
import {IMiniLedger, MiniModules} from "./interfaces/IMiniModules.sol";
import {IBuilderRegistry, IBuilderGateway} from "./MiniBuilder.sol";
import {MiniAccount} from "./MiniAccount.sol";

/// @notice Post a batch for a wallet's stable MinEEZ account. Each Solidity
/// function is a separate contract and can use only its caller's agreed steps.
/// The wallet determines the account, regardless of the program or nonce.
contract MiniAccounts {
    IBuilderRegistry public immutable eez;
    uint64 public immutable rid;
    address public immutable proofSystem;
    IProgramVault public immutable vault;
    address public immutable tokenA;
    address public immutable tokenB;
    IMiniLedger public immutable ledger;
    bytes32 public constant persistentAccountInitCodeHash = keccak256(type(MiniAccount).creationCode);
    bool private transient running;

    event FunctionExecuted(
        address indexed wallet,
        address indexed program,
        bytes32 indexed nonce,
        address account,
        bytes32 creationHash,
        bytes32 runtimeHash,
        MiniProgram.Step[] steps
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

    function accountFor(address wallet) public view returns (address) {
        bytes32 salt = bytes32(uint256(uint160(wallet)));
        return address(
            uint160(
                uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, persistentAccountInitCodeHash)))
            )
        );
    }

    function programFor(address wallet, bytes32 nonce, bytes32 creationHash) external view returns (address) {
        return
            address(
                uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), accountFor(wallet), nonce, creationHash))))
            );
    }

    function deployFunction(
        Batch calldata batch,
        bytes32 nonce,
        bytes calldata creation,
        MiniProgram.Step[] calldata steps
    )
        external
        returns (address program)
    {
        if (running) revert Reentrant();
        running = true;
        if (
            steps.length == 0 || steps.length > 8 || nonce == bytes32(0) || creation.length == 0
                || creation.length > 8192
        ) {
            revert InvalidBatch();
        }
        uint256 calls;
        for (uint256 i; i < steps.length; ++i) {
            if (steps[i].op != MiniProgram.Action.Mint) ++calls;
        }
        _check(batch, calls);
        if (eez.getOrCreateCrossChainProxy(MiniModules.LEDGER, rid) != address(ledger)) revert InvalidBatch();

        bytes32 creationHash = keccak256(creation);
        MiniAccount account = MiniAccount(accountFor(msg.sender));
        if (address(account).code.length == 0) {
            account = new MiniAccount{salt: bytes32(uint256(uint160(msg.sender)))}();
        }
        program = account.install(msg.sender, nonce, creation);
        eez.postAndVerifyBatch(batch);
        account.run(program, steps);

        (, bytes32 root,) = eez.rollups(rid);
        if (root != batch.entries[calls - 1].rollupUpdates[0].newRoot) revert Unsettled();
        emit FunctionExecuted(msg.sender, program, nonce, address(account), creationHash, program.codehash, steps);
        emit BrowserBatch(msg.sender, abi.encodeCall(IBuilderRegistry.postAndVerifyBatch, (batch)), root);
        running = false;
    }

    // Only one registered rollup and one trusted proof system. The batch cannot
    // execute immediate entries, arbitrary outgoing calls, static calls or ETH moves.
    function _check(Batch calldata b, uint256 count) private view {
        if (
            b.entries.length == 0 || b.entries.length != count || b.immediateEntryCount != 0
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
