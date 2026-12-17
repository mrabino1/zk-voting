// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {MockBatchVerifier} from "../../src/verifiers/MockBatchVerifier.sol";
import {GoldilocksPoseidon as Poseidon} from "../../src/libraries/GoldilocksPoseidon.sol";
import {IZkVotingRollupV2} from "../../src/v2/IZkVotingRollupV2.sol";
import {ZkVotingRollupV2} from "../../src/v2/ZkVotingRollupV2.sol";
import {V2Base} from "./ZkVotingRollupV2.t.sol";

/// @dev Forced ballots and desert exits with mock verifiers; Poseidon is the real one.
contract ForcedAndDesertTest is V2Base {
    MockBatchVerifier internal mock;
    bytes32 internal constant CONFIG = bytes32(uint256(9));
    bytes32 internal constant ROLL = 0x0000000000000011000000000000001200000000000000130000000000000014;
    bytes32 internal constant NULLIFIER = bytes32(uint256(0xbeef));
    /// Poseidon(1..10, 5, 0x09): `voter::election_key` of a key with limbs 1..10 and questions of 3 and 2.
    bytes32 internal constant ELECTION_KEY_3_2 = 0xfdc4d599998f6e1fd3a09e10c73aac57913431724382b52b4182953258c5936e;
    uint32 internal id;

    function setUp() public {
        vm.warp(1000);
        mock = new MockBatchVerifier();
        rollup = new ZkVotingRollupV2(governor, mock, mock);
        vm.startPrank(governor);
        rollup.setOperator(operator, true);
        rollup.setClerk(clerk, true);
        vm.stopPrank();
        vm.prank(clerk);
        id = rollup.createElection(CONFIG, 2000, 3000, _one(3), _key());
    }

    function _cts(uint256 n) internal pure returns (uint64[] memory c) {
        c = new uint64[](n);
        for (uint256 i; i < n; ++i) {
            c[i] = uint64(i * 7 + 3);
        }
    }

    function _commitmentOf(uint64[] memory c) internal pure returns (bytes32) {
        uint256[] memory inputs = new uint256[](161);
        inputs[0] = c.length / 20;
        for (uint256 i; i < c.length; ++i) {
            inputs[i + 1] = c[i];
        }
        return Poseidon.toBytes32(Poseidon.hashNoPad(inputs));
    }

    function _forced(bytes32 nullifier) internal returns (bytes memory prefix) {
        uint64[] memory c = _cts(60);
        rollup.forceBallot(id, ROLL, nullifier, c, hex"01");
        prefix = abi.encodePacked(uint8(5), id, nullifier, Poseidon.node(_commitmentOf(c), ROLL));
    }

    function test_electionKeyIsPoseidonOfKeyAndLayout() public {
        uint256[] memory inputs = new uint256[](12);
        uint64[10] memory k = _key();
        for (uint256 i; i < 10; ++i) {
            inputs[i] = k[i];
        }
        inputs[10] = 3;
        inputs[11] = 1;
        assertEq(rollup.election(id).electionKey, Poseidon.toBytes32(Poseidon.hashNoPad(inputs)));

        // Two questions (3 then 2 options): five options, questions open at options 0 and 3.
        vm.prank(clerk);
        uint32 id2 = rollup.createElection(CONFIG, 2000, 3000, _two(3, 2), k);
        inputs[10] = 5;
        inputs[11] = 0x09;
        bytes32 key2 = rollup.election(id2).electionKey;
        assertEq(key2, Poseidon.toBytes32(Poseidon.hashNoPad(inputs)));
        // The same as voting_node/prover `voter::election_key` (tests/voter.rs pins this value).
        assertEq(key2, ELECTION_KEY_3_2);
    }

    function test_forceBallotOnlyInTheWindow() public {
        uint64[] memory c = _cts(60);
        vm.expectRevert(IZkVotingRollupV2.TooEarly.selector);
        rollup.forceBallot(id, ROLL, NULLIFIER, c, hex"01");
        vm.warp(3000);
        vm.expectRevert(IZkVotingRollupV2.TooLate.selector);
        rollup.forceBallot(id, ROLL, NULLIFIER, c, hex"01");
    }

    function test_forceBallotChecksCiphertextsAndProof() public {
        vm.warp(2500);
        vm.expectRevert(IZkVotingRollupV2.BadCiphertexts.selector);
        rollup.forceBallot(id, ROLL, NULLIFIER, _cts(40), hex"01");
        uint64[] memory c = _cts(60);
        c[5] = uint64(P);
        vm.expectRevert(IZkVotingRollupV2.BadCiphertexts.selector);
        rollup.forceBallot(id, ROLL, NULLIFIER, c, hex"01");
        vm.expectRevert(IZkVotingRollupV2.InvalidProof.selector);
        rollup.forceBallot(id, ROLL, NULLIFIER, _cts(60), hex"00");

        c = _cts(60);
        uint256 g = gasleft();
        rollup.forceBallot(id, ROLL, NULLIFIER, c, hex"01");
        emit log_named_uint("forceBallot gas without the FRI check", g - gasleft());
        bytes memory prefix = abi.encodePacked(uint8(5), id, NULLIFIER, Poseidon.node(_commitmentOf(c), ROLL));
        (bytes32 h,, uint8 t) = rollup.priorityRequests(1);
        assertEq(t, 5);
        assertEq(h, keccak256(prefix));
    }

    /// CREATE, then forced A (accepted, ballot lane), forced B (rejected, priority lane).
    function test_acceptedAndRejectedForcedBallots() public {
        vm.warp(2500);
        bytes memory a = _forced(NULLIFIER);
        bytes memory b = _forced(bytes32(uint256(0xcafe)));
        IZkVotingRollupV2.NewBatch memory next = IZkVotingRollupV2.NewBatch({
            newStateRoot: bytes32(uint256(1)),
            timestamp: 2500,
            priorityRecords: abi.encodePacked(
                _createRecord(id, CONFIG, 2000, 3000, 3, _key()), abi.encodePacked(b, uint8(0), new bytes(64))
            ),
            ballotRecords: abi.encodePacked(a, uint8(1))
        });
        IZkVotingRollupV2.StoredBatch memory last = _genesis(rollup.EMPTY_STATE_ROOT());
        IZkVotingRollupV2.StoredBatch memory s = _stored(last, next, 3, "");
        vm.prank(operator);
        rollup.commitBatch(last, next);
        assertEq(rollup.totalCommittedPriorityRequests(), 3);
        rollup.verifyBatch(s, hex"01");
        IZkVotingRollupV2.StoredBatch[] memory bs = new IZkVotingRollupV2.StoredBatch[](1);
        bs[0] = s;
        rollup.executeBatches(bs, new bytes[](1));
        assertEq(rollup.openPriorityRequests(), 0);
    }

    function test_anAcceptedForcedBallotMustBeInTheBallotLane() public {
        vm.warp(2500);
        bytes memory a = _forced(NULLIFIER);
        IZkVotingRollupV2.StoredBatch memory last = _genesis(rollup.EMPTY_STATE_ROOT());
        // CREATE, then the queue's forced request is neither rejected nor in the ballot lane:
        // the batch just stops before it (fine).
        IZkVotingRollupV2.NewBatch memory next = IZkVotingRollupV2.NewBatch({
            newStateRoot: bytes32(uint256(1)),
            timestamp: 2500,
            priorityRecords: _createRecord(id, CONFIG, 2000, 3000, 3, _key()),
            ballotRecords: ""
        });
        vm.startPrank(operator);
        rollup.commitBatch(last, next);
        rollup.revertBatches(last);
        // But a later priority record cannot skip it unless the ballot lane carries it.
        vm.stopPrank();
        vm.prank(clerk);
        rollup.createElection(CONFIG, 4000, 5000, _one(3), _key());
        next.priorityRecords = abi.encodePacked(
            _createRecord(id, CONFIG, 2000, 3000, 3, _key()), _createRecord(2, CONFIG, 4000, 5000, 3, _key())
        );
        vm.prank(operator);
        vm.expectRevert(IZkVotingRollupV2.BadRecords.selector);
        rollup.commitBatch(last, next);
        // Accepted in the ballot lane, it may be followed by later requests.
        next.ballotRecords = abi.encodePacked(a, uint8(1));
        vm.prank(operator);
        rollup.commitBatch(last, next);
        assertEq(rollup.totalCommittedPriorityRequests(), 3);
    }

    function test_forcedRecordsMustMatch() public {
        vm.warp(2500);
        bytes memory a = _forced(NULLIFIER);
        IZkVotingRollupV2.StoredBatch memory last = _genesis(rollup.EMPTY_STATE_ROOT());
        bytes memory create = _createRecord(id, CONFIG, 2000, 3000, 3, _key());
        // Another binding (say, another roll) in the ballot lane.
        bytes memory other = abi.encodePacked(uint8(5), id, NULLIFIER, bytes32(uint256(1)), uint8(1));
        IZkVotingRollupV2.NewBatch memory next = IZkVotingRollupV2.NewBatch(bytes32(uint256(1)), 2500, create, other);
        vm.startPrank(operator);
        vm.expectRevert(IZkVotingRollupV2.PriorityOpMismatch.selector);
        rollup.commitBatch(last, next);
        // A rejection that claims to be accepted (accepted byte 1).
        next.ballotRecords = "";
        next.priorityRecords = abi.encodePacked(create, a, uint8(1), new bytes(64));
        vm.expectRevert(IZkVotingRollupV2.BadRecords.selector);
        rollup.commitBatch(last, next);
        // An accepted record without its forced byte.
        next.priorityRecords = create;
        next.ballotRecords = abi.encodePacked(a, uint8(0));
        vm.expectRevert(IZkVotingRollupV2.BadRecords.selector);
        rollup.commitBatch(last, next);
        vm.stopPrank();
    }

    // ================================================================ desert exits

    function _zeros() internal pure returns (bytes32[33] memory z) {
        for (uint256 i; i < 32; ++i) {
            z[i + 1] = Poseidon.node(z[i], z[i]);
        }
    }

    function _leaf() internal pure returns (uint64[29] memory f) {
        for (uint256 i; i < 29; ++i) {
            f[i] = uint64(100 + i);
        }
    }

    function _leafHash(uint64[29] memory f) internal pure returns (bytes32) {
        uint256[] memory a = new uint256[](29);
        for (uint256 i; i < 29; ++i) {
            a[i] = f[i];
        }
        return Poseidon.toBytes32(Poseidon.hashNoPad(a));
    }

    function test_desertExits() public {
        // Election 1 is in the proven state (leaf at index 1); election 2 never reached L2.
        bytes32[33] memory z = _zeros();
        uint64[29] memory leaf = _leaf();
        bytes32 h = _leafHash(leaf);
        bytes32[32] memory path1;
        bytes32[32] memory path2;
        path1[0] = bytes32(0);
        bytes32 node = Poseidon.node(bytes32(0), h); // id 1: right child at level 0
        path2[0] = bytes32(0);
        path2[1] = node; // id 2: (2,3) pair is the right child at level 1
        bytes32 r = node;
        for (uint256 level = 1; level < 32; ++level) {
            path1[level] = z[level];
            if (level > 1) path2[level] = z[level];
            r = Poseidon.node(r, z[level]);
        }

        // Settle a batch whose root is r, then let a request expire.
        IZkVotingRollupV2.StoredBatch memory last = _genesis(rollup.EMPTY_STATE_ROOT());
        IZkVotingRollupV2.NewBatch memory next =
            IZkVotingRollupV2.NewBatch(r, 1000, _createRecord(id, CONFIG, 2000, 3000, 3, _key()), "");
        IZkVotingRollupV2.StoredBatch memory s = _stored(last, next, 1, "");
        vm.prank(operator);
        rollup.commitBatch(last, next);
        rollup.verifyBatch(s, hex"01");
        IZkVotingRollupV2.StoredBatch[] memory bs = new IZkVotingRollupV2.StoredBatch[](1);
        bs[0] = s;
        rollup.executeBatches(bs, new bytes[](1));
        vm.prank(clerk);
        uint32 id2 = rollup.createElection(CONFIG, 4000, 5000, _one(3), _key());

        vm.expectRevert(IZkVotingRollupV2.NotDesertMode.selector);
        rollup.desertExit(id, true, leaf, path1);
        vm.warp(1001 + 3 days);
        rollup.activateDesertMode();

        // A wrong leaf, or a claim of absence, fails.
        leaf[25] = 7;
        vm.expectRevert(IZkVotingRollupV2.BadStateProof.selector);
        rollup.desertExit(id, true, leaf, path1);
        vm.expectRevert(IZkVotingRollupV2.BadStateProof.selector);
        rollup.desertExit(id, false, leaf, path1);
        leaf = _leaf();
        uint256 g = gasleft();
        rollup.desertExit(id, true, leaf, path1);
        emit log_named_uint("desertExit gas", g - gasleft());
        IZkVotingRollupV2.Election memory e = rollup.election(id);
        assertEq(uint8(e.status), uint8(IZkVotingRollupV2.Status.Closed));
        assertEq(e.ballotCount, 125);
        assertEq(
            e.accumulatorDigest, bytes32((uint256(120) << 192) | (uint256(121) << 128) | (uint256(122) << 64) | 123)
        );
        vm.expectRevert(abi.encodeWithSelector(IZkVotingRollupV2.WrongStatus.selector, IZkVotingRollupV2.Status.Closed));
        rollup.desertExit(id, true, leaf, path1);

        // Election 2 is absent from the proven state: cancelled. Its slot cannot be shown
        // present with election 1's leaf.
        vm.expectRevert(IZkVotingRollupV2.BadStateProof.selector);
        rollup.desertExit(id2, true, leaf, path2);
        rollup.desertExit(id2, false, leaf, path2);
        assertEq(uint8(rollup.election(id2).status), uint8(IZkVotingRollupV2.Status.Cancelled));
    }
}
