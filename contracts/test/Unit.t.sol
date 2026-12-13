// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {Test} from "forge-std/Test.sol";
import {MiniAMM} from "../src/MiniAMM.sol";
import {TestToken} from "../src/TestToken.sol";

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
