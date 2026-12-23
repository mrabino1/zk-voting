// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {IProofLedger} from "../../src/interfaces/IProofLedger.sol";
import {IZkVotingRollupV2 as I} from "../../src/v2/IZkVotingRollupV2.sol";
import {ZkVotingRollupV2} from "../../src/v2/ZkVotingRollupV2.sol";
import {MockProofLedger} from "../../src/verifiers/MockProofLedger.sol";
import {Fixture} from "./Fixture.sol";

/// @dev A rollup whose verifiers believe the test, and what is needed to use it.
abstract contract Base is Fixture {
    ZkVotingRollupV2 internal rollup;
    MockProofLedger internal batches = new MockProofLedger();
    MockProofLedger internal forced = new MockProofLedger();
    MockProofLedger internal results = new MockProofLedger();

    address internal governor = makeAddr("governor");
    address internal admin = makeAddr("admin");
    address internal stranger = makeAddr("stranger");
    uint256[3] internal guardianKeys = [uint256(0xa11ce), 0xb0b, 0xca401];

    uint32 internal l2Id;
    uint32 internal start;
    uint32 internal end;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        rollup = new ZkVotingRollupV2(governor, batches, forced, results);
        vm.prank(admin);
        l2Id = rollup.registerL2();
        start = uint32(block.timestamp + 1 days);
        end = start + 1 days;
    }

    /// @dev The compiler may keep an old `block.timestamp` over a warp.
    function _now() internal view returns (uint32) {
        return uint32(vm.getBlockTimestamp());
    }

    function _guardians() internal view returns (address[] memory list, uint256[] memory keys) {
        (list, keys) = (new address[](3), new uint256[](3));
        for (uint256 i; i < 3; ++i) {
            (list[i], keys[i]) = (vm.addr(guardianKeys[i]), guardianKeys[i]);
        }
        for (uint256 i; i < 2; ++i) {
            for (uint256 k; k < 2; ++k) {
                if (list[k] > list[k + 1]) {
                    (list[k], list[k + 1]) = (list[k + 1], list[k]);
                    (keys[k], keys[k + 1]) = (keys[k + 1], keys[k]);
                }
            }
        }
    }

    function _new(uint256 salt) internal view returns (I.NewElection memory e) {
        uint8[] memory sizes = new uint8[](2);
        (sizes[0], sizes[1]) = (3, 2);
        (address[] memory list,) = _guardians();
        e = I.NewElection({
            configHash: keccak256(abi.encode("config", salt)),
            start: start,
            end: end,
            leastBallots: 5,
            questionSizes: sizes,
            jointKey: [
                uint64(12883135586176881569),
                4356519642755055268,
                5248930565894896907,
                2165973894480315022,
                2448410071095648785,
                13835058052060938241,
                0,
                0,
                0,
                0
            ],
            threshold: 2,
            guardians: list,
            ceremony: keccak256(abi.encode("ceremony", salt))
        });
    }

    function _sign(uint32 id, I.NewElection memory e) internal view returns (bytes[] memory s) {
        (, uint256[] memory keys) = _guardians();
        bytes32 digest = rollup.electionDigest(id, e);
        s = new bytes[](keys.length);
        for (uint256 i; i < keys.length; ++i) {
            (uint8 v, bytes32 r, bytes32 t) = vm.sign(keys[i], digest);
            s[i] = abi.encodePacked(r, t, v);
        }
    }

    function _create(uint256 salt) internal returns (uint32) {
        return _createOn(l2Id, admin, salt);
    }

    function _createOn(uint32 id, address clerk, uint256 salt) internal returns (uint32) {
        I.NewElection memory e = _new(salt);
        bytes[] memory s = _sign(id, e);
        vm.prank(clerk);
        return rollup.createElection(id, e, s);
    }

    /// @dev Commits as the admin, who is an operator.
    function _commit(uint32 id, uint64 requests, bytes[] memory records) internal returns (uint256) {
        vm.prank(admin);
        return rollup.commitBatch(id, keccak256(abi.encode(id, requests, records)), _now(), requests, records);
    }

    function _none() internal pure returns (bytes[] memory) {
        return new bytes[](0);
    }

    function _one() internal pure returns (bytes[] memory r) {
        r = new bytes[](1);
        r[0] = hex"01020304";
    }

    /// @dev Everything that waits, as one final batch.
    function _settle(uint32 id) internal {
        I.L2 memory l = rollup.getL2(id);
        uint64 waiting = l.requests - rollup.getBatch(id, l.committed).requests;
        batches.say(_commit(id, waiting, _none()));
        rollup.finalizeBatches(id, l.committed + 1);
    }

    function _force(uint32 id, uint32 electionId, bytes8 nullifier) internal returns (uint64) {
        bytes memory ballot = new bytes(640);
        bytes32 h = keccak256(abi.encode(nullifier));
        uint256 claim = uint256(
            sha256(abi.encodePacked(uint64(block.chainid), rollup, id, electionId, nullifier, h, h, h, ballot))
        ) & ((1 << 253) - 1);
        forced.say(claim);
        return rollup.forceBallot(id, electionId, nullifier, h, h, h, ballot);
    }

    function _result(uint32 id, uint32 electionId, uint64 number, uint32 ballots, uint32[8] memory totals) internal {
        uint256 packed;
        for (uint256 i; i < 8; ++i) {
            packed = (packed << 32) | totals[i];
        }
        results.say(
            uint256(
                sha256(
                    abi.encodePacked(
                        rollup.getBatch(id, number).state,
                        electionId,
                        rollup.getElection(id, electionId).leastBallots,
                        ballots,
                        packed
                    )
                )
            ) & ((1 << 253) - 1)
        );
        rollup.postResult(id, electionId, number, ballots, totals);
    }

    function _ledgers() internal view returns (IProofLedger, IProofLedger, IProofLedger) {
        return (batches, forced, results);
    }
}
