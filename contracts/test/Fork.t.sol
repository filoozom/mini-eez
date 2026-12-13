// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {Test} from "forge-std/Test.sol";
import {console2} from "forge-std/console2.sol";
import {EEZ} from "eez/EEZ.sol";
import {CrossChainProxy} from "eez/base/CrossChainProxy.sol";

import {FlowsBase} from "./Flows.t.sol";

/// @dev Live Chiado devnet registry (SPEC §2).
address constant LIVE_EEZ = 0x3B1d212f8f352c2D9334733aa31cF7546F15C239;
bytes32 constant EIP1967_IMPL_SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;

/// @notice Every flow of `FlowsBase` re-run on a Chiado fork against the LIVE devnet EEZ registry, with a
///         freshly registered rollup (Rollup manager + ECDSAProofSystem deployed in the fork).
/// @dev Opt-in: `MINI_FORK=1 forge test --match-contract Fork` (optionally `CHIADO_RPC=<url>`).
contract FlowsForkTest is FlowsBase {
    function _setUpEEZ() internal override {
        if (!vm.envOr("MINI_FORK", false)) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(vm.envOr("CHIADO_RPC", string("https://rpc.chiadochain.net")));
        eez = EEZ(LIVE_EEZ);
    }

    function setUp() public override {
        if (!vm.envOr("MINI_FORK", false)) {
            vm.skip(true);
            return;
        }
        super.setUp();
        console2.log("fork block", block.number, "fresh rollup id", rid);
    }
}

/// @notice Compares the live registry with the local checkout of eez-core-protocol.
contract ForkCompatTest is Test {
    EEZ internal live = EEZ(LIVE_EEZ);

    function setUp() public {
        if (!vm.envOr("MINI_FORK", false)) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(vm.envOr("CHIADO_RPC", string("https://rpc.chiadochain.net")));
    }

    /// @notice FINDING: the live `PROXY_INIT_CODE_HASH` differs from `keccak(type(CrossChainProxy).creationCode)`
    ///         of ANY local compile, because the creation code embeds the CBOR metadata hash (source text +
    ///         paths). The proxy CODE itself is identical. Off-chain code (mini-codec) must therefore take the
    ///         init-code hash from the chain (`PROXY_INIT_CODE_HASH()`, recorded in deployments.json), never
    ///         recompute it from a local build.
    function test_ProxyCodeMatchesLocal_ModuloMetadata() public {
        bytes32 liveHash = live.PROXY_INIT_CODE_HASH();
        bytes32 localHash = keccak256(type(CrossChainProxy).creationCode);
        console2.log("live PROXY_INIT_CODE_HASH");
        console2.logBytes32(liveHash);
        console2.log("local keccak(CrossChainProxy.creationCode) (differs: metadata only)");
        console2.logBytes32(localHash);

        // Live proxy runtime vs a proxy deployed by a local EEZ, masking the EEZ immutable and the metadata.
        address liveProxy = live.getOrCreateCrossChainProxy(address(0xC0FFEE), 1);
        EEZ local = new EEZ(live.RECOVERY_ADDRESS());
        address localProxy = local.getOrCreateCrossChainProxy(address(0xC0FFEE), 1);
        bytes memory a = _replaceAddr(_stripMetadata(liveProxy.code), address(live), address(0));
        bytes memory b = _replaceAddr(_stripMetadata(localProxy.code), address(local), address(0));
        assertEq(keccak256(a), keccak256(b), "CrossChainProxy runtime code differs from local checkout");
        assertEq(liveProxy, live.computeCrossChainProxyAddress(address(0xC0FFEE), 1));
    }

    /// @notice Informational: is the live implementation the local HEAD? (It is not: the devnet runs
    ///         eez-core-protocol commit bd8e195 / aafc9f6 — byte-identical modulo metadata — which differs from
    ///         HEAD only in ETH-value accounting (`_entryEtherDelta` → `_entryTotalAvailableEther`,
    ///         new `InsufficientEntryBalance`). Same selectors, structs, hashing and events; eez-mini moves
    ///         no ETH, so every flow behaves identically — see FlowsForkTest.)
    function test_ImplementationVsLocalHead_Informational() public {
        address impl = address(uint160(uint256(vm.load(LIVE_EEZ, EIP1967_IMPL_SLOT))));
        console2.log("live implementation", impl);
        EEZ local = new EEZ(live.RECOVERY_ADDRESS());
        bytes memory a = _stripMetadata(impl.code);
        bytes memory b = _stripMetadata(address(local).code);
        console2.log("live runtime len (no metadata)", a.length);
        console2.log("local HEAD runtime len (no metadata)", b.length);
        console2.log("identical:", keccak256(a) == keccak256(b));
    }

    function _replaceAddr(bytes memory code, address from, address to) internal pure returns (bytes memory) {
        bytes20 f = bytes20(from);
        bytes20 t = bytes20(to);
        for (uint256 i = 0; i + 20 <= code.length; i++) {
            bool hit = true;
            for (uint256 k = 0; k < 20; k++) {
                if (code[i + k] != f[k]) {
                    hit = false;
                    break;
                }
            }
            if (hit) {
                for (uint256 k = 0; k < 20; k++) {
                    code[i + k] = t[k];
                }
            }
        }
        return code;
    }

    function _stripMetadata(bytes memory code) internal pure returns (bytes memory out) {
        uint256 n = code.length;
        uint256 metaLen = (uint256(uint8(code[n - 2])) << 8) | uint256(uint8(code[n - 1]));
        uint256 keep = n - metaLen - 2;
        out = new bytes(keep);
        for (uint256 i = 0; i < keep; i++) {
            out[i] = code[i];
        }
    }
}
