// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

import {IProofSystem} from "eez/interfaces/IProofSystem.sol";

/// @notice Dummy L1 target for the vector generator's L2→L1 calls.
contract Echo {
    uint256 public count;

    /// Returns `abi.encode(b)` (non-empty return data, length > 32 for long inputs).
    function echo(bytes calldata b) external returns (bytes memory) {
        count++;
        return b;
    }

    /// Returns nothing (empty return data).
    function ping() external {
        count++;
    }

    /// Returns `abi.encode(a + b)`.
    function add(uint256 a, uint256 b) external returns (uint256) {
        count++;
        return a + b;
    }
}

/// @notice "Recording" proof system: `verify` is `view` (STATICCALL), so it cannot store or log.
///         Instead it reverts with the publicInputsHash it was given; EEZ propagates verifier
///         reverts verbatim, so a dry-run post surfaces exactly what EEZ feeds the prover.
contract RecordingProofSystem is IProofSystem {
    error PublicInputsHash(bytes32 publicInputsHash);

    function verify(bytes calldata, bytes32 publicInputsHash) external pure returns (bool) {
        revert PublicInputsHash(publicInputsHash);
    }
}
