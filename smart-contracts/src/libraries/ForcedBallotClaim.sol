// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

/// @title ForcedBallotClaim
/// @notice The public value a forced ballot's proof is checked against
///         (`FriForcedBallotVerifier`, voting_node/prover/src/forced.rs `forced_claim`):
///
///           sha256(chainId(8) rollup(20) electionId(4) eligibleRoot(32) nullifier(32)
///                  commitment(32) electionKey(32)) with the top three bits cleared
///
///         The circuit checks the voter proof's domain is Poseidon(chainId, rollup), so a claim
///         built from `block.chainid` and the rollup's own address only accepts ballots proved
///         for this deployment. Digests are Goldilocks digests (four big-endian 8-byte
///         elements); the nullifier is eight big-endian 32-bit limbs.
library ForcedBallotClaim {
    uint256 internal constant MASK = (1 << 253) - 1;

    struct Claim {
        uint32 electionId;
        bytes32 eligibleRoot;
        bytes32 nullifier;
        bytes32 commitment;
        bytes32 electionKey;
    }

    function claim(uint256 chainId, address rollup, Claim memory c) internal pure returns (uint256) {
        bytes memory m = abi.encodePacked(
            uint64(chainId), rollup, c.electionId, c.eligibleRoot, c.nullifier, c.commitment, c.electionKey
        );
        return uint256(sha256(m)) & MASK;
    }
}
