// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title TestToken
/// @notice Demo ERC-20 (18 decimals) with an open faucet: anyone may mint up to `MAX_MINT_PER_CALL` per call.
contract TestToken is ERC20 {
    uint256 public constant MAX_MINT_PER_CALL = 1_000_000 ether;

    error MintCapExceeded(uint256 requested, uint256 cap);

    constructor(string memory name_, string memory symbol_) ERC20(name_, symbol_) {}

    /// @notice Faucet: mint `amount` (≤ MAX_MINT_PER_CALL) to `to`.
    function mint(address to, uint256 amount) external {
        if (amount > MAX_MINT_PER_CALL) revert MintCapExceeded(amount, MAX_MINT_PER_CALL);
        _mint(to, amount);
    }
}
