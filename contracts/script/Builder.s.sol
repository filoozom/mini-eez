// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {MiniScriptBase} from "./Deploy.s.sol";
import {MiniBuilder, IBuilderGateway} from "../src/MiniBuilder.sol";

/// @notice Add the transaction builder to a local deployment.
contract DeployBuilder is MiniScriptBase {
    function run() external {
        string memory json = vm.readFile(_file());
        require(!vm.keyExistsJson(json, ".builder"), "already deployed");
        IBuilderGateway gateway = IBuilderGateway(vm.parseJsonAddress(json, ".gateway"));
        require(block.chainid == vm.parseJsonUint(json, ".chainId"), "chain");
        require(
            address(gateway.eez()) == vm.parseJsonAddress(json, ".eez")
                && gateway.rid() == vm.parseJsonUint(json, ".rollupId")
                && gateway.proofSystem() == vm.parseJsonAddress(json, ".proofSystem")
                && address(gateway.vault()) == vm.parseJsonAddress(json, ".vault"),
            "registration"
        );
        vm.startBroadcast();
        MiniBuilder builder = new MiniBuilder(gateway);
        vm.stopBroadcast();
        require(address(builder.ledger()) == vm.parseJsonAddress(json, ".ledgerProxy"), "ledger");
        vm.serializeJson("builder", json);
        vm.serializeAddress("builder", "builder", address(builder));
        vm.writeJson(vm.serializeBytes32("builder", "programInitCodeHash", builder.programInitCodeHash()), _file());
    }
}
