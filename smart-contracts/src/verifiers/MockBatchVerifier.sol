// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {IBatchVerifier} from "../interfaces/IBatchVerifier.sol";

/// @title MockBatchVerifier
/// @notice Accepts any proof whose first byte is non-zero. Development and trusted testnet
///         settlement only: `ZkVotingRollup` refuses a mock verifier outside
///         `mockVerifierAllowed` (the local chain, Sepolia and Hoodi).
contract MockBatchVerifier is IBatchVerifier {
    function verifyProof(bytes calldata proof, uint256) external pure returns (bool) {
        return proof.length != 0 && proof[0] != 0;
    }

    function isMock() external pure returns (bool) {
        return true;
    }
}
