// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {MiniScriptBase} from "./Deploy.s.sol";
import {MiniAccounts, IBuilderGateway} from "../src/MiniAccounts.sol";

/// @notice Add the reusable account factory to a local deployment.
contract DeployAccounts is MiniScriptBase {
    function run() external {
        string memory json = vm.readFile(_file());
        require(!vm.keyExistsJson(json, ".accounts"), "already deployed");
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
        MiniAccounts accounts = new MiniAccounts(gateway);
        vm.stopBroadcast();
        require(address(accounts.ledger()) == vm.parseJsonAddress(json, ".ledgerProxy"), "ledger");
        vm.serializeJson("accounts", json);
        vm.serializeAddress("accounts", "accounts", address(accounts));
        vm.writeJson(
            vm.serializeBytes32("accounts", "persistentAccountInitCodeHash", accounts.persistentAccountInitCodeHash()),
            _file()
        );
    }
}
