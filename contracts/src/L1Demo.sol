// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {MiniVault} from "./MiniVault.sol";
import {MiniAMM} from "./MiniAMM.sol";
import {IMiniLedger, IEEZProxyFactory, MiniModules} from "./interfaces/IMiniModules.sol";

/// @title L1Demo
/// @notice L1-driven mirror of the demo flow: ONE L1 transaction making several top-level L1→L2 calls
///         and using their results (read L2 balance → withdraw from L2 → swap on L1 → deposit back to L2
///         → read L2 balance).
/// @dev Design choice — OWNER-ONLY "L1 smart account":
///      The L2 identifies every L1→L2 call by its L1 `msg.sender`. Calls the demo makes itself
///      (`LEDGER.balanceOf`) have source = this contract; calls made through the vault have source =
///      the vault, and the vault passes `msg.sender` (= this contract) as the L2 account to burn from /
///      mints to the l2Recipient this contract names (itself). So the L2 balance that moves is always
///      THIS CONTRACT's L2 balance. Rather than re-implementing per-user share accounting on L1 for a
///      single shared L2 balance, the contract acts only for its `owner`: it is the owner's L1 smart
///      account on the L2. The owner funds it with `fund` (or by any L2 `Transfer`/`vault.deposit`
///      naming this contract as recipient) and empties it with `drain`. Every function that makes a
///      cross-chain call is `onlyOwner`, so nobody else can spend its L2 balance or front-run the
///      deferred entries the owner's composer posted for it.
///
///      Each top-level L1→L2 call consumes one deferred `ExecutionEntry` posted earlier in the same block,
///      in order. `roundTrip` makes exactly 4 such calls (see its docs); `fund` and `drain` make 1.
contract L1Demo {
    using SafeERC20 for IERC20;

    MiniVault public immutable vault;
    MiniAMM public immutable amm;
    address public immutable owner;

    event RoundTrip(
        address indexed tokenA,
        address indexed tokenB,
        uint256 amountIn,
        uint256 l2BalanceABefore,
        uint256 amountOut,
        uint256 l2BalanceBAfter
    );

    error NotOwner();
    error InsufficientL2Balance(uint256 balance, uint256 needed);

    constructor(MiniVault vault_, MiniAMM amm_, address owner_) {
        vault = vault_;
        amm = amm_;
        owner = owner_;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @notice L1 CrossChainProxy of the L2 LEDGER module (deterministic; exists once created).
    function ledgerProxy() public view returns (address) {
        return IEEZProxyFactory(vault.eez()).computeCrossChainProxyAddress(MiniModules.LEDGER, vault.rollupId());
    }

    /// @notice Moves `amount` of `token` from the owner (L1) into THIS contract's L2 balance.
    ///         One L1→L2 call: `BRIDGE.mint(token, address(this), amount)` (source = vault).
    function fund(address token, uint256 amount) external onlyOwner {
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        IERC20(token).forceApprove(address(vault), amount);
        vault.deposit(token, amount, address(this));
    }

    /// @notice Moves `amount` of `token` from THIS contract's L2 balance to `to` on L1.
    ///         One L1→L2 call: `BRIDGE.burn(token, address(this), amount)` (source = vault).
    function drain(address token, uint256 amount, address to) external onlyOwner {
        vault.withdraw(token, amount, to);
    }

    /// @notice Atomic L1-driven round trip. Top-level L1→L2 calls, in order:
    ///         1. `LEDGER.balanceOf(tokenA, this)`              source = this contract
    ///         2. `BRIDGE.burn(tokenA, this, amount)`           source = vault  (vault.withdraw)
    ///         3. `BRIDGE.mint(tokenB, this, amountOut)`        source = vault  (vault.deposit)
    ///         4. `LEDGER.balanceOf(tokenB, this)`              source = this contract
    ///         Between 2 and 3 the withdrawn tokenA is swapped for tokenB on the L1 AMM.
    /// @return l2BalanceABefore Result of call 1 (checked ≥ amount before withdrawing).
    /// @return amountOut AMM output, deposited back to L2 (call 3 uses it).
    /// @return l2BalanceBAfter Result of call 4.
    function roundTrip(
        address tokenA,
        address tokenB,
        uint256 amount,
        uint256 minOut
    )
        external
        onlyOwner
        returns (uint256 l2BalanceABefore, uint256 amountOut, uint256 l2BalanceBAfter)
    {
        IMiniLedger ledger = IMiniLedger(_ledgerProxy());

        l2BalanceABefore = ledger.balanceOf(tokenA, address(this));
        if (l2BalanceABefore < amount) revert InsufficientL2Balance(l2BalanceABefore, amount);

        vault.withdraw(tokenA, amount, address(this));

        IERC20(tokenA).forceApprove(address(amm), amount);
        amountOut = amm.swapExactIn(tokenA, amount, minOut, address(this));

        IERC20(tokenB).forceApprove(address(vault), amountOut);
        vault.deposit(tokenB, amountOut, address(this));

        l2BalanceBAfter = ledger.balanceOf(tokenB, address(this));

        emit RoundTrip(tokenA, tokenB, amount, l2BalanceABefore, amountOut, l2BalanceBAfter);
    }

    function _ledgerProxy() internal returns (address) {
        return IEEZProxyFactory(vault.eez()).getOrCreateCrossChainProxy(MiniModules.LEDGER, vault.rollupId());
    }
}
