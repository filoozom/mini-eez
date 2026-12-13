// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import "forge-std/Test.sol";
import {ZiskVerifier} from "../src/ZiskVerifier.sol";

contract GasTest is Test {
    function test_verify_gas() public {
        string memory j = vm.readFile("fixture.json");
        bytes32 vk = vm.parseJsonBytes32(j, ".programVK");
        bytes32 root = vm.parseJsonBytes32(j, ".rootCVadcopFinal");
        bytes memory pv = vm.parseJsonBytes(j, ".publicValues");
        bytes memory proof = vm.parseJsonBytes(j, ".proofBytes");
        ZiskVerifier v = new ZiskVerifier();
        assertEq(v.getRootCVadcopFinal(), root);
        emit log_named_uint("runtime code size (bytes)", address(v).code.length);
        uint256 g0 = gasleft();
        v.verifySnarkProof(vk, root, pv, proof);
        uint256 used = g0 - gasleft();
        emit log_named_uint("verifySnarkProof execution gas (excl. tx base+calldata)", used);
        uint256 cd = 0;
        bytes memory full = abi.encodeCall(ZiskVerifier.verifySnarkProof, (vk, root, pv, proof));
        for (uint i = 0; i < full.length; i++) cd += full[i] == 0 ? 4 : 16;
        emit log_named_uint("calldata bytes", full.length);
        emit log_named_uint("calldata gas (EIP-2028)", cd);
        // tamper: flip a public value byte -> must revert
        pv[40] = bytes1(uint8(pv[40]) ^ 1);
        vm.expectRevert();
        v.verifySnarkProof(vk, root, pv, proof);
    }
}
