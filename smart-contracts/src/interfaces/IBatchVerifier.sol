// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

/// @notice Validity-proof verifier with one public value below 2^253: for batches, the batch
///         commitment computed by `ZkVotingRollup.commitBatch`; for forced ballots, the claim
///         `ForcedBallotClaim.claim` computes.
interface IBatchVerifier {
    /// @param proof The prover's last-layer proof (`FriVerifier`: `KeccakWrapCircuit::encode`).
    function verifyProof(bytes calldata proof, uint256 commitment) external view returns (bool);

    /// @notice True for a verifier that accepts proofs it did not check.
    function isMock() external view returns (bool);
}
