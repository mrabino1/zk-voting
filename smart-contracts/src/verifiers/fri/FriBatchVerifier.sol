// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {FriVerifier} from "./FriVerifier.sol";
import {FriBatchVerifierConstants as K} from "./FriBatchVerifierConstants.sol";

/// @title FriBatchVerifier
/// @notice `ZkVotingRollup`'s batch verifier: `FriVerifier` with the verifying key of the batch
///         pipeline's last layer (voting_node/prover/src/pipeline.rs, default shape). Its public
///         value is the batch commitment.
contract FriBatchVerifier is FriVerifier {
    function _circuitDigest() internal pure override returns (bytes32) {
        return K.BATCH_CIRCUIT_DIGEST;
    }

    function _sigmasCap() internal pure override returns (bytes memory) {
        return K.BATCH_SIGMAS_CAP;
    }
}
