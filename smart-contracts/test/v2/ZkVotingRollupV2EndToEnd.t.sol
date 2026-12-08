// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {Test} from "forge-std/Test.sol";

import {FriBatchVerifier} from "../../src/verifiers/fri/FriBatchVerifier.sol";
import {IZkVotingRollupV2} from "../../src/v2/IZkVotingRollupV2.sol";
import {ZkVotingRollupV2} from "../../src/v2/ZkVotingRollupV2.sol";

/// @dev Replays the election the prover service ran (`l1_fixture`, `rollup_v2.json`): the L1
///      requests, then the three batches, each committed from its records alone, verified with
///      its real proof (`proof<n>.bin`) and executed. The rollup sits at the address the
///      prover used (0xab…ab) on Sepolia's chain id, so the commitments L1 rebuilds are the
///      ones the proofs prove.
contract ZkVotingRollupV2EndToEndTest is Test {
    string internal constant DIR = "test/fixtures/l1/";

    ZkVotingRollupV2 internal rollup;
    string internal json;
    address internal governor = makeAddr("governor");
    address internal operator = makeAddr("operator");
    address internal clerk = makeAddr("clerk");

    function setUp() public {
        json = vm.readFile(string.concat(DIR, "rollup_v2.json"));
        vm.chainId(vm.parseJsonUint(json, ".chain_id"));
        address at = vm.parseJsonAddress(json, ".rollup");
        FriBatchVerifier verifier = new FriBatchVerifier();
        deployCodeTo("ZkVotingRollupV2.sol:ZkVotingRollupV2", abi.encode(governor, verifier), at);
        rollup = ZkVotingRollupV2(at);
        vm.startPrank(governor);
        rollup.setOperator(operator, true);
        rollup.setClerk(clerk, true);
        vm.stopPrank();
    }

    function test_genesisIsTheProversEmptyState() public view {
        assertEq(rollup.EMPTY_STATE_ROOT(), vm.parseJsonBytes32(json, ".genesis_root"));
        assertEq(rollup.EMPTY_STATE_ROOT(), vm.parseJsonBytes32(json, ".batch1.prev_root"));
    }

    function test_replayTheProversElection() public {
        uint32 id = _requests();

        IZkVotingRollupV2.StoredBatch memory last =
            IZkVotingRollupV2.StoredBatch(0, 0, 0, rollup.EMPTY_STATE_ROOT(), bytes32(0), bytes32(0));
        last = _settle(last, "batch1", "");
        assertEq(rollup.openPriorityRequests(), 0);

        last = _settle(last, "batch2", "");

        vm.warp(550);
        rollup.closeElection(id);
        bytes[] memory closes = vm.parseJsonBytesArray(json, ".batch3.priority_records");
        last = _settle(last, "batch3", closes[0]);

        IZkVotingRollupV2.Election memory e = rollup.election(id);
        assertEq(uint8(e.status), uint8(IZkVotingRollupV2.Status.Closed));
        assertEq(e.ballotCount, 1);
        assertEq(e.accumulatorDigest, _bytes32(closes[0], 9));
        assertEq(rollup.executedStateRoot(), vm.parseJsonBytes32(json, ".batch3.new_root"));
        assertEq(rollup.totalBatchesExecuted(), 3);
    }

    /// A batch proof settles only the commitment it was made for.
    function test_anotherBatchsProofFails() public {
        _requests();
        IZkVotingRollupV2.NewBatch memory next = _next(".batch1");
        vm.warp(next.timestamp);
        IZkVotingRollupV2.StoredBatch memory genesis =
            IZkVotingRollupV2.StoredBatch(0, 0, 0, rollup.EMPTY_STATE_ROOT(), bytes32(0), bytes32(0));
        vm.recordLogs();
        vm.prank(operator);
        rollup.commitBatch(genesis, next);
        (, bytes32 commitment) = abi.decode(vm.getRecordedLogs()[0].data, (bytes32, bytes32));
        IZkVotingRollupV2.StoredBatch memory s =
            IZkVotingRollupV2.StoredBatch(1, next.timestamp, 3, next.newStateRoot, bytes32(0), commitment);
        vm.expectRevert(IZkVotingRollupV2.InvalidProof.selector);
        rollup.verifyBatch(s, vm.readFileBinary(string.concat(DIR, "proof2.bin")));
        rollup.verifyBatch(s, vm.readFileBinary(string.concat(DIR, "proof1.bin")));
    }

    /// L1 requests: create, then register both voters, before the start (50).
    function _requests() internal returns (uint32 id) {
        vm.warp(40);
        string[] memory limbs = vm.parseJsonStringArray(json, ".election.joint_key");
        uint64[10] memory key;
        for (uint256 i; i < 10; ++i) {
            key[i] = uint64(vm.parseUint(limbs[i]));
        }
        vm.prank(clerk);
        id = rollup.createElection(
            vm.parseJsonBytes32(json, ".election.config"),
            uint32(vm.parseJsonUint(json, ".election.start")),
            uint32(vm.parseJsonUint(json, ".election.cutoff")),
            uint8(vm.parseJsonUint(json, ".election.options")),
            key
        );
        assertEq(id, vm.parseJsonUint(json, ".election.id"));
        vm.prank(clerk);
        rollup.registerVoters(id, vm.parseJsonBytes32Array(json, ".registered"));
    }

    function _next(string memory k) internal view returns (IZkVotingRollupV2.NewBatch memory) {
        return IZkVotingRollupV2.NewBatch({
            newStateRoot: vm.parseJsonBytes32(json, string.concat(k, ".new_root")),
            timestamp: uint64(vm.parseJsonUint(json, string.concat(k, ".timestamp"))),
            priorityRecords: _concat(vm.parseJsonBytesArray(json, string.concat(k, ".priority_records"))),
            ballotRecords: _concat(vm.parseJsonBytesArray(json, string.concat(k, ".ballot_records")))
        });
    }

    function _settle(IZkVotingRollupV2.StoredBatch memory last, string memory b, bytes memory closes)
        internal
        returns (IZkVotingRollupV2.StoredBatch memory s)
    {
        string memory k = string.concat(".", b);
        IZkVotingRollupV2.NewBatch memory next = _next(k);
        assertEq(last.stateRoot, vm.parseJsonBytes32(json, string.concat(k, ".prev_root")), "prev root");
        vm.warp(next.timestamp);

        uint64 number = last.batchNumber + 1;
        vm.recordLogs();
        vm.prank(operator);
        rollup.commitBatch(last, next);
        (, bytes32 commitment) = abi.decode(vm.getRecordedLogs()[0].data, (bytes32, bytes32));
        assertEq(commitment, vm.parseJsonBytes32(json, string.concat(k, ".commitment")), "commitment");

        bytes32 chained;
        if (closes.length != 0) chained = keccak256(abi.encode(bytes32(0), keccak256(closes)));
        s = IZkVotingRollupV2.StoredBatch({
            batchNumber: number,
            timestamp: next.timestamp,
            priorityOperations: uint64(next.priorityRecords.length / 134),
            stateRoot: next.newStateRoot,
            onchainOpsHash: chained,
            commitment: commitment
        });
        bytes memory proof = vm.readFileBinary(string.concat(DIR, "proof", vm.toString(number), ".bin"));
        uint256 g = gasleft();
        rollup.verifyBatch(s, proof);
        emit log_named_uint(string.concat(b, " verifyBatch gas"), g - gasleft());

        IZkVotingRollupV2.StoredBatch[] memory bs = new IZkVotingRollupV2.StoredBatch[](1);
        bs[0] = s;
        bytes[] memory cr = new bytes[](1);
        cr[0] = closes;
        rollup.executeBatches(bs, cr);
    }

    function _concat(bytes[] memory parts) internal pure returns (bytes memory out) {
        for (uint256 i; i < parts.length; ++i) {
            out = abi.encodePacked(out, parts[i]);
        }
    }

    function _bytes32(bytes memory b, uint256 at) internal pure returns (bytes32 v) {
        assembly {
            v := mload(add(add(b, 32), at))
        }
    }
}
