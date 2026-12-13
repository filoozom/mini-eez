// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IMiniBridge, IEEZProxyFactory, MiniModules} from "./interfaces/IMiniModules.sol";

/// @title MiniVault
/// @notice L1 escrow for ERC-20s bridged to the eez-mini L2. Invariant: for every token, the vault's
///         balance equals the token's total supply on L2.
/// @dev Not upgradeable. Deployed uninitialised (the L2 genesis state commits to this address),
///      then `initialize(eez, rollupId)` is called once by `initializer` after `registerRollup`.
///
///      L2 → L1 (`release`, `releaseToProxy`, `pull`): only the EEZ CrossChainProxy of the L2 BRIDGE
///      module may call — i.e. calls that EEZ executes on behalf of `BRIDGE` inside a proven entry.
///      The L2 has already debited (`BridgeOut`) or will credit (`BridgeIn`) the matching balance in
///      the same proven transaction, so inventory == L2 supply holds after every entry.
///
///      L1 → L2 (`deposit`, `withdraw`): anyone. Each performs exactly ONE top-level cross-chain call
///      to the L2 BRIDGE through its proxy; the L2 sees `source = address(this)`. If no matching
///      deferred entry was posted this block the proxy call reverts (`ExecutionNotFound` /
///      `ExecutionNotInCurrentBlock`) and so does the whole operation.
contract MiniVault is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    // ──────────────────────────────────────────────
    //  Configuration
    // ──────────────────────────────────────────────

    /// @notice The only account allowed to call `initialize` (the deployer).
    address public immutable initializer;

    /// @notice EEZ registry (proxy address). Zero until initialised.
    address public eez;

    /// @notice Rollup id of the eez-mini L2. Zero until initialised.
    uint64 public rollupId;

    /// @notice L1 CrossChainProxy of the L2 BRIDGE module (`computeCrossChainProxyAddress(BRIDGE, rollupId)`).
    ///         The only caller trusted for L2 → L1 operations, and the target of L1 → L2 bridge calls.
    address public bridgeProxy;

    // ──────────────────────────────────────────────
    //  Events
    // ──────────────────────────────────────────────

    event Initialized(address indexed eez, uint64 indexed rollupId, address bridgeProxy);
    /// @notice L2 → L1: tokens released to an L1 address.
    event Released(address indexed token, address indexed to, uint256 amount);
    /// @notice L2 → L1: tokens released to the L1 CrossChainProxy of `l2Account`.
    event ReleasedToProxy(address indexed token, address indexed l2Account, address proxy, uint256 amount);
    /// @notice L2 → L1: tokens pulled from the L1 CrossChainProxy of `l2Account` back into the vault.
    event Pulled(address indexed token, address indexed l2Account, address proxy, uint256 amount);
    /// @notice L1 → L2: `from` deposited tokens, minted on L2 to `l2Recipient`.
    event Deposited(address indexed token, address indexed from, address indexed l2Recipient, uint256 amount);
    /// @notice L1 → L2: `l2From`'s L2 balance was burnt and the tokens released to `to` on L1.
    event Withdrawn(address indexed token, address indexed l2From, address indexed to, uint256 amount);

    // ──────────────────────────────────────────────
    //  Errors
    // ──────────────────────────────────────────────

    error NotInitializer();
    error AlreadyInitialized();
    error NotInitialized();
    error InvalidConfig();
    error NotBridge();
    error ZeroAmount();
    error ZeroAddress();
    /// @notice The token moved a different amount than requested (fee-on-transfer / rebasing tokens are unsupported).
    error TransferAmountMismatch(uint256 expected, uint256 received);
    /// @notice The L2 BRIDGE module returned `false`.
    error L2CallFailed();

    constructor(address initializer_) {
        if (initializer_ == address(0)) revert ZeroAddress();
        initializer = initializer_;
    }

    /// @notice Set-once wiring to the EEZ registry and the rollup id assigned by `registerRollup`.
    /// @dev Also deploys the BRIDGE module's CrossChainProxy so `bridgeProxy` always has code.
    function initialize(address eez_, uint64 rollupId_) external {
        if (msg.sender != initializer) revert NotInitializer();
        if (eez != address(0)) revert AlreadyInitialized();
        if (eez_.code.length == 0 || rollupId_ == 0) revert InvalidConfig();
        eez = eez_;
        rollupId = rollupId_;
        address proxy = IEEZProxyFactory(eez_).getOrCreateCrossChainProxy(MiniModules.BRIDGE, rollupId_);
        bridgeProxy = proxy;
        emit Initialized(eez_, rollupId_, proxy);
    }

    modifier onlyBridge() {
        // bridgeProxy is zero before initialisation, so nothing passes this check then.
        if (msg.sender != bridgeProxy || msg.sender == address(0)) revert NotBridge();
        _;
    }

    modifier whenInitialized() {
        if (bridgeProxy == address(0)) revert NotInitialized();
        _;
    }

    // ──────────────────────────────────────────────
    //  L2 → L1 (BRIDGE proxy only)
    // ──────────────────────────────────────────────

    /// @notice Sends `amount` of `token` to the L1 address `to` (L2 `BridgeOut` with `Dest::L1Address`).
    function release(address token, address to, uint256 amount) external onlyBridge nonReentrant returns (bool) {
        if (to == address(0)) revert ZeroAddress();
        IERC20(token).safeTransfer(to, amount);
        emit Released(token, to, amount);
        return true;
    }

    /// @notice Sends `amount` of `token` to the L1 CrossChainProxy of `l2Account` (deployed if missing)
    ///         (L2 `BridgeOut` with `Dest::OwnProxy`).
    function releaseToProxy(
        address token,
        address l2Account,
        uint256 amount
    )
        external
        onlyBridge
        nonReentrant
        returns (bool)
    {
        address proxy = IEEZProxyFactory(eez).getOrCreateCrossChainProxy(l2Account, rollupId);
        IERC20(token).safeTransfer(proxy, amount);
        emit ReleasedToProxy(token, l2Account, proxy, amount);
        return true;
    }

    /// @notice Pulls `amount` of `token` from the L1 CrossChainProxy of `l2Account` into the vault
    ///         (L2 `BridgeIn`). The proxy must have approved the vault (an earlier `L1Call` of the same
    ///         L2 transaction). Returns the amount, which the L2 credits to `l2Account`.
    function pull(
        address token,
        address l2Account,
        uint256 amount
    )
        external
        onlyBridge
        nonReentrant
        returns (uint256)
    {
        address proxy = IEEZProxyFactory(eez).computeCrossChainProxyAddress(l2Account, rollupId);
        _pullExact(token, proxy, amount);
        emit Pulled(token, l2Account, proxy, amount);
        return amount;
    }

    // ──────────────────────────────────────────────
    //  L1 → L2 (anyone)
    // ──────────────────────────────────────────────

    /// @notice Escrows `amount` of `token` from `msg.sender` and mints it on L2 to `l2Recipient`
    ///         via ONE cross-chain call `BRIDGE.mint(token, l2Recipient, amount)` (source = this vault).
    function deposit(address token, uint256 amount, address l2Recipient) external whenInitialized nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (l2Recipient == address(0)) revert ZeroAddress();
        _pullExact(token, msg.sender, amount);
        if (!IMiniBridge(bridgeProxy).mint(token, l2Recipient, amount)) revert L2CallFailed();
        emit Deposited(token, msg.sender, l2Recipient, amount);
    }

    /// @notice Burns `amount` of `token` from `msg.sender`'s L2 balance via ONE cross-chain call
    ///         `BRIDGE.burn(token, msg.sender, amount)` (source = this vault), then releases the tokens
    ///         to `to` on L1.
    function withdraw(address token, uint256 amount, address to) external whenInitialized nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroAddress();
        if (!IMiniBridge(bridgeProxy).burn(token, msg.sender, amount)) revert L2CallFailed();
        IERC20(token).safeTransfer(to, amount);
        emit Withdrawn(token, msg.sender, to, amount);
    }

    // ──────────────────────────────────────────────
    //  Internal
    // ──────────────────────────────────────────────

    function _pullExact(address token, address from, uint256 amount) internal {
        uint256 before = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(from, address(this), amount);
        uint256 received = IERC20(token).balanceOf(address(this)) - before;
        if (received != amount) revert TransferAmountMismatch(amount, received);
    }
}
