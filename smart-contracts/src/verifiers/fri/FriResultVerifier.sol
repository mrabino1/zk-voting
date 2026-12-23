// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {FriVerifier} from "./FriVerifier.sol";
import {FriVerifyingKeys as K} from "./FriVerifyingKeys.sol";

/// @title FriResultVerifier
/// @notice `FriVerifier` with the verifying key for the claim of an election's result (`postResult`) in `ZkVotingRollupV2`.
contract FriResultVerifier is FriVerifier {
    function _circuitDigest() internal pure override returns (bytes32) {
        return K.RESULT_CIRCUIT_DIGEST;
    }

    function _sigmasCap() internal pure override returns (bytes memory) {
        return K.RESULT_SIGMAS_CAP;
    }
}
