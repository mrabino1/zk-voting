// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {Test} from "forge-std/Test.sol";

import {FriVerifier} from "../../src/verifiers/fri/FriVerifier.sol";

/// @dev The small election that the prover ran with its real circuits
///      (voting_node/prover/src/bin/l1_fixture.rs): its requests, batches, proofs and result.
abstract contract Fixture is Test {
    string internal constant DIR = "test/fixtures/l1/";
    uint256 internal constant QUERIES = 28;

    string internal json;

    function _load() internal {
        json = vm.readFile(string.concat(DIR, "election.json"));
    }

    function _claim(string memory path) internal view returns (uint256) {
        return uint256(vm.parseJsonBytes32(json, path));
    }

    function _proof(string memory name) internal view returns (bytes memory) {
        return vm.readFileBinary(string.concat(DIR, name, ".bin"));
    }

    function _head(FriVerifier v, bytes memory proof) internal view returns (bytes memory) {
        return _slice(proof, 0, v.HEAD_SIZE());
    }

    function _queries(FriVerifier v, bytes memory proof, uint256 first, uint256 count)
        internal
        view
        returns (bytes memory)
    {
        return _slice(proof, v.HEAD_SIZE() + first * v.QUERY_SIZE(), count * v.QUERY_SIZE());
    }

    /// @dev Brings a whole proof, in the two parts that fit public transactions.
    function _bring(FriVerifier v, uint256 claim, string memory name) internal {
        bytes memory proof = _proof(name);
        bytes memory head = _head(v, proof);
        assertFalse(v.check(claim, head, 0, _queries(v, proof, 0, QUERIES / 2)));
        assertTrue(v.check(claim, head, QUERIES / 2, _queries(v, proof, QUERIES / 2, QUERIES / 2)));
        assertTrue(v.proven(claim));
    }

    function _slice(bytes memory b, uint256 from, uint256 length) internal pure returns (bytes memory out) {
        out = new bytes(length);
        assembly ("memory-safe") {
            mcopy(add(out, 32), add(add(b, 32), from), length)
        }
    }
}
