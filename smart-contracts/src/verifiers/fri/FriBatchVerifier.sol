// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {FriVerifier} from "./FriVerifier.sol";
import {FriVerifyingKeys as K} from "./FriVerifyingKeys.sol";

/// @title FriBatchVerifier
/// @notice `FriVerifier` with the verifying key for the batch commitment (`commitBatch`) in `ZkVotingRollupV2`.
contract FriBatchVerifier is FriVerifier {
    function _circuitDigest() internal pure override returns (bytes32) {
        return K.BATCH_CIRCUIT_DIGEST;
    }

    function _sigmasCap() internal pure override returns (bytes memory) {
        return K.BATCH_SIGMAS_CAP;
    }
}
