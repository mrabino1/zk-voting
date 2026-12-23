// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {console} from "forge-std/console.sol";

import {IZkVotingRollup} from "../src/interfaces/IZkVotingRollup.sol";
import {Guardians} from "../src/libraries/Guardians.sol";
import {RollupTest} from "./helpers/RollupTest.sol";

/// @notice What a ballot layout costs on L1, per option: one guardian's decryption shares and
///         `finalizeResult` (k = 2) for 2, 4 and 8 options, and 8 options as four questions.
///         The numbers behind `MAX_OPTIONS` in docs/ROLLUP.md (Ballot layout):
///         `forge test --match-contract LayoutGas -vv`.
contract LayoutGasTest is RollupTest {
    struct Cost {
        uint256 shares;
        uint256 finalize;
    }

    /// @dev The first option of each question, and the totals of five ballots choosing them.
    function _firsts(uint8[] memory sizes) internal pure returns (uint256[] memory firsts, uint256[] memory counts) {
        firsts = new uint256[](sizes.length);
        uint256 at;
        for (uint256 q; q < sizes.length; ++q) {
            firsts[q] = at;
            at += sizes[q];
        }
        counts = new uint256[](at);
        for (uint256 q; q < sizes.length; ++q) {
            counts[firsts[q]] = 5;
        }
    }

    function _run(uint8[] memory sizes) internal returns (uint32 id, uint256[] memory counts) {
        IZkVotingRollup.ElectionConfig memory c = defaultConfig();
        c.questionSizes = sizes;
        uint256[] memory firsts;
        (firsts, counts) = _firsts(sizes);
        uint256[][] memory ballots = new uint256[][](5);
        for (uint256 i; i < 5; ++i) {
            ballots[i] = firsts;
        }
        id = runElection(c, ballots);
    }

    function _finalize(uint32 id, uint256[] memory counts) internal returns (uint256 used) {
        uint8[] memory subset = new uint8[](2);
        (subset[0], subset[1]) = (1, 2);
        uint256 before = gasleft();
        rollup.finalizeResult(id, counts, subset);
        used = before - gasleft();
    }

    /// @dev Only the rollup call: the shares are computed first (by the guardian, off chain).
    function _postSharesGas(uint32 id, uint8 j) internal returns (uint256 used) {
        Guardians.Share[] memory shares = decryptionShares(id, j);
        vm.prank(relayer);
        uint256 before = gasleft();
        rollup.postDecryptionShares(id, j, shares);
        used = before - gasleft();
    }

    function _measure(uint8[] memory sizes) internal returns (Cost memory cost) {
        (uint32 id, uint256[] memory counts) = _run(sizes);
        postShares(id, 1);
        cost.shares = _postSharesGas(id, 2);
        cost.finalize = _finalize(id, counts);
        assertEq(uint8(info(id).status), uint8(IZkVotingRollup.Status.Finalized));
    }

    function test_GasPerOption() public {
        Cost memory two = _measure(sizes1(2));
        Cost memory four = _measure(sizes1(4));
        Cost memory eight = _measure(sizes1(8));
        uint8[] memory four2 = new uint8[](4);
        (four2[0], four2[1], four2[2], four2[3]) = (2, 2, 2, 2);
        Cost memory layout = _measure(four2);

        console.log("options  postDecryptionShares  finalizeResult(k=2)");
        console.log("2       ", two.shares, two.finalize);
        console.log("4       ", four.shares, four.finalize);
        console.log("8       ", eight.shares, eight.finalize);
        console.log("8 as 2,2,2,2", layout.shares, layout.finalize);
        console.log("per option (2 -> 8)", (eight.shares - two.shares) / 6, (eight.finalize - two.finalize) / 6);

        // Linear in the options. The layout check itself is a few hundred gas; four questions
        // cost a little more here only because four counts are nonzero (counts_i·G on L1).
        assertLt(eight.finalize, 4 * two.finalize + 200_000);
        assertLt(layout.finalize, eight.finalize + 150_000);
        // At the cap both fit one transaction under the EIP-7825 limit (2^24 gas).
        assertLt(eight.shares, 1 << 24);
        assertLt(eight.finalize, 1 << 24);
    }
}
