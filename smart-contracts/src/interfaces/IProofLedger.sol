// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

/// @notice A verifier that remembers what it has checked. A proof is larger than one transaction
///         may be, so it is brought in parts, by anyone; who needs it asks `proven`.
interface IProofLedger {
    /// @notice Whether a proof about `claim` was checked in full. A claim is a SHA-256 hash with
    ///         its top three bits cleared.
    /// @dev The claim 0 is the canary: nobody knows data with that hash, so a sound verifier
    ///      never has it here.
    function proven(uint256 claim) external view returns (bool);

    /// @notice True for a verifier that takes claims it did not check.
    function isMock() external view returns (bool);
}
