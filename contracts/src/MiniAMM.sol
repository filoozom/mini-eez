// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// @title MiniAMM
/// @notice Minimal constant-product (x·y = k) pool for one token pair with a 0.3% input fee.
/// @dev Deliberately minimal: liquidity can be added (proportionally after the first deposit) but
///      not removed — it is demo liquidity. Reserves are tracked internally (tokens sent directly to
///      the pool are ignored). Fee-on-transfer tokens are not supported.
contract MiniAMM is ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    address public immutable token0;
    address public immutable token1;

    uint256 public reserve0;
    uint256 public reserve1;

    /// @notice Liquidity shares (no ERC-20 wrapper; informational only).
    mapping(address => uint256) public shares;
    uint256 public totalShares;

    event LiquidityAdded(address indexed provider, uint256 amount0, uint256 amount1, uint256 shares);
    event Swap(
        address indexed sender, address indexed tokenIn, uint256 amountIn, uint256 amountOut, address indexed to
    );

    error InvalidToken();
    error ZeroAmount();
    error InsufficientLiquidity();
    error InsufficientOutput(uint256 amountOut, uint256 minOut);

    constructor(address tokenA, address tokenB) {
        if (tokenA == tokenB || tokenA == address(0) || tokenB == address(0)) revert InvalidToken();
        (token0, token1) = tokenA < tokenB ? (tokenA, tokenB) : (tokenB, tokenA);
    }

    /// @notice Deposits up to (`amount0Desired`, `amount1Desired`) of (token0, token1). The first deposit
    ///         sets the price; later deposits are taken at the current ratio (the excess side is not pulled).
    function addLiquidity(
        uint256 amount0Desired,
        uint256 amount1Desired
    )
        external
        nonReentrant
        returns (uint256 amount0, uint256 amount1, uint256 minted)
    {
        if (amount0Desired == 0 || amount1Desired == 0) revert ZeroAmount();
        uint256 r0 = reserve0;
        uint256 r1 = reserve1;
        if (totalShares == 0) {
            (amount0, amount1) = (amount0Desired, amount1Desired);
            minted = _sqrt(amount0 * amount1);
        } else {
            uint256 amount1Optimal = amount0Desired * r1 / r0;
            if (amount1Optimal <= amount1Desired) {
                (amount0, amount1) = (amount0Desired, amount1Optimal);
            } else {
                (amount0, amount1) = (amount1Desired * r0 / r1, amount1Desired);
            }
            uint256 s0 = amount0 * totalShares / r0;
            uint256 s1 = amount1 * totalShares / r1;
            minted = s0 < s1 ? s0 : s1;
        }
        if (minted == 0) revert InsufficientLiquidity();
        IERC20(token0).safeTransferFrom(msg.sender, address(this), amount0);
        IERC20(token1).safeTransferFrom(msg.sender, address(this), amount1);
        reserve0 = r0 + amount0;
        reserve1 = r1 + amount1;
        shares[msg.sender] += minted;
        totalShares += minted;
        emit LiquidityAdded(msg.sender, amount0, amount1, minted);
    }

    /// @notice Quote for `swapExactIn` at the current reserves.
    function getAmountOut(address tokenIn, uint256 amountIn) public view returns (uint256) {
        (uint256 rIn, uint256 rOut) = _reserves(tokenIn);
        return _amountOut(amountIn, rIn, rOut);
    }

    /// @notice Swaps exactly `amountIn` of `tokenIn` (pulled from msg.sender) for the other token, sent to `to`.
    /// @return amountOut Output amount; reverts if below `minOut`.
    function swapExactIn(
        address tokenIn,
        uint256 amountIn,
        uint256 minOut,
        address to
    )
        external
        nonReentrant
        returns (uint256 amountOut)
    {
        if (amountIn == 0) revert ZeroAmount();
        (uint256 rIn, uint256 rOut) = _reserves(tokenIn);
        amountOut = _amountOut(amountIn, rIn, rOut);
        if (amountOut == 0) revert InsufficientLiquidity();
        if (amountOut < minOut) revert InsufficientOutput(amountOut, minOut);

        IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), amountIn);
        if (tokenIn == token0) {
            reserve0 = rIn + amountIn;
            reserve1 = rOut - amountOut;
            IERC20(token1).safeTransfer(to, amountOut);
        } else {
            reserve1 = rIn + amountIn;
            reserve0 = rOut - amountOut;
            IERC20(token0).safeTransfer(to, amountOut);
        }
        emit Swap(msg.sender, tokenIn, amountIn, amountOut, to);
    }

    function _reserves(address tokenIn) internal view returns (uint256 rIn, uint256 rOut) {
        if (tokenIn == token0) return (reserve0, reserve1);
        if (tokenIn == token1) return (reserve1, reserve0);
        revert InvalidToken();
    }

    function _amountOut(uint256 amountIn, uint256 rIn, uint256 rOut) internal pure returns (uint256) {
        if (rIn == 0 || rOut == 0) return 0;
        uint256 amountInWithFee = amountIn * 997;
        return amountInWithFee * rOut / (rIn * 1000 + amountInWithFee);
    }

    function _sqrt(uint256 y) internal pure returns (uint256 z) {
        if (y > 3) {
            z = y;
            uint256 x = y / 2 + 1;
            while (x < z) {
                z = x;
                x = (y / x + x) / 2;
            }
        } else if (y != 0) {
            z = 1;
        }
    }
}
