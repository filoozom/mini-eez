// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {EEZ} from "eez/EEZ.sol";

import {MiniBase} from "./helpers/MiniBase.sol";
import {MiniVault} from "../src/MiniVault.sol";
import {MiniAMM} from "../src/MiniAMM.sol";
import {TestToken} from "../src/TestToken.sol";

/// @dev Token that skims 1% on every transfer (unsupported by the vault).
contract FeeToken is ERC20 {
    constructor() ERC20("Fee", "FEE") {}

    function mint(address to, uint256 a) external {
        _mint(to, a);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 fee = value / 100;
            super._update(from, address(0xdead), fee);
            value -= fee;
        }
        super._update(from, to, value);
    }
}

/// @notice Vault unit tests (access control, initialisation, inventory) on top of a real local EEZ.
contract VaultUnitTest is MiniBase {
    address internal bridgeP;
    address internal someone = makeAddr("someone");
    address internal l2acct = makeAddr("l2acct");

    function setUp() public override {
        super.setUp();
        bridgeP = vault.bridgeProxy();
    }

    function test_InitializeWiring() public view {
        assertEq(vault.eez(), address(eez));
        assertEq(vault.rollupId(), rid);
        assertEq(bridgeP, eez.computeCrossChainProxyAddress(BRIDGE, rid));
        assertGt(bridgeP.code.length, 0, "bridge proxy deployed at init");
        assertEq(vault.initializer(), operator);
    }

    function test_Initialize_Once() public {
        vm.prank(operator);
        vm.expectRevert(MiniVault.AlreadyInitialized.selector);
        vault.initialize(address(eez), rid);
    }

    function test_Initialize_OnlyInitializer() public {
        MiniVault v = new MiniVault(operator);
        vm.prank(someone);
        vm.expectRevert(MiniVault.NotInitializer.selector);
        v.initialize(address(eez), rid);
    }

    function test_Initialize_RejectsBadConfig() public {
        MiniVault v = new MiniVault(operator);
        vm.startPrank(operator);
        vm.expectRevert(MiniVault.InvalidConfig.selector);
        v.initialize(address(eez), 0);
        vm.expectRevert(MiniVault.InvalidConfig.selector);
        v.initialize(someone, rid);
        vm.stopPrank();
    }

    function test_Uninitialized_RejectsEverything() public {
        MiniVault v = new MiniVault(operator);
        vm.expectRevert(MiniVault.NotBridge.selector);
        v.release(address(tokenA), someone, 1);
        vm.expectRevert(MiniVault.NotInitialized.selector);
        v.deposit(address(tokenA), 1, someone);
        vm.expectRevert(MiniVault.NotInitialized.selector);
        v.withdraw(address(tokenA), 1, someone);
    }

    function test_OnlyBridge() public {
        tokenA.mint(address(vault), 10 ether);
        vm.startPrank(someone);
        vm.expectRevert(MiniVault.NotBridge.selector);
        vault.release(address(tokenA), someone, 1);
        vm.expectRevert(MiniVault.NotBridge.selector);
        vault.releaseToProxy(address(tokenA), someone, 1);
        vm.expectRevert(MiniVault.NotBridge.selector);
        vault.pull(address(tokenA), someone, 1);
        vm.stopPrank();
        // another rollup-account's proxy (not BRIDGE) is rejected too
        address otherProxy = eez.getOrCreateCrossChainProxy(l2acct, rid);
        vm.prank(otherProxy);
        vm.expectRevert(MiniVault.NotBridge.selector);
        vault.release(address(tokenA), someone, 1);
    }

    function test_Release() public {
        tokenA.mint(address(vault), 10 ether);
        vm.prank(bridgeP);
        assertTrue(vault.release(address(tokenA), someone, 3 ether));
        assertEq(tokenA.balanceOf(someone), 3 ether);
        assertEq(tokenA.balanceOf(address(vault)), 7 ether);
    }

    function test_ReleaseToProxy_CreatesProxy() public {
        tokenA.mint(address(vault), 10 ether);
        address p = eez.computeCrossChainProxyAddress(l2acct, rid);
        assertEq(p.code.length, 0);
        vm.prank(bridgeP);
        assertTrue(vault.releaseToProxy(address(tokenA), l2acct, 2 ether));
        assertEq(tokenA.balanceOf(p), 2 ether);
        assertGt(p.code.length, 0);
        (bool isProxy, address orig, uint64 origRid) = eez.authorizedProxies(p);
        assertTrue(isProxy);
        assertEq(orig, l2acct);
        assertEq(origRid, rid);
    }

    function test_Pull() public {
        address p = eez.getOrCreateCrossChainProxy(l2acct, rid);
        tokenB.mint(p, 5 ether);
        vm.prank(p);
        tokenB.approve(address(vault), 5 ether);
        vm.prank(bridgeP);
        assertEq(vault.pull(address(tokenB), l2acct, 5 ether), 5 ether);
        assertEq(tokenB.balanceOf(address(vault)), 5 ether);
        assertEq(tokenB.balanceOf(p), 0);
    }

    function test_Pull_WithoutApproval_Reverts() public {
        address p = eez.getOrCreateCrossChainProxy(l2acct, rid);
        tokenB.mint(p, 5 ether);
        vm.prank(bridgeP);
        vm.expectRevert();
        vault.pull(address(tokenB), l2acct, 5 ether);
    }

    function test_Pull_FeeOnTransfer_Reverts() public {
        FeeToken ft = new FeeToken();
        address p = eez.getOrCreateCrossChainProxy(l2acct, rid);
        ft.mint(p, 100);
        vm.prank(p);
        ft.approve(address(vault), 100);
        vm.prank(bridgeP);
        vm.expectRevert(abi.encodeWithSelector(MiniVault.TransferAmountMismatch.selector, 100, 99));
        vault.pull(address(ft), l2acct, 100);
    }

    function test_Deposit_FeeOnTransfer_RevertsBeforeL2Call() public {
        FeeToken ft = new FeeToken();
        ft.mint(someone, 100);
        vm.startPrank(someone);
        ft.approve(address(vault), 100);
        vm.expectRevert(abi.encodeWithSelector(MiniVault.TransferAmountMismatch.selector, 100, 99));
        vault.deposit(address(ft), 100, someone);
        vm.stopPrank();
    }

    /// @notice No matching posted entry ⇒ the cross-chain call reverts ⇒ the deposit reverts (tokens stay put).
    function test_Deposit_WithoutEntry_Reverts() public {
        tokenA.mint(someone, 1 ether);
        vm.startPrank(someone);
        tokenA.approve(address(vault), 1 ether);
        vm.expectRevert(abi.encodeWithSelector(EEZ.ExecutionNotInCurrentBlock.selector, rid));
        vault.deposit(address(tokenA), 1 ether, someone);
        vm.stopPrank();
        assertEq(tokenA.balanceOf(someone), 1 ether);
    }

    function test_Withdraw_WithoutEntry_Reverts() public {
        tokenA.mint(address(vault), 1 ether);
        vm.prank(someone);
        vm.expectRevert(abi.encodeWithSelector(EEZ.ExecutionNotInCurrentBlock.selector, rid));
        vault.withdraw(address(tokenA), 1 ether, someone);
        assertEq(tokenA.balanceOf(address(vault)), 1 ether);
    }

    function test_ZeroArgs() public {
        vm.expectRevert(MiniVault.ZeroAmount.selector);
        vault.deposit(address(tokenA), 0, someone);
        vm.expectRevert(MiniVault.ZeroAddress.selector);
        vault.deposit(address(tokenA), 1, address(0));
        vm.expectRevert(MiniVault.ZeroAmount.selector);
        vault.withdraw(address(tokenA), 0, someone);
        vm.expectRevert(MiniVault.ZeroAddress.selector);
        vault.withdraw(address(tokenA), 1, address(0));
    }
}

contract AMMUnitTest is Test {
    TestToken internal a;
    TestToken internal b;
    MiniAMM internal amm;
    address internal lp = makeAddr("lp");
    address internal trader = makeAddr("trader");

    function setUp() public {
        a = new TestToken("A", "A");
        b = new TestToken("B", "B");
        amm = new MiniAMM(address(a), address(b));
        a.mint(lp, 1_000 ether);
        b.mint(lp, 1_000 ether);
        vm.startPrank(lp);
        a.approve(address(amm), type(uint256).max);
        b.approve(address(amm), type(uint256).max);
        (uint256 l0, uint256 l1) = (1_000 ether, 500 ether);
        if (amm.token0() == address(a)) amm.addLiquidity(l0, l1);
        else amm.addLiquidity(l1, l0);
        vm.stopPrank();
    }

    function _r(address t) internal view returns (uint256) {
        return t == amm.token0() ? amm.reserve0() : amm.reserve1();
    }

    function test_SwapMath() public {
        uint256 amountIn = 10 ether;
        uint256 expected = amountIn * 997 * 500 ether / (1_000 ether * 1000 + amountIn * 997);
        assertEq(amm.getAmountOut(address(a), amountIn), expected);
        a.mint(trader, amountIn);
        vm.startPrank(trader);
        a.approve(address(amm), amountIn);
        uint256 out = amm.swapExactIn(address(a), amountIn, expected, trader);
        vm.stopPrank();
        assertEq(out, expected);
        assertEq(b.balanceOf(trader), expected);
        assertEq(_r(address(a)), 1_010 ether);
        assertEq(_r(address(b)), 500 ether - expected);
        assertEq(a.balanceOf(address(amm)), _r(address(a)));
        assertEq(b.balanceOf(address(amm)), _r(address(b)));
    }

    function test_KNeverDecreases(uint256 amountIn, bool aToB) public {
        amountIn = bound(amountIn, 1e6, 1_000_000 ether);
        (TestToken tin,) = aToB ? (a, b) : (b, a);
        uint256 k0 = amm.reserve0() * amm.reserve1();
        tin.mint(trader, amountIn);
        vm.startPrank(trader);
        tin.approve(address(amm), amountIn);
        try amm.swapExactIn(address(tin), amountIn, 0, trader) {} catch {}
        vm.stopPrank();
        assertGe(amm.reserve0() * amm.reserve1(), k0);
    }

    function test_MinOut() public {
        uint256 q = amm.getAmountOut(address(a), 1 ether);
        a.mint(trader, 1 ether);
        vm.startPrank(trader);
        a.approve(address(amm), 1 ether);
        vm.expectRevert(abi.encodeWithSelector(MiniAMM.InsufficientOutput.selector, q, q + 1));
        amm.swapExactIn(address(a), 1 ether, q + 1, trader);
        vm.stopPrank();
    }

    function test_InvalidToken() public {
        vm.expectRevert(MiniAMM.InvalidToken.selector);
        amm.swapExactIn(address(0x1234), 1, 0, trader);
    }

    function test_AddLiquidity_Proportional() public {
        a.mint(lp, 100 ether);
        b.mint(lp, 100 ether);
        uint256 ra = _r(address(a));
        uint256 rb = _r(address(b));
        vm.prank(lp);
        // offer 100/100 at a 2:1 pool: only 100 A + 50 B is taken
        (uint256 x0, uint256 x1,) = amm.addLiquidity(100 ether, 100 ether);
        (uint256 inA, uint256 inB) = amm.token0() == address(a) ? (x0, x1) : (x1, x0);
        if (amm.token0() == address(a)) {
            assertEq(inA, 100 ether);
            assertEq(inB, 50 ether);
        } else {
            // token0 = b: 100 b-desired → needs 200 a > 100, so takes 100 a and 50 b
            assertEq(inA, 100 ether);
            assertEq(inB, 50 ether);
        }
        assertEq(_r(address(a)), ra + inA);
        assertEq(_r(address(b)), rb + inB);
    }

    function test_FaucetCap() public {
        uint256 cap = a.MAX_MINT_PER_CALL();
        a.mint(trader, cap);
        vm.expectRevert(abi.encodeWithSelector(TestToken.MintCapExceeded.selector, cap + 1, cap));
        a.mint(trader, cap + 1);
    }
}
