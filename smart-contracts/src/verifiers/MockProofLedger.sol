// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {IProofLedger} from "../interfaces/IProofLedger.sol";

/// @title MockProofLedger
/// @notice Believes whoever calls it. For tests and trusted test chains: `ZkVotingRollupV2`
///         refuses a mock anywhere else (`mockAllowed`).
contract MockProofLedger is IProofLedger {
    mapping(uint256 claim => bool) public proven;

    function say(uint256 claim) external {
        proven[claim] = true;
    }

    function isMock() external pure returns (bool) {
        return true;
    }
}
