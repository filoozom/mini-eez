// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {MiniScriptBase} from "./Deploy.s.sol";
import {MiniGateway, MiniPayments} from "../src/MiniPayments.sol";

/// @notice Adds a separate spending router without changing the existing gateway or rollup.
contract DeployPayments is MiniScriptBase {
    function run() external {
        string memory json = vm.readFile(_file());
        require(!vm.keyExistsJson(json, ".payments"), "already deployed");
        MiniGateway gateway = MiniGateway(vm.parseJsonAddress(json, ".gateway"));
        require(block.chainid == vm.parseJsonUint(json, ".chainId"), "chain");
        require(
            address(gateway.eez()) == vm.parseJsonAddress(json, ".eez")
                && gateway.rid() == vm.parseJsonUint(json, ".rollupId")
                && gateway.proofSystem() == vm.parseJsonAddress(json, ".proofSystem")
                && address(gateway.tokenA()) == vm.parseJsonAddress(json, ".tokenA")
                && gateway.tokenB() == vm.parseJsonAddress(json, ".tokenB"),
            "registration"
        );
        vm.startBroadcast();
        MiniPayments payments = new MiniPayments(gateway);
        vm.stopBroadcast();
        require(address(payments.ledger()) == vm.parseJsonAddress(json, ".ledgerProxy"), "ledger");
        vm.serializeJson("payments", json);
        vm.serializeAddress("payments", "payments", address(payments));
        vm.writeJson(vm.serializeBytes32("payments", "accountInitCodeHash", payments.accountInitCodeHash()), _file());
    }
}
