// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {Test} from "forge-std/Test.sol";

import {GoldilocksPoseidon} from "../../src/libraries/GoldilocksPoseidon.sol";
import {ZkVotingRollupV2} from "../../src/v2/ZkVotingRollupV2.sol";
import {MockProofLedger} from "../../src/verifiers/MockProofLedger.sol";

contract GoldilocksPoseidonTest is Test {
    /// The prover's empty state is 32 levels of hash(zeros, zeros) above a leaf of zeros. The
    /// rollup starts every L2 there.
    function test_theEmptyState() public {
        uint256[12] memory h;
        for (uint256 i; i < 32; ++i) {
            uint256[12] memory s;
            for (uint256 k; k < 4; ++k) {
                (s[k], s[k + 4]) = (h[k], h[k]);
            }
            GoldilocksPoseidon.permute(s);
            h = s;
        }
        MockProofLedger m = new MockProofLedger();
        assertEq(
            new ZkVotingRollupV2(address(this), m, m, m).EMPTY_STATE(),
            bytes32((h[0] << 192) | (h[1] << 128) | (h[2] << 64) | h[3])
        );
    }
}
