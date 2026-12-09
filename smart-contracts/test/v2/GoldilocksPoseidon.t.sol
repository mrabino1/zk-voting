// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {Test} from "forge-std/Test.sol";

import {GoldilocksPoseidon as Poseidon} from "../../src/libraries/GoldilocksPoseidon.sol";
import {ZkVotingRollupV2} from "../../src/v2/ZkVotingRollupV2.sol";

contract GoldilocksPoseidonTest is Test {
    /// The prover's empty state root is 32 levels of node(zero, zero) above the zero leaf.
    function test_emptyStateRootMatchesTheProver() public {
        bytes32 h;
        uint256 g = gasleft();
        for (uint256 i; i < 32; ++i) {
            h = Poseidon.node(h, h);
        }
        emit log_named_uint("gas per node", (g - gasleft()) / 32);
        assertEq(h, 0xe479b9bb36c3fc43b1e4dac93c0cde8e29332a714327ba72d65af5933a094e83);
    }

    function test_hashNoPadOfOneBlockIsOnePermutation() public pure {
        uint256[] memory a = new uint256[](8);
        for (uint256 i; i < 8; ++i) {
            a[i] = i + 1;
        }
        uint256[4] memory h = Poseidon.hashNoPad(a);
        uint256[12] memory s;
        for (uint256 i; i < 8; ++i) {
            s[i] = i + 1;
        }
        Poseidon.permute(s);
        assertEq(h[0], s[0]);
        assertEq(h[3], s[3]);
    }

    function test_elementsRoundTrip() public pure {
        bytes32 d = 0x0000000000000001000000000000000200000000000000030000000000000004;
        uint256[4] memory e = Poseidon.elements(d);
        assertEq(e[0], 1);
        assertEq(e[3], 4);
        assertEq(Poseidon.toBytes32(e), d);
    }
}
