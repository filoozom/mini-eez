// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {MiniScriptBase} from "./Deploy.s.sol";
import {MiniFunctions, IBuilderGateway} from "../src/MiniFunctions.sol";

/// @notice Add the function factory to a local deployment.
contract DeployFunctions is MiniScriptBase {
    function run() external {
        string memory json = vm.readFile(_file());
        require(!vm.keyExistsJson(json, ".functions"), "already deployed");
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
        MiniFunctions functions = new MiniFunctions(gateway);
        vm.stopBroadcast();
        require(address(functions.ledger()) == vm.parseJsonAddress(json, ".ledgerProxy"), "ledger");
        vm.serializeJson("functions", json);
        vm.serializeAddress("functions", "functions", address(functions));
        vm.writeJson(
            vm.serializeBytes32("functions", "functionAccountInitCodeHash", functions.functionAccountInitCodeHash()),
            _file()
        );
    }
}
