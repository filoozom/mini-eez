// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {MiniProgram, IFaucetToken, IProgramVault} from "./MiniProgram.sol";
import {IMiniLedger} from "./interfaces/IMiniModules.sol";

/// @notice The only L1 operations made available to a function in the editor.
interface ITestFunds {
    function mint(address token, uint256 amount) external;
    function deposit(address token, uint256 amount) external;
    function withdraw(address token, uint256 amount) external;
}

interface ICrossChainDemo {
    function executeCrossChain() external;
}

interface IFunctionHost {
    function vault() external view returns (IProgramVault);
    function ledger() external view returns (IMiniLedger);
    function tokenA() external view returns (address);
    function tokenB() external view returns (address);
}

/// @notice Single-use test account for one compiled Solidity contract. The account is
/// msg.sender inside executeCrossChain and the caller of the L2 ledger. Untrusted
/// code is always called in its own contract, never in the account's storage context.
contract MiniFunctionAccount is ITestFunds, IMiniLedger {
    IFunctionHost public factory = IFunctionHost(msg.sender);
    address public program;
    address public wallet;
    MiniProgram.Step[] public steps;
    uint256 public cursor;
    bool private transient active;
    uint256[2] private onL1;
    uint256[2] private onL2;

    error Unauthorized();
    error UnexpectedCall(uint256 index);
    error UnusedTokens();
    error DeploymentFailed();

    event BalanceRead(uint256 indexed index, address indexed token, address indexed owner, uint256 result);

    /// @dev The first and only CREATE from a fresh account. No calls are enabled during creation.
    function install(bytes memory creation) external returns (address deployed) {
        if (msg.sender != address(factory) || program != address(0)) revert Unauthorized();
        assembly ("memory-safe") {
            deployed := create(0, add(creation, 32), mload(creation))
        }
        if (deployed.code.length == 0) revert DeploymentFailed();
        program = deployed;
    }

    function run(address owner, MiniProgram.Step[] calldata expected) external {
        if (msg.sender != address(factory) || owner == address(0) || wallet != address(0)) revert Unauthorized();
        wallet = owner;
        for (uint256 i; i < expected.length; ++i) {
            steps.push(expected[i]);
        }
        active = true;
        ICrossChainDemo(program).executeCrossChain();
        active = false;
        if (cursor != steps.length) revert UnexpectedCall(cursor);
        if (onL1[0] != 0 || onL1[1] != 0 || onL2[0] != 0 || onL2[1] != 0) revert UnusedTokens();
    }

    // Consume each agreed call in strict order, including reads that leave the state root unchanged.
    function _next(MiniProgram.Action op, address token, address account, uint256 amount) private returns (uint256) {
        if (!active || msg.sender != program) revert Unauthorized();
        uint256 i = cursor++;
        if (i >= steps.length) revert UnexpectedCall(i);
        MiniProgram.Step storage s = steps[i];
        if (s.op != op || s.token != token || s.account != account || s.amount != amount) revert UnexpectedCall(i);
        if (amount > 1_000_000 ether || (op != MiniProgram.Action.BalanceOf && amount == 0)) revert UnexpectedCall(i);
        if (token == factory.tokenA()) return 0;
        if (token == factory.tokenB()) return 1;
        revert UnexpectedCall(i);
    }

    function mint(address token, uint256 amount) external {
        uint256 t = _next(MiniProgram.Action.Mint, token, address(0), amount);
        IFaucetToken(token).mint(address(this), amount);
        onL1[t] += amount;
    }

    function deposit(address token, uint256 amount) external {
        uint256 t = _next(MiniProgram.Action.Deposit, token, address(0), amount);
        onL1[t] -= amount;
        IProgramVault vault = factory.vault();
        if (!IFaucetToken(token).approve(address(vault), amount)) revert UnexpectedCall(cursor - 1);
        vault.deposit(token, amount, address(this));
        onL2[t] += amount;
    }

    function balanceOf(address token, address owner) external returns (uint256 balance) {
        if (owner == address(0)) revert UnexpectedCall(cursor);
        _next(MiniProgram.Action.BalanceOf, token, owner == address(this) ? address(0) : owner, 0);
        balance = factory.ledger().balanceOf(token, owner);
        emit BalanceRead(cursor - 1, token, owner, balance);
    }

    function transfer(address token, address to, uint256 amount) external returns (bool) {
        if (to == address(0) || to == address(this) || to == program || to == wallet) revert UnexpectedCall(cursor);
        uint256 t = _next(MiniProgram.Action.Transfer, token, to, amount);
        onL2[t] -= amount;
        if (!factory.ledger().transfer(token, to, amount)) revert UnexpectedCall(cursor - 1);
        return true;
    }

    function withdraw(address token, uint256 amount) external {
        uint256 t = _next(MiniProgram.Action.Withdraw, token, address(0), amount);
        onL2[t] -= amount;
        factory.vault().withdraw(token, amount, wallet);
    }
}
