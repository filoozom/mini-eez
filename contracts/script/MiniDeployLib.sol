// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {TransparentUpgradeableProxy} from "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";
import {Rollup} from "eez/rollupContract/Rollup.sol";
import {ECDSAProofSystem} from "eez/proofSystems/ECDSAProofSystem.sol";

import {MiniVault} from "../src/MiniVault.sol";
import {MiniAMM} from "../src/MiniAMM.sol";
import {TestToken} from "../src/TestToken.sol";
import {L1Demo} from "../src/L1Demo.sol";

/// @notice Deployment steps shared by the forge scripts and the tests (so tests exercise the exact
///         same code path as the operator scripts).
library MiniDeployLib {
    struct App {
        MiniVault vault;
        TestToken tokenA;
        TestToken tokenB;
        MiniAMM amm;
        L1Demo demo;
    }

    /// @notice Phase-1 app deployment. `deployer` must be the account executing the creations
    ///         (the broadcaster / pranked sender): it becomes the vault's initializer and seeds the
    ///         AMM with `liqA`/`liqB` freshly minted from the faucet (each ≤ 1,000,000 ether).
    function deployApp(
        address deployer,
        address demoOwner,
        uint256 liqA,
        uint256 liqB
    )
        internal
        returns (App memory app)
    {
        app.vault = new MiniVault(deployer);
        app.tokenA = new TestToken("Mini Token A", "MTA");
        app.tokenB = new TestToken("Mini Token B", "MTB");
        app.amm = new MiniAMM(address(app.tokenA), address(app.tokenB));
        app.demo = new L1Demo(app.vault, app.amm, demoOwner);

        app.tokenA.mint(deployer, liqA);
        app.tokenB.mint(deployer, liqB);
        app.tokenA.approve(address(app.amm), liqA);
        app.tokenB.approve(address(app.amm), liqB);
        (uint256 l0, uint256 l1) = app.amm.token0() == address(app.tokenA) ? (liqA, liqB) : (liqB, liqA);
        app.amm.addLiquidity(l0, l1);
    }

    /// @notice ECDSAProofSystem + reference `Rollup` manager behind a TransparentUpgradeableProxy,
    ///         initialised with threshold 1 and that single proof system — the same shape as
    ///         `eez-core-protocol/deployment/Deploy.s.sol:DeployL1`, minus deploying EEZ itself.
    function deployRollupStack(
        address eez,
        address rollupOwner,
        address rollupUpgradeOwner,
        address proofSigner,
        bytes32 vkey
    )
        internal
        returns (Rollup rollup, ECDSAProofSystem proofSystem)
    {
        require(eez.code.length != 0, "EEZ has no code");
        require(vkey != bytes32(0), "zero vkey");
        proofSystem = new ECDSAProofSystem(rollupOwner, proofSigner);
        address[] memory systems = new address[](1);
        systems[0] = address(proofSystem);
        bytes32[] memory keys = new bytes32[](1);
        keys[0] = vkey;
        Rollup implementation = new Rollup(eez);
        bytes memory init = abi.encodeCall(Rollup.initialize, (rollupOwner, 1, systems, keys));
        rollup = Rollup(address(new TransparentUpgradeableProxy(address(implementation), rollupUpgradeOwner, init)));
    }
}
