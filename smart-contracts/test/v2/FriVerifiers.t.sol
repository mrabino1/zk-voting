// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {FriVerifier} from "../../src/verifiers/fri/FriVerifier.sol";
import {FriBatchVerifier} from "../../src/verifiers/fri/FriBatchVerifier.sol";
import {FriForcedBallotVerifier} from "../../src/verifiers/fri/FriForcedBallotVerifier.sol";
import {FriResultVerifier} from "../../src/verifiers/fri/FriResultVerifier.sol";
import {Fixture} from "./Fixture.sol";

/// @dev Real proofs of the three kinds, brought in parts.
contract FriVerifiersTest is Fixture {
    FriVerifier internal batches;
    FriVerifier internal forced;
    FriVerifier internal results;

    function setUp() public {
        _load();
        batches = new FriBatchVerifier();
        forced = new FriForcedBallotVerifier();
        results = new FriResultVerifier();
    }

    function test_everyProofIsTaken() public {
        for (uint256 i; i < 4; ++i) {
            string memory n = vm.toString(i);
            _bring(
                batches,
                _claim(string.concat(".batches[", n, "].commitment")),
                string.concat("batch", vm.toString(i + 1))
            );
        }
        _bring(forced, _claim(".forced.claim"), "forced");
        _bring(results, _claim(".result.claim"), "result");
    }

    /// Each part fits a public transaction (128 KB) and the limit of a single one (2^24 gas).
    function test_partsAreSmallEnough() public {
        bytes memory proof = _proof("batch1");
        bytes memory head = _head(batches, proof);
        uint256 claim = _claim(".batches[0].commitment");
        for (uint256 part; part < 2; ++part) {
            bytes memory data =
                abi.encodeCall(FriVerifier.check, (claim, head, 14 * part, _queries(batches, proof, 14 * part, 14)));
            assertLt(data.length, 128 * 1024 - 1024);
            uint256 tokens;
            for (uint256 i; i < data.length; ++i) {
                tokens += data[i] == 0 ? 1 : 4;
            }
            uint256 g = gasleft();
            (bool ok,) = address(batches).call(data);
            g -= gasleft();
            assertTrue(ok);
            // EIP-7623: 4 gas a token and the execution, or 10 gas a token if that is more.
            uint256 total = 21_000 + (4 * tokens + g > 10 * tokens ? 4 * tokens + g : 10 * tokens);
            emit log_named_uint("gas of the part", total);
            assertLt(total, 1 << 24);
        }
        assertTrue(batches.proven(claim));
    }

    /// Any order, any sizes, from anyone, repeated or not.
    function test_partsInAnyOrder() public {
        bytes memory proof = _proof("batch2");
        bytes memory head = _head(batches, proof);
        uint256 claim = _claim(".batches[1].commitment");
        uint8[5] memory first = [20, 3, 3, 0, 9];
        uint8[5] memory count = [8, 6, 6, 4, 11];
        for (uint256 i; i < 5; ++i) {
            assertFalse(batches.proven(claim));
            vm.prank(address(uint160(1000 + i)));
            bool done = batches.check(claim, head, first[i], _queries(batches, proof, first[i], count[i]));
            assertEq(done, i == 4);
        }
        // Once proven it stays so, whatever is sent.
        assertTrue(batches.check(claim, "", 0, ""));
    }

    function test_halfAProofProvesNothing() public {
        bytes memory proof = _proof("batch1");
        bytes memory head = _head(batches, proof);
        uint256 claim = _claim(".batches[0].commitment");
        batches.check(claim, head, 1, _queries(batches, proof, 1, 14));
        batches.check(claim, head, 14, _queries(batches, proof, 14, 14));
        assertFalse(batches.proven(claim), "query 0 is missing");
        // Halves of two proofs are not one: the other proof's queries do not fit this head.
        bytes memory others = _queries(batches, _proof("batch2"), 0, 1);
        vm.expectRevert(FriVerifier.NotAProof.selector);
        batches.check(claim, head, 0, others);
        batches.check(claim, head, 0, _queries(batches, proof, 0, 1));
        assertTrue(batches.proven(claim));
    }

    function test_aProofIsAboutItsClaimOnly() public {
        bytes memory proof = _proof("batch1");
        bytes memory head = _head(batches, proof);
        bytes memory queries = _queries(batches, proof, 0, 14);
        uint256 claim = _claim(".batches[0].commitment");
        uint256[4] memory wrong = [claim ^ 1, claim | (1 << 253), 0, _claim(".batches[1].commitment")];
        for (uint256 i; i < 4; ++i) {
            vm.expectRevert(FriVerifier.NotAProof.selector);
            batches.check(wrong[i], head, 0, queries);
        }
        // Nor does one kind of proof pass for another.
        vm.expectRevert(FriVerifier.NotAProof.selector);
        forced.check(claim, head, 0, queries);
        vm.expectRevert(FriVerifier.NotAProof.selector);
        results.check(claim, head, 0, queries);
        assertFalse(batches.proven(0));
    }

    /// Ethereum takes contracts up to 24,576 bytes. The keys' digits move the size by some bytes.
    function test_theyCanBeDeployed() public view {
        FriVerifier[3] memory all = [batches, forced, results];
        for (uint256 i; i < 3; ++i) {
            assertLt(address(all[i]).code.length, 24_000);
        }
    }

    function test_sizesAreExact() public {
        bytes memory proof = _proof("batch1");
        bytes memory head = _head(batches, proof);
        uint256 claim = _claim(".batches[0].commitment");
        bytes memory one = _queries(batches, proof, 0, 1);
        vm.expectRevert(FriVerifier.NotAProof.selector);
        batches.check(claim, bytes.concat(head, hex"00"), 0, one);
        vm.expectRevert(FriVerifier.NotAProof.selector);
        batches.check(claim, head, 0, "");
        vm.expectRevert(FriVerifier.NotAProof.selector);
        batches.check(claim, head, 0, bytes.concat(one, hex"00"));
        vm.expectRevert(FriVerifier.NotAProof.selector);
        batches.check(claim, head, 28, one);
        bytes memory two = _queries(batches, proof, 26, 2);
        vm.expectRevert(FriVerifier.NotAProof.selector);
        batches.check(claim, head, 27, two);
        vm.expectRevert(FriVerifier.NotAProof.selector);
        batches.check(claim, head, type(uint256).max, one);
    }

    /// Changing any byte of the head or of a query makes a part worthless.
    function testFuzz_everyByteCounts(uint256 at, uint8 change) public {
        change = uint8(bound(change, 1, 255));
        bytes memory proof = _proof("batch3");
        uint256 claim = _claim(".batches[2].commitment");
        at = bound(at, 0, batches.HEAD_SIZE() + batches.QUERY_SIZE() - 1);
        proof[at] = bytes1(uint8(proof[at]) ^ change);
        bytes memory head = _head(batches, proof);
        bytes memory query = _queries(batches, proof, 0, 1);
        vm.expectRevert(FriVerifier.NotAProof.selector);
        batches.check(claim, head, 0, query);
    }
}
