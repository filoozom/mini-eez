// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {EEZ} from "eez/EEZ.sol";
import {ExecutionEntry, ProofSystemBatchPerVerificationEntries as Batch} from "eez/interfaces/IEEZ.sol";
import {MiniGateway} from "./MiniGateway.sol";
import {IMiniLedger, MiniModules} from "./interfaces/IMiniModules.sol";

/// @notice An L1 wallet's spending account on the MinEEZ ledger. The immutable router below
/// can only select accountFor(msg.sender). The ledger sees this account as the source.
/// There is no arbitrary external call, token allowance or vault access.
contract MiniWallet {
    address public immutable router;
    IMiniLedger public immutable ledger;

    error Unauthorized();
    error InvalidPayment();
    error LimitExceeded();
    error UnexpectedBalance();

    event Payment(address indexed token, address indexed recipient, uint256 amount);
    event ToppedUp(address indexed token, uint256 balanceBefore, uint256 balanceAfter, uint256 target);

    constructor(IMiniLedger ledger_) {
        router = msg.sender;
        ledger = ledger_;
    }

    modifier onlyRouter() {
        if (msg.sender != router) revert Unauthorized();
        _;
    }

    function transfer(address token, address to, uint256 amount) external onlyRouter {
        _pay(token, to, amount);
    }

    /// @dev Three reads, two writes and three reads. The L1 contract calculates the two
    /// amounts from the synchronous L2 results. The wallet bounds their sum independently.
    function topUpPair(
        address token,
        address first,
        address second,
        uint256 target,
        uint256 maxSpend
    )
        external
        onlyRouter
    {
        if (first == second) revert InvalidPayment();
        uint256 before_ = ledger.balanceOf(token, address(this));
        uint256 a = ledger.balanceOf(token, first);
        uint256 b = ledger.balanceOf(token, second);
        if (a >= target || b >= target) revert InvalidPayment();
        uint256 spend = (target - a) + (target - b);
        if (spend > maxSpend || spend > before_) revert LimitExceeded();
        _pay(token, first, target - a);
        _pay(token, second, target - b);
        if (ledger.balanceOf(token, first) != target || ledger.balanceOf(token, second) != target) {
            revert UnexpectedBalance();
        }
        uint256 after_ = ledger.balanceOf(token, address(this));
        if (after_ != before_ - spend) revert UnexpectedBalance();
        emit ToppedUp(token, before_, after_, target);
    }

    function _pay(address token, address to, uint256 amount) private {
        if (to == address(0) || to == address(this) || amount == 0) revert InvalidPayment();
        if (!ledger.transfer(token, to, amount)) revert InvalidPayment();
        emit Payment(token, to, amount);
    }
}

/// @notice A companion to the original gateway on the same registered rollup.
/// A normal wallet transaction posts and consumes its own deferred entries atomically.
contract MiniPayments is ReentrancyGuardTransient {
    EEZ public immutable eez;
    uint64 public immutable rid;
    address public immutable proofSystem;
    address public immutable tokenA;
    address public immutable tokenB;
    IMiniLedger public immutable ledger;
    bytes32 public immutable accountInitCodeHash;

    event AccountCreated(address indexed wallet, address indexed account);
    event BrowserBatch(address indexed wallet, bytes post, bytes32 settledRoot);
    error InvalidBatch();
    error Unsettled();

    constructor(MiniGateway gateway) {
        EEZ registry = gateway.eez();
        uint64 rollup = gateway.rid();
        eez = registry;
        rid = rollup;
        proofSystem = gateway.proofSystem();
        tokenA = address(gateway.tokenA());
        tokenB = gateway.tokenB();
        IMiniLedger proxy = IMiniLedger(registry.computeCrossChainProxyAddress(MiniModules.LEDGER, rollup));
        ledger = proxy;
        accountInitCodeHash = keccak256(abi.encodePacked(type(MiniWallet).creationCode, abi.encode(proxy)));
    }

    /// @notice This is the L2 recipient for an ordinary transfer to a Chiado wallet.
    /// It can receive before deployment. Only that wallet can initiate a spend.
    function accountFor(address wallet) public view returns (address) {
        bytes32 hash = keccak256(abi.encodePacked(bytes1(0xff), address(this), _salt(wallet), accountInitCodeHash));
        return address(uint160(uint256(hash)));
    }

    function pay(Batch calldata batch, address token, address to, uint256 amount) external nonReentrant {
        _begin(batch, token, 1).transfer(token, to, amount);
        _finish(batch);
    }

    function topUpPair(
        Batch calldata batch,
        address token,
        address first,
        address second,
        uint256 target,
        uint256 maxSpend
    )
        external
        nonReentrant
    {
        _begin(batch, token, 8).topUpPair(token, first, second, target, maxSpend);
        _finish(batch);
    }

    function _salt(address wallet) private pure returns (bytes32) {
        return bytes32(uint256(uint160(wallet)));
    }

    function _begin(Batch calldata b, address token, uint256 count) private returns (MiniWallet account) {
        if (
            (token != tokenA && token != tokenB) || b.entries.length != count || b.immediateEntryCount != 0
                || b.immediateStaticEntryCount != 0 || b.staticEntries.length != 0
                || b.expectedRootPerRollup.length != 0 || b.blobIndices.length != 0 || b.blockNumber != 0
                || !b.bindMsgSenderInPublicInput || b.proofs.length != 1 || b.proofSystems.length != 1
                || b.proofSystems[0] != proofSystem || b.rollupIdsWithProofSystems.length != 1
                || b.rollupIdsWithProofSystems[0].rollupId != rid
                || b.rollupIdsWithProofSystems[0].proofSystemIndexes.length != 1
                || b.rollupIdsWithProofSystems[0].proofSystemIndexes[0] != 0
        ) revert InvalidBatch();
        for (uint256 i; i < count; ++i) {
            ExecutionEntry calldata entry = b.entries[i];
            if (
                entry.proxyEntryHash == bytes32(0) || !entry.success || entry.destinationRollupId != rid
                    || entry.rollupUpdates.length != 1 || entry.rollupUpdates[0].rollupId != rid
                    || entry.rollupUpdates[0].etherDelta != 0 || entry.l2ToL1Calls.length != 0
                    || entry.expectedL1ToL2Calls.length != 0
            ) revert InvalidBatch();
        }
        if (eez.getOrCreateCrossChainProxy(MiniModules.LEDGER, rid) != address(ledger)) revert InvalidBatch();
        account = MiniWallet(accountFor(msg.sender));
        if (address(account).code.length == 0) {
            MiniWallet created = new MiniWallet{salt: _salt(msg.sender)}(ledger);
            assert(address(created) == address(account));
            emit AccountCreated(msg.sender, address(account));
        }
        eez.postAndVerifyBatch(b);
    }

    function _finish(Batch calldata b) private {
        (, bytes32 root,) = eez.rollups(rid);
        if (root != b.entries[b.entries.length - 1].rollupUpdates[0].newRoot) revert Unsettled();
        emit BrowserBatch(msg.sender, abi.encodeCall(EEZ.postAndVerifyBatch, (b)), root);
    }
}
