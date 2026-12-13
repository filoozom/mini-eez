// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

/// @notice Fixed L2 addresses of the eez-mini native modules (SPEC §6).
library MiniModules {
    address internal constant BRIDGE = address(0xE0001);
    address internal constant LEDGER = address(0xE0002);
}

/// @notice L2 BRIDGE module, called from L1 through its EEZ CrossChainProxy (source must be the vault).
interface IMiniBridge {
    function mint(address token, address to, uint256 amount) external returns (bool);
    function burn(address token, address from, uint256 amount) external returns (bool);
}

/// @notice L2 LEDGER module, called from L1 through its EEZ CrossChainProxy.
/// @dev `balanceOf` is deliberately NOT declared `view`: SPEC §6 delivers it as a normal
///      (non-static) cross-chain call, i.e. a deferred `ExecutionEntry`. A `view` declaration would
///      make Solidity emit STATICCALL, which the proxy routes to `staticCrossChainCall` and which
///      would need a `StaticExecutionEntry` instead — eez-mini v1 does not produce those.
interface IMiniLedger {
    function transfer(address token, address to, uint256 amount) external returns (bool);
    function balanceOf(address token, address owner) external returns (uint256);
}

/// @notice The subset of the EEZ registry the eez-mini L1 contracts use.
interface IEEZProxyFactory {
    function computeCrossChainProxyAddress(address originalAddress, uint64 originalRollupId)
        external
        view
        returns (address);
    function getOrCreateCrossChainProxy(address originalAddress, uint64 originalRollupId) external returns (address);
}
