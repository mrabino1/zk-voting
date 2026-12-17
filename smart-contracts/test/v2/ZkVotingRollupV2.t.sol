// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {Test} from "forge-std/Test.sol";

import {MockBatchVerifier} from "../../src/verifiers/MockBatchVerifier.sol";
import {IZkVotingRollupV2} from "../../src/v2/IZkVotingRollupV2.sol";
import {ZkVotingRollupV2} from "../../src/v2/ZkVotingRollupV2.sol";

/// @dev Builds what the operator sends: records in the prover's layout and the commitment
///      the batch proof would prove.
abstract contract V2Base is Test {
    ZkVotingRollupV2 internal rollup;
    address internal governor = makeAddr("governor");
    address internal operator = makeAddr("operator");
    address internal clerk = makeAddr("clerk");

    uint256 internal constant P = 0xFFFFFFFF00000001;

    function _key() internal pure returns (uint64[10] memory k) {
        for (uint256 i; i < 10; ++i) {
            k[i] = uint64(i + 1);
        }
    }

    /// @dev One question of `options` options.
    function _one(uint8 options) internal pure returns (uint8[] memory s) {
        s = new uint8[](1);
        s[0] = options;
    }

    function _two(uint8 a, uint8 b) internal pure returns (uint8[] memory s) {
        s = new uint8[](2);
        (s[0], s[1]) = (a, b);
    }

    /// @dev A one-question election's CREATE record.
    function _createRecord(uint32 id, bytes32 config, uint32 start, uint32 cutoff, uint8 options, uint64[10] memory k)
        internal
        pure
        returns (bytes memory)
    {
        return _createRecord(id, config, start, cutoff, options, 1, k);
    }

    /// @dev type(1) id(4) config(32) start(4) cutoff(4) options(1) questionStarts(1) key(80), zero-padded.
    function _createRecord(
        uint32 id,
        bytes32 config,
        uint32 start,
        uint32 cutoff,
        uint8 options,
        uint8 starts,
        uint64[10] memory k
    ) internal pure returns (bytes memory r) {
        r = abi.encodePacked(uint8(1), id, config, start, cutoff, options, starts);
        for (uint256 i; i < 10; ++i) {
            r = abi.encodePacked(r, k[i]);
        }
        r = abi.encodePacked(r, new bytes(7));
    }

    function _registerRecord(uint32 id, bytes32 c) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(2), id, c, new bytes(97));
    }

    function _closeRecord(uint32 id, uint32 count, bytes32 acc) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(6), id, count, acc, new bytes(93));
    }

    function _ballotRecord(uint32 id, bytes32 nullifier, bytes32 c) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(4), id, nullifier, c, uint8(0));
    }

    function _commitment(
        IZkVotingRollupV2.StoredBatch memory last,
        IZkVotingRollupV2.NewBatch memory next,
        uint64 number
    ) internal view returns (bytes32) {
        bytes32 ops;
        for (uint256 o; o < next.priorityRecords.length; o += 134) {
            ops = sha256(abi.encodePacked(ops, _slice(next.priorityRecords, o, 134)));
        }
        for (uint256 o; o < next.ballotRecords.length; o += 70) {
            ops = sha256(abi.encodePacked(ops, _slice(next.ballotRecords, o, 70)));
        }
        return bytes32(
            uint256(
                sha256(
                    abi.encodePacked(
                        last.stateRoot,
                        next.newStateRoot,
                        number,
                        next.timestamp,
                        uint64(block.chainid),
                        address(rollup),
                        ops
                    )
                )
            ) & ((uint256(1) << 253) - 1)
        );
    }

    function _slice(bytes memory b, uint256 from, uint256 len) internal pure returns (bytes memory s) {
        s = new bytes(len);
        for (uint256 i; i < len; ++i) {
            s[i] = b[from + i];
        }
    }

    function _stored(
        IZkVotingRollupV2.StoredBatch memory last,
        IZkVotingRollupV2.NewBatch memory next,
        uint64 priorityOps,
        bytes memory closes
    ) internal view returns (IZkVotingRollupV2.StoredBatch memory s) {
        bytes32 chained;
        for (uint256 o; o < closes.length; o += 134) {
            chained = keccak256(abi.encode(chained, keccak256(_slice(closes, o, 134))));
        }
        s = IZkVotingRollupV2.StoredBatch({
            batchNumber: last.batchNumber + 1,
            timestamp: next.timestamp,
            priorityOperations: priorityOps,
            stateRoot: next.newStateRoot,
            onchainOpsHash: chained,
            commitment: _commitment(last, next, last.batchNumber + 1)
        });
    }

    function _genesis(bytes32 root) internal pure returns (IZkVotingRollupV2.StoredBatch memory) {
        return IZkVotingRollupV2.StoredBatch(0, 0, 0, root, bytes32(0), bytes32(0));
    }
}

contract ZkVotingRollupV2Test is V2Base {
    MockBatchVerifier internal mock;
    bytes32 internal constant CONFIG = bytes32(uint256(9));
    bytes32 internal constant ALICE =
        bytes32(uint256(0x0000000000000001_0000000000000002_0000000000000003_0000000000000004));

    function setUp() public {
        vm.warp(1000);
        mock = new MockBatchVerifier();
        rollup = new ZkVotingRollupV2(governor, mock, mock);
        vm.startPrank(governor);
        rollup.setOperator(operator, true);
        rollup.setClerk(clerk, true);
        vm.stopPrank();
    }

    function _create() internal returns (uint32 id) {
        vm.prank(clerk);
        id = rollup.createElection(CONFIG, 2000, 3000, _one(3), _key());
    }

    function test_mockVerifierRefusedOnMainnet() public {
        vm.chainId(1);
        vm.expectRevert(IZkVotingRollupV2.MockVerifierOnTestChainsOnly.selector);
        new ZkVotingRollupV2(governor, mock, mock);
    }

    function test_createQueuesTheProversRecord() public {
        bytes memory expected = _createRecord(1, CONFIG, 2000, 3000, 3, _key());
        assertEq(expected.length, 134);
        vm.expectEmit(true, false, false, true);
        emit IZkVotingRollupV2.PriorityRequestQueued(0, 1, expected, uint64(1000 + 3 days));
        uint32 id = _create();
        assertEq(id, 1);
        (bytes32 h,, uint8 t) = rollup.priorityRequests(0);
        assertEq(h, keccak256(expected));
        assertEq(t, 1);
        IZkVotingRollupV2.Election memory e = rollup.election(1);
        assertEq(uint8(e.status), uint8(IZkVotingRollupV2.Status.Open));
        assertEq(e.clerk, clerk);
    }

    function test_createCarriesTheQuestionLayout() public {
        bytes memory expected = _createRecord(1, CONFIG, 2000, 3000, 5, 0x09, _key());
        assertEq(expected.length, 134);
        vm.expectEmit(true, false, false, true);
        emit IZkVotingRollupV2.ElectionCreated(1, CONFIG, 2000, 3000, _two(3, 2));
        vm.expectEmit(true, false, false, true);
        emit IZkVotingRollupV2.PriorityRequestQueued(0, 1, expected, uint64(1000 + 3 days));
        vm.prank(clerk);
        uint32 id = rollup.createElection(CONFIG, 2000, 3000, _two(3, 2), _key());
        IZkVotingRollupV2.Election memory e = rollup.election(id);
        assertEq(e.optionCount, 5);
        assertEq(e.questionStarts, 0x09);
        uint8[] memory sizes = rollup.questionSizes(id);
        assertEq(sizes.length, 2);
        assertEq(sizes[0], 3);
        assertEq(sizes[1], 2);
    }

    function test_createRejectsBadConfig() public {
        uint64[10] memory k = _key();
        vm.startPrank(clerk);
        vm.expectRevert(IZkVotingRollupV2.BadElectionConfig.selector);
        rollup.createElection(CONFIG, 2000, 3000, _one(1), k);
        vm.expectRevert(IZkVotingRollupV2.BadElectionConfig.selector);
        rollup.createElection(CONFIG, 2000, 3000, _one(9), k);
        vm.expectRevert(IZkVotingRollupV2.BadElectionConfig.selector);
        rollup.createElection(CONFIG, 2000, 3000, new uint8[](0), k);
        vm.expectRevert(IZkVotingRollupV2.BadElectionConfig.selector);
        rollup.createElection(CONFIG, 2000, 3000, _two(4, 1), k);
        vm.expectRevert(IZkVotingRollupV2.BadElectionConfig.selector);
        rollup.createElection(CONFIG, 2000, 3000, _two(5, 4), k);
        vm.expectRevert(IZkVotingRollupV2.BadElectionConfig.selector);
        rollup.createElection(CONFIG, 1000, 3000, _one(3), k);
        vm.expectRevert(IZkVotingRollupV2.BadElectionConfig.selector);
        rollup.createElection(CONFIG, 2000, 2000, _one(3), k);
        k[7] = uint64(P);
        vm.expectRevert(IZkVotingRollupV2.BadElectionConfig.selector);
        rollup.createElection(CONFIG, 2000, 3000, _one(3), k);
        vm.stopPrank();
        vm.expectRevert(IZkVotingRollupV2.NotClerk.selector);
        rollup.createElection(CONFIG, 2000, 3000, _one(3), _key());
    }

    function test_registrationRules() public {
        uint32 id = _create();
        bytes32[] memory cs = new bytes32[](1);
        cs[0] = ALICE;
        vm.expectRevert(IZkVotingRollupV2.NotClerk.selector);
        rollup.registerVoters(id, cs);

        vm.prank(clerk);
        rollup.registerVoters(id, cs);
        (bytes32 h,, uint8 t) = rollup.priorityRequests(1);
        assertEq(h, keccak256(_registerRecord(id, ALICE)));
        assertEq(t, 2);

        cs[0] = bytes32(uint256(P) << 192); // a limb that is not canonical
        vm.prank(clerk);
        vm.expectRevert(IZkVotingRollupV2.BadInput.selector);
        rollup.registerVoters(id, cs);

        cs[0] = ALICE;
        vm.warp(2000);
        vm.prank(clerk);
        vm.expectRevert(IZkVotingRollupV2.TooLate.selector);
        rollup.registerVoters(id, cs);
    }

    function test_closeOnlyAfterCutoff() public {
        uint32 id = _create();
        vm.expectRevert(IZkVotingRollupV2.TooEarly.selector);
        rollup.closeElection(id);
        vm.warp(3000);
        rollup.closeElection(id);
        assertEq(uint8(rollup.election(id).status), uint8(IZkVotingRollupV2.Status.Closing));
        vm.expectRevert(
            abi.encodeWithSelector(IZkVotingRollupV2.WrongStatus.selector, IZkVotingRollupV2.Status.Closing)
        );
        rollup.closeElection(id);
    }

    /// Create + register, a ballot, then CLOSE: commit, verify and execute each.
    function test_lifeCycle() public {
        uint32 id = _create();
        bytes32[] memory cs = new bytes32[](1);
        cs[0] = ALICE;
        vm.prank(clerk);
        rollup.registerVoters(id, cs);

        IZkVotingRollupV2.StoredBatch memory last = _genesis(rollup.EMPTY_STATE_ROOT());
        IZkVotingRollupV2.NewBatch memory next = IZkVotingRollupV2.NewBatch({
            newStateRoot: bytes32(uint256(11)),
            timestamp: 1000,
            priorityRecords: abi.encodePacked(
                _createRecord(id, CONFIG, 2000, 3000, 3, _key()), _registerRecord(id, ALICE)
            ),
            ballotRecords: ""
        });
        last = _settle(last, next, 2, "");
        assertEq(rollup.openPriorityRequests(), 0);

        vm.warp(2500);
        next = IZkVotingRollupV2.NewBatch({
            newStateRoot: bytes32(uint256(22)),
            timestamp: 2500,
            priorityRecords: "",
            ballotRecords: _ballotRecord(id, bytes32(uint256(5)), ALICE)
        });
        last = _settle(last, next, 0, "");

        vm.warp(3100);
        rollup.closeElection(id);
        bytes memory close = _closeRecord(id, 1, bytes32(uint256(0xacc)));
        next = IZkVotingRollupV2.NewBatch({
            newStateRoot: bytes32(uint256(33)), timestamp: 3100, priorityRecords: close, ballotRecords: ""
        });
        last = _settle(last, next, 1, close);

        IZkVotingRollupV2.Election memory e = rollup.election(id);
        assertEq(uint8(e.status), uint8(IZkVotingRollupV2.Status.Closed));
        assertEq(e.ballotCount, 1);
        assertEq(e.accumulatorDigest, bytes32(uint256(0xacc)));
        assertEq(rollup.executedStateRoot(), bytes32(uint256(33)));
        assertEq(rollup.totalBatchesExecuted(), 3);
    }

    function _settle(
        IZkVotingRollupV2.StoredBatch memory last,
        IZkVotingRollupV2.NewBatch memory next,
        uint64 priorityOps,
        bytes memory closes
    ) internal returns (IZkVotingRollupV2.StoredBatch memory s) {
        s = _stored(last, next, priorityOps, closes);
        vm.prank(operator);
        rollup.commitBatch(last, next);
        rollup.verifyBatch(s, hex"01");
        IZkVotingRollupV2.StoredBatch[] memory bs = new IZkVotingRollupV2.StoredBatch[](1);
        bs[0] = s;
        bytes[] memory cr = new bytes[](1);
        cr[0] = closes;
        rollup.executeBatches(bs, cr);
    }

    function test_priorityRecordsMustMatchTheQueue() public {
        uint32 id = _create();
        IZkVotingRollupV2.StoredBatch memory last = _genesis(rollup.EMPTY_STATE_ROOT());
        // Another config than the one queued.
        IZkVotingRollupV2.NewBatch memory next = IZkVotingRollupV2.NewBatch({
            newStateRoot: bytes32(uint256(1)),
            timestamp: 1000,
            priorityRecords: _createRecord(id, bytes32(uint256(8)), 2000, 3000, 3, _key()),
            ballotRecords: ""
        });
        vm.startPrank(operator);
        vm.expectRevert(IZkVotingRollupV2.PriorityOpMismatch.selector);
        rollup.commitBatch(last, next);
        // More records than requests.
        next.priorityRecords =
            abi.encodePacked(_createRecord(id, CONFIG, 2000, 3000, 3, _key()), _registerRecord(id, ALICE));
        vm.expectRevert(IZkVotingRollupV2.MissingPriorityOps.selector);
        rollup.commitBatch(last, next);
        // A forced ballot record in the ballot lane that L1 never queued.
        next.priorityRecords = "";
        next.ballotRecords = abi.encodePacked(uint8(5), id, bytes32(0), ALICE, uint8(1));
        vm.expectRevert(IZkVotingRollupV2.PriorityOpMismatch.selector);
        rollup.commitBatch(last, next);
        vm.stopPrank();
    }

    function test_badProofAndOrdering() public {
        IZkVotingRollupV2.StoredBatch memory last = _genesis(rollup.EMPTY_STATE_ROOT());
        IZkVotingRollupV2.NewBatch memory next = IZkVotingRollupV2.NewBatch(bytes32(uint256(1)), 1000, "", "");
        IZkVotingRollupV2.StoredBatch memory s = _stored(last, next, 0, "");
        vm.prank(operator);
        rollup.commitBatch(last, next);
        vm.expectRevert(IZkVotingRollupV2.InvalidProof.selector);
        rollup.verifyBatch(s, hex"00");
        IZkVotingRollupV2.StoredBatch[] memory bs = new IZkVotingRollupV2.StoredBatch[](1);
        bs[0] = s;
        vm.expectRevert(IZkVotingRollupV2.BatchNotVerified.selector);
        rollup.executeBatches(bs, new bytes[](1));
        s.commitment = bytes32(uint256(s.commitment) ^ 1);
        vm.expectRevert(IZkVotingRollupV2.BadStoredBatch.selector);
        rollup.verifyBatch(s, hex"01");
    }

    function test_timestampBounds() public {
        IZkVotingRollupV2.StoredBatch memory last = _genesis(rollup.EMPTY_STATE_ROOT());
        IZkVotingRollupV2.NewBatch memory next = IZkVotingRollupV2.NewBatch(bytes32(uint256(1)), 1001, "", "");
        vm.startPrank(operator);
        vm.expectRevert(IZkVotingRollupV2.BadTimestamp.selector);
        rollup.commitBatch(last, next);
        next.timestamp = 1000 - 15 minutes - 1;
        vm.warp(1000);
        vm.expectRevert(IZkVotingRollupV2.BadTimestamp.selector);
        rollup.commitBatch(last, next);
        vm.stopPrank();
    }

    function test_revertRestoresTheQueueCursor() public {
        uint32 id = _create();
        IZkVotingRollupV2.StoredBatch memory last = _genesis(rollup.EMPTY_STATE_ROOT());
        IZkVotingRollupV2.NewBatch memory next = IZkVotingRollupV2.NewBatch({
            newStateRoot: bytes32(uint256(1)),
            timestamp: 1000,
            priorityRecords: _createRecord(id, CONFIG, 2000, 3000, 3, _key()),
            ballotRecords: ""
        });
        vm.startPrank(operator);
        rollup.commitBatch(last, next);
        assertEq(rollup.totalCommittedPriorityRequests(), 1);
        rollup.revertBatches(last);
        assertEq(rollup.totalCommittedPriorityRequests(), 0);
        assertEq(rollup.totalBatchesCommitted(), 0);
        rollup.commitBatch(last, next); // the same request can be committed again
        vm.stopPrank();
    }

    function test_desertModeAfterExpiry() public {
        vm.expectRevert(IZkVotingRollupV2.NoExpiredRequest.selector);
        rollup.activateDesertMode();
        _create();
        vm.warp(1000 + 3 days);
        vm.expectRevert(IZkVotingRollupV2.NoExpiredRequest.selector);
        rollup.activateDesertMode();
        vm.warp(1001 + 3 days);
        rollup.activateDesertMode();
        assertTrue(rollup.desertMode());
        vm.prank(clerk);
        vm.expectRevert(IZkVotingRollupV2.DesertMode.selector);
        rollup.createElection(CONFIG, 1e6, 2e6, _one(3), _key());
    }

    function test_governance() public {
        address next = makeAddr("next");
        vm.prank(governor);
        rollup.transferGovernor(next);
        vm.expectRevert(IZkVotingRollupV2.NotPendingGovernor.selector);
        rollup.acceptGovernor();
        vm.prank(next);
        rollup.acceptGovernor();
        assertEq(rollup.governor(), next);
        vm.expectRevert(IZkVotingRollupV2.NotGovernor.selector);
        vm.prank(governor);
        rollup.setOperator(operator, false);
    }
}
