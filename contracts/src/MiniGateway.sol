// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {EEZ} from "eez/EEZ.sol";
import {ProofSystemBatchPerVerificationEntries as Batch} from "eez/interfaces/IEEZ.sol";
import {MiniVault} from "./MiniVault.sol";
import {MiniAMM} from "./MiniAMM.sol";
import {TestToken} from "./TestToken.sol";
import {L1Demo} from "./L1Demo.sol";

/// @notice Wallet entry point for the test-token dApp. EEZ sees this immutable contract as
/// the bound poster. Deferred calls run after the post in the same wallet transaction.
/// The normal sequencer can still post directly to EEZ and use the builder relay.
contract MiniGateway is ReentrancyGuardTransient {
    MiniVault public immutable vault;
    MiniAMM public immutable amm;
    TestToken public immutable tokenA;
    address public immutable tokenB;
    address public immutable proofSystem;
    EEZ public immutable eez;
    uint64 public immutable rid;
    bytes32 private immutable demoCodeHash;

    /// A follower can recover the exact EEZ calldata even when a smart wallet sent the outer tx.
    event BrowserBatch(address indexed wallet, bytes post, bytes32 settledRoot);
    error InvalidBatch();
    error Unsettled();

    constructor(MiniVault vault_, MiniAMM amm_, TestToken a, address b, address proofSystem_) {
        vault = vault_;
        amm = amm_;
        tokenA = a;
        tokenB = b;
        eez = EEZ(vault_.eez());
        rid = vault_.rollupId();
        proofSystem = proofSystem_;
        require(rid != 0 && proofSystem_.code.length != 0, "deployment");
        require(
            (amm_.token0() == address(a) && amm_.token1() == b) || (amm_.token1() == address(a) && amm_.token0() == b),
            "pool"
        );
        demoCodeHash = keccak256(abi.encodePacked(type(L1Demo).creationCode, abi.encode(vault_, amm_, address(this))));
    }

    /// The account can receive a deposit before it is deployed. Only its wallet can use it below.
    function demoFor(address wallet) public view returns (address) {
        bytes32 hash = keccak256(abi.encodePacked(bytes1(0xff), address(this), _salt(wallet), demoCodeHash));
        return address(uint160(uint256(hash)));
    }

    function postSwap(Batch calldata batch) external nonReentrant {
        _post(batch, 1, 1);
        _finish(batch);
    }

    /// @dev The faucet has a per-call cap. Never takes funds or approvals from a wallet.
    function postAndDeposit(Batch calldata batch, address recipient, uint256 amount) external nonReentrant {
        _post(batch, 1, 0);
        tokenA.mint(address(this), amount);
        tokenA.approve(address(vault), amount);
        vault.deposit(address(tokenA), amount, recipient);
        _finish(batch);
    }

    function postAndSwap(Batch calldata batch, uint256 amount, uint256 minOut) external nonReentrant {
        _post(batch, 4, 0);
        address app = demoFor(msg.sender);
        if (app.code.length == 0) {
            L1Demo created = new L1Demo{salt: _salt(msg.sender)}(vault, amm, address(this));
            assert(address(created) == app);
        }
        L1Demo(app).roundTrip(address(tokenA), tokenB, amount, minOut);
        _finish(batch);
    }

    function _salt(address wallet) private pure returns (bytes32) {
        return bytes32(uint256(uint160(wallet)));
    }

    /// Only the one-rollup shape the node can derive. The EEZ digest does not cover every
    /// dispatch field, so check the envelope before forwarding an attested batch.
    function _post(Batch calldata b, uint256 count, uint256 immediate) private {
        if (
            b.entries.length != count || b.immediateEntryCount != immediate || b.immediateStaticEntryCount != 0
                || b.staticEntries.length != 0 || b.expectedRootPerRollup.length != 0 || b.blobIndices.length != 0
                || b.blockNumber != 0 || !b.bindMsgSenderInPublicInput || b.proofs.length != 1
                || b.proofSystems.length != 1 || b.proofSystems[0] != proofSystem
                || b.rollupIdsWithProofSystems.length != 1 || b.rollupIdsWithProofSystems[0].rollupId != rid
                || b.rollupIdsWithProofSystems[0].proofSystemIndexes.length != 1
                || b.rollupIdsWithProofSystems[0].proofSystemIndexes[0] != 0
                || (b.entries[0].proxyEntryHash == bytes32(0)) != (immediate == 1)
        ) revert InvalidBatch();
        eez.postAndVerifyBatch(b);
    }

    function _finish(Batch calldata b) private {
        (, bytes32 root,) = eez.rollups(rid);
        if (root != b.entries[b.entries.length - 1].rollupUpdates[0].newRoot) revert Unsettled();
        emit BrowserBatch(msg.sender, abi.encodeCall(EEZ.postAndVerifyBatch, (b)), root);
    }
}
