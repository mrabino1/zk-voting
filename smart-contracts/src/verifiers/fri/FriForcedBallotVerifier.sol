// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {FriVerifier} from "./FriVerifier.sol";
import {FriBatchVerifierConstants as K} from "./FriBatchVerifierConstants.sol";

/// @title FriForcedBallotVerifier
/// @notice Checks a forced ballot's voter proof on L1 (docs/proposals/ROLLUP-V2.md §5):
///         `FriVerifier` with the verifying key of the forced-ballot last layer
///         (voting_node/prover/src/forced.rs). Its public value is the claim
///         `ForcedBallotClaim.claim` computes from the ballot's public fields and the deployment.
contract FriForcedBallotVerifier is FriVerifier {
    function _circuitDigest() internal pure override returns (bytes32) {
        return K.FORCED_CIRCUIT_DIGEST;
    }

    function _sigmasCap() internal pure override returns (bytes memory) {
        return K.FORCED_SIGMAS_CAP;
    }
}
