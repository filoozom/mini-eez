// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {MiniProgram, IFaucetToken, IProgramVault} from "./MiniProgram.sol";
import {ITestFunds, IFunctionHost, ICrossChainDemo} from "./MiniFunctionAccount.sol";
import {IMiniLedger} from "./interfaces/IMiniModules.sol";

/// @notice One address per wallet for calling the MinEEZ ledger. Each function
/// runs in its own contract. Only the exact ordered calls in the wallet's
/// current transaction can use this account. No standing program permission.
contract MiniAccount is ITestFunds, IMiniLedger {
    IFunctionHost public factory = IFunctionHost(msg.sender);
    address public wallet;
    address private transient active;
    uint256 private transient cursor;
    uint256 private transient length;
    uint256 private transient mintedA;
    uint256 private transient mintedB;
    bytes32 private constant STEP_BASE = keccak256("MinEEZ.MiniAccount.steps");

    error Unauthorized();
    error UnexpectedCall(uint256 index);
    error UnusedTokens();
    error DeploymentFailed();

    event BalanceRead(uint256 indexed index, address indexed token, address indexed owner, uint256 result);

    // Only the factory can select this account. A fresh CREATE2 salt makes a
    // different program possible without changing the address holding L2 funds.
    function install(address owner, bytes32 nonce, bytes memory creation) external returns (address deployed) {
        if (msg.sender != address(factory) || owner == address(0) || active != address(0)) revert Unauthorized();
        if (wallet == address(0)) wallet = owner;
        if (wallet != owner) revert Unauthorized();
        assembly ("memory-safe") {
            deployed := create2(0, add(creation, 32), mload(creation), nonce)
        }
        if (deployed.code.length == 0) revert DeploymentFailed();
    }

    /// @dev The factory supplies the program it just installed. No callbacks
    /// are enabled in its constructor or during the EEZ post.
    function run(address program, MiniProgram.Step[] calldata expected) external {
        if (msg.sender != address(factory) || active != address(0) || program == address(0)) revert Unauthorized();
        cursor = 0;
        length = expected.length;
        bytes32 base = STEP_BASE;
        for (uint256 i; i < expected.length; ++i) {
            bytes32 hash = keccak256(abi.encode(expected[i]));
            assembly ("memory-safe") {
                tstore(add(base, i), hash)
            }
        }
        active = program;
        ICrossChainDemo(program).executeCrossChain();
        active = address(0);
        if (cursor != length) revert UnexpectedCall(cursor);
        if (mintedA != 0 || mintedB != 0) revert UnusedTokens();
        // L2 balances live in the rollup. A later function can spend them.
        cursor = 0;
        length = 0;
    }

    function _next(MiniProgram.Action op, address token, address account, uint256 amount) private returns (bool) {
        if (active == address(0) || msg.sender != active) revert Unauthorized();
        uint256 i = cursor++;
        if (i >= length) revert UnexpectedCall(i);
        bytes32 base = STEP_BASE;
        bytes32 expected;
        assembly ("memory-safe") {
            expected := tload(add(base, i))
            tstore(add(base, i), 0)
        }
        if (expected != keccak256(abi.encode(op, token, account, amount))) revert UnexpectedCall(i);
        if (amount > 1_000_000 ether || (op != MiniProgram.Action.BalanceOf && amount == 0)) revert UnexpectedCall(i);
        if (token == factory.tokenA()) return true;
        if (token == factory.tokenB()) return false;
        revert UnexpectedCall(i);
    }

    function mint(address token, uint256 amount) external {
        bool a = _next(MiniProgram.Action.Mint, token, address(0), amount);
        IFaucetToken(token).mint(address(this), amount);
        if (a) mintedA += amount;
        else mintedB += amount;
    }

    function deposit(address token, uint256 amount) external {
        bool a = _next(MiniProgram.Action.Deposit, token, address(0), amount);
        if (a) mintedA -= amount;
        else mintedB -= amount;
        IProgramVault vault = factory.vault();
        if (!IFaucetToken(token).approve(address(vault), amount)) revert UnexpectedCall(cursor - 1);
        vault.deposit(token, amount, address(this));
    }

    function balanceOf(address token, address owner) external returns (uint256 balance) {
        if (owner == address(0)) revert UnexpectedCall(cursor);
        _next(MiniProgram.Action.BalanceOf, token, owner == address(this) ? address(0) : owner, 0);
        balance = factory.ledger().balanceOf(token, owner);
        emit BalanceRead(cursor - 1, token, owner, balance);
    }

    function transfer(address token, address to, uint256 amount) external returns (bool) {
        if (to == address(0) || to == address(this) || to == active || to == wallet) revert UnexpectedCall(cursor);
        _next(MiniProgram.Action.Transfer, token, to, amount);
        if (!factory.ledger().transfer(token, to, amount)) revert UnexpectedCall(cursor - 1);
        return true;
    }

    function withdraw(address token, uint256 amount) external {
        _next(MiniProgram.Action.Withdraw, token, address(0), amount);
        factory.vault().withdraw(token, amount, wallet);
    }
}
