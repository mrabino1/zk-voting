// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {IBatchVerifier} from "../interfaces/IBatchVerifier.sol";
import {IProofLedger} from "../interfaces/IProofLedger.sol";

/// @title LedgerBatchVerifier
/// @notice Lets the v1 rollup use a verifier that takes proofs in parts: the proof goes to the
///         ledger first, and `verifyProof` asks whether it is there.
contract LedgerBatchVerifier is IBatchVerifier {
    IProofLedger public immutable ledger;

    constructor(IProofLedger ledger_) {
        ledger = ledger_;
    }

    function verifyProof(bytes calldata, uint256 commitment) external view returns (bool) {
        return ledger.proven(commitment);
    }

    function isMock() external view returns (bool) {
        return ledger.isMock();
    }
}
