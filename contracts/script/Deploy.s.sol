// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {Script, console} from "forge-std/Script.sol";
import {Rollup} from "eez/rollupContract/Rollup.sol";
import {ECDSAProofSystem} from "eez/proofSystems/ECDSAProofSystem.sol";

import {MiniVault} from "../src/MiniVault.sol";
import {MiniAMM} from "../src/MiniAMM.sol";
import {TestToken} from "../src/TestToken.sol";
import {L1Demo} from "../src/L1Demo.sol";
import {MiniModules} from "../src/interfaces/IMiniModules.sol";
import {MiniDeployLib} from "./MiniDeployLib.sol";

interface IEEZRegistryView {
    function PROXY_INIT_CODE_HASH() external view returns (bytes32);
    function computeCrossChainProxyAddress(address originalAddress, uint64 originalRollupId)
        external
        view
        returns (address);
    function registerRollup(address rollupContract, bytes32 initialRoot) external returns (uint64);
    function rollups(uint64 rollupId) external view returns (address rollupContract, bytes32 root, uint256 etherBalance);
}

/// @notice Shared env + deployments.json plumbing for the two deployment phases.
abstract contract MiniScriptBase is Script {
    address internal constant DEVNET_EEZ = 0x3B1d212f8f352c2D9334733aa31cF7546F15C239;
    bytes32 internal constant ADMIN_SLOT = bytes32(uint256(keccak256("eip1967.proxy.admin")) - 1);
    bytes32 internal constant IMPL_SLOT = bytes32(uint256(keccak256("eip1967.proxy.implementation")) - 1);

    function _file() internal view returns (string memory) {
        return vm.envOr("DEPLOYMENTS_FILE", string("deployments/deployments.json"));
    }

    function _broadcaster() internal returns (address b) {
        (, b,) = vm.readCallers();
    }
}

/// @notice PHASE 1 — deploy everything that does not depend on the rollup id or the genesis root:
///         MiniVault (uninitialised), 2× TestToken, MiniAMM (+ seeded liquidity), L1Demo,
///         ECDSAProofSystem, Rollup manager (behind a TransparentUpgradeableProxy, initialised).
///         Writes deployments.json with `"phase": "deployed"` and `rollupId = 0`.
///
/// Env (all optional unless marked):
///   PROOF_SIGNER   (required) address whose ECDSA signatures the proof system accepts
///   VKEY           (required) nonzero bytes32 verification key registered for the proof system
///   EEZ            registry proxy                  (default: Chiado devnet 0x3b1d…c239)
///   ROLLUP_OWNER   owner of Rollup manager + proof system (default: broadcaster — must broadcast phase 2)
///   ROLLUP_UPGRADE_OWNER  ProxyAdmin owner of the manager (default: ROLLUP_OWNER)
///   DEMO_OWNER     owner of L1Demo                 (default: broadcaster)
///   LIQ_A, LIQ_B   seed liquidity in wei            (default: 100000 ether each; ≤ 1e24 each)
///   DEPLOYMENTS_FILE output path under ./deployments (default: deployments/deployments.json)
contract DeployApp is MiniScriptBase {
    function run() external {
        address eez = vm.envOr("EEZ", DEVNET_EEZ);
        address signer = vm.envAddress("PROOF_SIGNER");
        bytes32 vkey = vm.envBytes32("VKEY");
        require(signer != address(0) && vkey != bytes32(0), "PROOF_SIGNER / VKEY required");
        require(eez.code.length != 0, "EEZ has no code on this chain");

        vm.startBroadcast();
        address deployer = _broadcaster();
        address rollupOwner = vm.envOr("ROLLUP_OWNER", deployer);
        address upgradeOwner = vm.envOr("ROLLUP_UPGRADE_OWNER", rollupOwner);
        address demoOwner = vm.envOr("DEMO_OWNER", deployer);
        uint256 liqA = vm.envOr("LIQ_A", uint256(100_000 ether));
        uint256 liqB = vm.envOr("LIQ_B", uint256(100_000 ether));

        MiniDeployLib.App memory app = MiniDeployLib.deployApp(deployer, demoOwner, liqA, liqB);
        (Rollup manager, ECDSAProofSystem ps) =
            MiniDeployLib.deployRollupStack(eez, rollupOwner, upgradeOwner, signer, vkey);
        vm.stopBroadcast();

        string memory o = "phase1";
        vm.serializeString(o, "phase", "deployed");
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeAddress(o, "eez", eez);
        vm.serializeBytes32(o, "proxyInitCodeHash", IEEZRegistryView(eez).PROXY_INIT_CODE_HASH());
        vm.serializeAddress(o, "deployer", deployer);
        vm.serializeAddress(o, "vault", address(app.vault));
        vm.serializeAddress(o, "tokenA", address(app.tokenA));
        vm.serializeAddress(o, "tokenB", address(app.tokenB));
        vm.serializeAddress(o, "amm", address(app.amm));
        vm.serializeAddress(o, "l1Demo", address(app.demo));
        vm.serializeAddress(o, "demoOwner", demoOwner);
        vm.serializeAddress(o, "proofSystem", address(ps));
        vm.serializeAddress(o, "proofSigner", signer);
        vm.serializeBytes32(o, "vkey", vkey);
        vm.serializeAddress(o, "rollupManager", address(manager));
        vm.serializeAddress(o, "rollupManagerImplementation", _slotAddr(address(manager), IMPL_SLOT));
        vm.serializeAddress(o, "rollupManagerProxyAdmin", _slotAddr(address(manager), ADMIN_SLOT));
        vm.serializeAddress(o, "rollupOwner", rollupOwner);
        vm.serializeAddress(o, "bridgeModule", MiniModules.BRIDGE);
        vm.serializeAddress(o, "ledgerModule", MiniModules.LEDGER);
        vm.serializeUint(o, "rollupId", 0);
        vm.serializeUint(o, "registrationBlock", 0);
        string memory json = vm.serializeBytes32(o, "initialRoot", bytes32(0));
        vm.writeJson(json, _file());

        console.log("VAULT (commit this address into the L2 genesis config.vault_l1):", address(app.vault));
        console.log("ROLLUP_MANAGER", address(manager));
        console.log("wrote", _file());
    }

    function _slotAddr(address a, bytes32 slot) internal view returns (address) {
        return address(uint160(uint256(vm.load(a, slot))));
    }
}

/// @notice PHASE 2 — after the operator computed the genesis root (which commits to the vault address
///         written by phase 1): `registerRollup(manager, INITIAL_ROOT)`, then `vault.initialize(eez, rid)`.
///         Broadcast as the Rollup owner, who must also be the vault's initializer (phase-1 deployer).
///         Completes deployments.json (`"phase": "registered"`, rollupId, registrationBlock, initialRoot,
///         bridgeProxy, ledgerProxy).
///
/// Env: INITIAL_ROOT (required, bytes32), DEPLOYMENTS_FILE (default deployments/deployments.json).
contract RegisterAndInit is MiniScriptBase {
    function run() external returns (uint64 rollupId) {
        bytes32 initialRoot = vm.envBytes32("INITIAL_ROOT");
        string memory json = vm.readFile(_file());
        address eez = vm.parseJsonAddress(json, ".eez");
        address manager = vm.parseJsonAddress(json, ".rollupManager");
        MiniVault vault = MiniVault(vm.parseJsonAddress(json, ".vault"));
        require(vm.parseJsonUint(json, ".rollupId") == 0, "already registered per deployments.json");
        require(Rollup(manager).EEZContract() == eez, "manager bound to another registry");
        require(Rollup(manager).rollupId() == 0, "manager already registered");
        require(vault.eez() == address(0), "vault already initialised");

        vm.startBroadcast();
        address sender = _broadcaster();
        require(sender == Rollup(manager).owner(), "broadcast as the Rollup owner");
        require(sender == vault.initializer(), "broadcast as the vault initializer (phase-1 deployer)");
        // Lower bound of the inclusion block (simulation block); exact block: see broadcast receipts.
        uint256 registrationBlock = block.number;
        rollupId = IEEZRegistryView(eez).registerRollup(manager, initialRoot);
        vault.initialize(eez, rollupId);
        vm.stopBroadcast();

        (, bytes32 root,) = IEEZRegistryView(eez).rollups(rollupId);
        require(root == initialRoot, "root not stored");

        string memory o = "phase2";
        vm.serializeJson(o, json); // carry over phase-1 fields
        vm.serializeString(o, "phase", "registered");
        vm.serializeUint(o, "rollupId", rollupId);
        vm.serializeUint(o, "registrationBlock", registrationBlock);
        vm.serializeAddress(o, "bridgeProxy", vault.bridgeProxy());
        vm.serializeAddress(
            o, "ledgerProxy", IEEZRegistryView(eez).computeCrossChainProxyAddress(MiniModules.LEDGER, rollupId)
        );
        string memory out = vm.serializeBytes32(o, "initialRoot", initialRoot);
        vm.writeJson(out, _file());

        console.log("ROLLUP_ID", uint256(rollupId));
        console.log("wrote", _file());
    }
}
