// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {IMiniLedger} from "./interfaces/IMiniModules.sol";

interface IFaucetToken {
    function mint(address to, uint256 amount) external;
    function approve(address spender, uint256 amount) external returns (bool);
}

interface IProgramVault {
    function deposit(address token, uint256 amount, address recipient) external;
    function withdraw(address token, uint256 amount, address to) external;
}

/// @notice A new instance executes each transaction builder plan exactly once.
/// The factory supplies the wallet, vault, token pair and EEZ ledger proxy.
/// Only faucet tokens obtained in this run may be used. Never send funds here.
contract MiniProgram {
    enum Action {
        Mint,
        Deposit,
        BalanceOf,
        Transfer,
        Withdraw
    }

    struct Step {
        Action op;
        address token;
        // Transfer recipient or balance owner. Zero means this contract for a read.
        address account;
        // Minimum acceptable balance for a read, exact amount for every other action.
        uint256 amount;
    }

    address public factory = msg.sender;
    address public wallet;
    bytes32 public planHash;
    Step[] public steps;

    event BalanceChecked(uint256 indexed step, address indexed token, address indexed account, uint256 balance);

    error Unauthorized();
    error InvalidStep(uint256 step);
    error BalanceTooLow(uint256 step, uint256 actual, uint256 minimum);
    error UnusedTokens();

    function stepCount() external view returns (uint256) {
        return steps.length;
    }

    function run(
        address owner,
        Step[] calldata plan,
        address tokenA,
        address tokenB,
        IProgramVault vault,
        IMiniLedger ledger
    )
        external
        returns (uint256 calls)
    {
        if (msg.sender != factory || wallet != address(0) || owner == address(0)) revert Unauthorized();
        wallet = owner;
        planHash = keccak256(abi.encode(plan));

        // Account separately for the two tokens on each layer. Even if a third party
        // pre-funds the predicted address, this plan cannot use that balance.
        uint256[2] memory l1;
        uint256[2] memory l2;
        for (uint256 i; i < plan.length; ++i) {
            Step calldata s = plan[i];
            uint256 n = s.amount;
            if (s.token != tokenA && s.token != tokenB) revert InvalidStep(i);
            uint256 t = s.token == tokenA ? 0 : 1;
            if (n > 1_000_000 ether || (s.op != Action.BalanceOf && n == 0)) revert InvalidStep(i);
            if (s.op != Action.Transfer && s.op != Action.BalanceOf && s.account != address(0)) revert InvalidStep(i);
            steps.push(s);

            if (s.op == Action.Mint) {
                // The public faucet is on Chiado. This step makes no L2 call.
                IFaucetToken(s.token).mint(address(this), n);
                l1[t] += n;
                continue;
            }

            // Every remaining step consumes one synchronous call through EEZ.
            ++calls;
            if (s.op == Action.Deposit) {
                if (l1[t] < n || !IFaucetToken(s.token).approve(address(vault), n)) revert InvalidStep(i);
                l1[t] -= n;
                vault.deposit(s.token, n, address(this)); // vault calls L2 BRIDGE.mint
                l2[t] += n;
            } else if (s.op == Action.BalanceOf) {
                address account = s.account == address(0) ? address(this) : s.account;
                uint256 balance = ledger.balanceOf(s.token, account);
                if (balance < n) revert BalanceTooLow(i, balance, n);
                emit BalanceChecked(i, s.token, account, balance);
            } else if (s.op == Action.Transfer) {
                if (l2[t] < n || s.account == address(0) || s.account == address(this) || s.account == owner) {
                    revert InvalidStep(i);
                }
                l2[t] -= n;
                if (!ledger.transfer(s.token, s.account, n)) revert InvalidStep(i);
            } else {
                if (l2[t] < n) revert InvalidStep(i);
                l2[t] -= n;
                vault.withdraw(s.token, n, owner); // vault calls L2 BRIDGE.burn, then pays on Chiado
            }
        }
        if (l1[0] != 0 || l1[1] != 0 || l2[0] != 0 || l2[1] != 0) revert UnusedTokens();
    }
}
