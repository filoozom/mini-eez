// Frozen inputs for verifying the original single-use deployments.
import {liveExample} from './dist/solidity.mjs'
export {liveExample}
export const examples={
  check:`function executeCrossChain() {
  uint256 held = l2.balanceOf(A, walletProxy);
  if (held < ONE) {
    uint256 extra = l2.balanceOf(A, browser);
    require(extra >= ONE - held, "Need one A in total");
  }
}`,
  send:`function executeCrossChain() {
  l1.mint(A, ONE);
  l1.deposit(A, ONE);

  uint256 n = l2.balanceOf(A, msg.sender);
  require(l2.transfer(A, browser, n));
}`,
  proxy:`function executeCrossChain() {
  l1.mint(A, ONE);
  l1.deposit(A, ONE);

  uint256 n = l2.balanceOf(A, msg.sender);
  require(l2.transfer(A, walletProxy, n));
}`,
  split:`function executeCrossChain() {
  l1.mint(A, 2 * ONE);
  l1.deposit(A, 2 * ONE);

  uint256 n = l2.balanceOf(A, msg.sender);
  l2.transfer(A, browser, n / 2);
  l2.transfer(A, walletProxy, n - n / 2);
  require(l2.balanceOf(A, msg.sender) == 0);
}`,
  withdraw:`function executeCrossChain() {
  l1.mint(B, ONE);
  l1.deposit(B, ONE);

  uint256 n = l2.balanceOf(B, msg.sender);
  require(n == ONE, "Expected one B");
  l1.withdraw(B, n);
  require(l2.balanceOf(B, msg.sender) == 0);
}`
}
