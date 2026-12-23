// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {IZkVotingRollupV2 as I} from "../../src/v2/IZkVotingRollupV2.sol";
import {ZkVotingRollupV2} from "../../src/v2/ZkVotingRollupV2.sol";
import {FriVerifier} from "../../src/verifiers/fri/FriVerifier.sol";
import {FriBatchVerifier} from "../../src/verifiers/fri/FriBatchVerifier.sol";
import {FriForcedBallotVerifier} from "../../src/verifiers/fri/FriForcedBallotVerifier.sol";
import {FriResultVerifier} from "../../src/verifiers/fri/FriResultVerifier.sol";
import {Fixture} from "./Fixture.sol";

/// @dev A whole election with real proofs and no mock: 300 people on the roll, eight ballots
///      through the operator, one sent to L1, three guardians of whom two open the result. The
///      prover ran it (`l1_fixture`); this test sends L1 the same requests, batches and proofs.
///      The rollup sits at the address and on the chain that the proofs were made for.
contract ElectionTest is Fixture {
    ZkVotingRollupV2 internal rollup;
    FriVerifier internal batches;
    FriVerifier internal forced;
    FriVerifier internal results;
    uint256[3] internal keys;

    function setUp() public {
        _load();
        vm.warp(1_000);
        vm.chainId(vm.parseJsonUint(json, ".chainId"));
        (batches, forced, results) = (new FriBatchVerifier(), new FriForcedBallotVerifier(), new FriResultVerifier());
        address at = vm.parseJsonAddress(json, ".rollup");
        deployCodeTo("ZkVotingRollupV2.sol:ZkVotingRollupV2", abi.encode(address(1), batches, forced, results), at);
        rollup = ZkVotingRollupV2(at);
        assertEq(rollup.registerL2(), 1);
        keys = [uint256(11), 22, 33];
    }

    function test_theEmptyStateIsTheProvers() public view {
        assertEq(rollup.EMPTY_STATE(), vm.parseJsonBytes32(json, ".emptyState"));
        assertEq(rollup.EMPTY_STATE(), vm.parseJsonBytes32(json, ".batches[0].state[0]"));
    }

    function test_anElectionFromTheKeyToTheResult() public {
        _create();
        bytes[] memory pages = vm.parseJsonBytesArray(json, ".pages");
        rollup.registerVoters(1, 1, 0, bytes.concat(pages[0], pages[1]));
        _batch(0);

        vm.warp(vm.parseJsonUint(json, ".election.start"));
        _batch(1);
        _force();
        _batch(2);

        vm.warp(vm.parseJsonUint(json, ".election.end"));
        rollup.closeElection(1, 1);
        _batch(3);

        uint64 number = uint64(vm.parseJsonUint(json, ".result.batch"));
        uint32 ballots = uint32(vm.parseJsonUint(json, ".result.ballots"));
        uint256[] memory list = vm.parseJsonUintArray(json, ".result.totals");
        uint32[8] memory totals;
        for (uint256 i; i < 8; ++i) {
            totals[i] = uint32(list[i]);
        }
        vm.expectRevert(I.NotProven.selector);
        rollup.postResult(1, 1, number, ballots, totals);
        _bring(results, _claim(".result.claim"), "result");
        // The proof is for these totals only.
        (totals[0], totals[1]) = (totals[0] + 1, totals[1] - 1);
        vm.expectRevert(I.NotProven.selector);
        rollup.postResult(1, 1, number, ballots, totals);
        (totals[0], totals[1]) = (totals[0] - 1, totals[1] + 1);
        rollup.postResult(1, 1, number, ballots, totals);

        I.Election memory e = rollup.getElection(1, 1);
        assertEq(uint8(e.status), uint8(I.Status.Counted));
        assertEq(e.ballots, 9);
        assertEq(totals[0] + totals[1] + totals[2], 9, "one choice in the first question from everybody");
        assertEq(totals[3] + totals[4], 9, "and in the second");
    }

    /// The election's record is what the prover hashed: keys, times and layout.
    function test_requestsAreTheProvers() public {
        _create();
        bytes[] memory pages = vm.parseJsonBytesArray(json, ".pages");
        rollup.registerVoters(1, 1, 0, bytes.concat(pages[0], pages[1]));
        bytes32 chain;
        for (uint256 i; i < 3; ++i) {
            bytes memory record = vm.parseJsonBytes(json, string.concat(".requests[", vm.toString(i), "].record"));
            chain = sha256(abi.encodePacked(chain, record));
            assertEq(rollup.getRequest(1, uint64(i)).chain, chain);
        }
    }

    function _create() internal {
        address[] memory guardians = new address[](3);
        for (uint256 i; i < 3; ++i) {
            guardians[i] = vm.addr(keys[i]);
        }
        for (uint256 i; i < 2; ++i) {
            for (uint256 k; k < 2; ++k) {
                if (guardians[k] > guardians[k + 1]) {
                    (guardians[k], guardians[k + 1]) = (guardians[k + 1], guardians[k]);
                    (keys[k], keys[k + 1]) = (keys[k + 1], keys[k]);
                }
            }
        }
        uint256[] memory sizes = vm.parseJsonUintArray(json, ".election.questionSizes");
        uint8[] memory questionSizes = new uint8[](sizes.length);
        for (uint256 i; i < sizes.length; ++i) {
            questionSizes[i] = uint8(sizes[i]);
        }
        bytes memory limbs = vm.parseJsonBytes(json, ".election.keys.jointKey");
        uint64[10] memory jointKey;
        for (uint256 i; i < 80; ++i) {
            jointKey[i / 8] = (jointKey[i / 8] << 8) | uint8(limbs[i]);
        }
        I.NewElection memory e = I.NewElection({
            configHash: keccak256("what voters see"),
            start: uint32(vm.parseJsonUint(json, ".election.start")),
            end: uint32(vm.parseJsonUint(json, ".election.end")),
            leastBallots: uint32(vm.parseJsonUint(json, ".election.leastBallots")),
            questionSizes: questionSizes,
            jointKey: jointKey,
            threshold: uint8(vm.parseJsonUint(json, ".election.keys.threshold")),
            guardians: guardians,
            ceremony: vm.parseJsonBytes32(json, ".election.ceremony")
        });
        bytes32 digest = rollup.electionDigest(1, e);
        bytes[] memory s = new bytes[](3);
        for (uint256 i; i < 3; ++i) {
            (uint8 v, bytes32 r, bytes32 t) = vm.sign(keys[i], digest);
            s[i] = abi.encodePacked(r, t, v);
        }
        assertEq(rollup.createElection(1, e, s), 1);
    }

    function _force() internal {
        bytes8 nullifier = bytes8(vm.parseJsonBytes(json, ".forced.nullifier"));
        bytes32 roll = vm.parseJsonBytes32(json, ".forced.roll");
        bytes32 key = vm.parseJsonBytes32(json, ".forced.key");
        bytes32 commitment = vm.parseJsonBytes32(json, ".forced.commitment");
        bytes memory ballot = vm.parseJsonBytes(json, ".forced.ballot");
        vm.expectRevert(I.NotProven.selector);
        rollup.forceBallot(1, 1, nullifier, roll, key, commitment, ballot);
        _bring(forced, _claim(".forced.claim"), "forced");
        // Not with another ballot or nullifier.
        ballot[5] ^= 0x01;
        vm.expectRevert(I.NotProven.selector);
        rollup.forceBallot(1, 1, nullifier, roll, key, commitment, ballot);
        ballot[5] ^= 0x01;
        vm.expectRevert(I.NotProven.selector);
        rollup.forceBallot(1, 1, bytes8(uint64(nullifier) + 1), roll, key, commitment, ballot);
        vm.prank(makeAddr("anybody"));
        rollup.forceBallot(1, 1, nullifier, roll, key, commitment, ballot);
    }

    function _batch(uint256 i) internal {
        string memory at = string.concat(".batches[", vm.toString(i), "]");
        uint32 time = uint32(vm.parseJsonUint(json, string.concat(at, ".time")));
        vm.warp(time);
        uint256 claim = rollup.commitBatch(
            1,
            vm.parseJsonBytes32(json, string.concat(at, ".state[1]")),
            time,
            uint64(vm.parseJsonUint(json, string.concat(at, ".requests"))),
            vm.parseJsonBytesArray(json, string.concat(at, ".records"))
        );
        assertEq(claim, _claim(string.concat(at, ".commitment")), "L1 and the prover hash the same");
        _bring(batches, claim, string.concat("batch", vm.toString(i + 1)));
        rollup.finalizeBatches(1, uint64(i + 1));
    }
}
