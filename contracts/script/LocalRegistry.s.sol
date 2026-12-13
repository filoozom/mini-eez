// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {Script, console} from "forge-std/Script.sol";
import {EEZ} from "eez/EEZ.sol";
import {EEZProxy} from "eez/proxy/EEZProxy.sol";

/// Local Anvil fixture. The app deployment and registration scripts remain identical to the fork.
contract LocalRegistry is Script {
    function run() external returns (address) {
        vm.startBroadcast();
        (, address admin,) = vm.readCallers();
        EEZ implementation = new EEZ(admin);
        EEZProxy registry = new EEZProxy(address(implementation), admin);
        vm.stopBroadcast();
        console.log("LOCAL_REGISTRY", address(registry));
        return address(registry);
    }
}
