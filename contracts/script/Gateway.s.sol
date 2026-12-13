// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {MiniScriptBase} from "./Deploy.s.sol";
import {MiniGateway, MiniVault, TestToken, MiniAMM} from "../src/MiniGateway.sol";

/// Optional final step after registration. Does not change the owner or the original demo.
contract DeployGateway is MiniScriptBase {
    function run() external {
        string memory json = vm.readFile(_file());
        require(!vm.keyExistsJson(json, ".gateway"), "already deployed");
        MiniVault vault = MiniVault(vm.parseJsonAddress(json, ".vault"));
        MiniAMM pool = MiniAMM(vm.parseJsonAddress(json, ".amm"));
        TestToken a = TestToken(vm.parseJsonAddress(json, ".tokenA"));
        address b = vm.parseJsonAddress(json, ".tokenB");
        address system = vm.parseJsonAddress(json, ".proofSystem");
        require(block.chainid == vm.parseJsonUint(json, ".chainId"), "chain");
        require(
            vault.eez() == vm.parseJsonAddress(json, ".eez") && vault.rollupId() == vm.parseJsonUint(json, ".rollupId"),
            "registration"
        );
        vm.startBroadcast();
        MiniGateway gateway = new MiniGateway(vault, pool, a, b, system);
        vm.stopBroadcast();
        vm.serializeJson("gateway", json);
        vm.writeJson(vm.serializeAddress("gateway", "gateway", address(gateway)), _file());
    }
}
