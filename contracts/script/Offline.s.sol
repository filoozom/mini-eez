// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {Script} from "forge-std/Script.sol";
import {DeployApp, RegisterAndInit} from "./Deploy.s.sol";
import {LocalRegistry} from "./LocalRegistry.s.sol";

/// Execute both deployment phases in Forge's own EVM. Run without --broadcast.
contract Offline is Script {
    function run() external {
        vm.chainId(10200);
        vm.roll(1);
        address registry = new LocalRegistry().run();
        vm.setEnv("EEZ", vm.toString(registry));
        vm.setEnv("PROOF_SIGNER", vm.toString(vm.addr(2)));
        vm.setEnv("VKEY", vm.toString(keccak256("eez-mini/offline")));
        vm.setEnv("DEMO_OWNER", vm.toString(vm.addr(3)));
        string memory path = "deployments/offline.json";
        vm.setEnv("DEPLOYMENTS_FILE", path);
        new DeployApp().run();
        address vault = vm.parseJsonAddress(vm.readFile(path), ".vault");
        vm.setEnv("INITIAL_ROOT", vm.toString(keccak256(abi.encodePacked(uint8(2), vault, bytes32(0)))));
        new RegisterAndInit().run();
        vm.deal(vm.addr(1), 100 ether);
        vm.deal(vm.addr(3), 100 ether);
        vm.deal(vm.addr(4), 100 ether);
        vm.dumpState("deployments/offline-state.json");
    }
}
