// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

/// @title BallotLayout
/// @notice How an election's options split into questions. A ballot is one flat list of
///         options; consecutive options form a question, and the voter chooses exactly one
///         option in every question (a question a voter may skip carries an explicit
///         "Abstain" option). So each question's totals add up to the ballot count.
/// @dev Two forms, the same information:
///      - `questionSizes`: options per question, in order (each at least 2). What a clerk
///        passes and what `ElectionConfig` (and so the config hash) holds.
///      - `(optionCount, questionStarts)`: the total and a bitmask with bit `i` set when option
///        `i` opens a question. Bit 0 is always set; a single-question election has
///        `questionStarts == 1`. What the pubdata, the v2 records and the v2 election key
///        (`Poseidon(jointKey, optionCount, questionStarts)`) carry, so circuits read it as one
///        field element and derive each option's question with one bit per option.
///      Caps (measured in smart-contracts/docs/ROLLUP.md, "Ballot layout"): 8 options in all,
///      so at most 4 questions.
library BallotLayout {
    uint8 internal constant MAX_OPTIONS = 8;
    uint8 internal constant MAX_QUESTIONS = 4;

    /// @notice The compact form of `questionSizes`. `ok` is false for an empty list, more
    ///         than `MAX_QUESTIONS` questions, a question with fewer than two options, or more
    ///         than `MAX_OPTIONS` options in all.
    function encode(uint8[] calldata questionSizes)
        internal
        pure
        returns (bool ok, uint8 optionCount, uint8 questionStarts)
    {
        uint256 n = questionSizes.length;
        if (n == 0 || n > MAX_QUESTIONS) return (false, 0, 0);
        uint256 total;
        uint256 starts;
        for (uint256 q; q < n; ++q) {
            uint256 size = questionSizes[q];
            if (size < 2) return (false, 0, 0);
            starts |= uint256(1) << total;
            total += size;
            if (total > MAX_OPTIONS) return (false, 0, 0);
        }
        return (true, uint8(total), uint8(starts));
    }

    /// @notice `questionSizes` back from the compact form (which `encode` produced).
    function sizes(uint8 optionCount, uint8 questionStarts) internal pure returns (uint8[] memory out) {
        uint256 n;
        for (uint256 i; i < optionCount; ++i) {
            if ((questionStarts >> i) & 1 == 1) ++n;
        }
        out = new uint8[](n);
        uint256 q;
        for (uint256 i; i < optionCount; ++i) {
            if (i != 0 && (questionStarts >> i) & 1 == 1) ++q;
            ++out[q];
        }
    }

    /// @notice True when option `i` opens a question.
    function opensQuestion(uint8 questionStarts, uint256 i) internal pure returns (bool) {
        return (uint256(questionStarts) >> i) & 1 == 1;
    }
}
