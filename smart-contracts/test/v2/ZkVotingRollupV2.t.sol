// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {IProofLedger} from "../../src/interfaces/IProofLedger.sol";
import {IZkVotingRollupV2 as I} from "../../src/v2/IZkVotingRollupV2.sol";
import {ZkVotingRollupV2} from "../../src/v2/ZkVotingRollupV2.sol";
import {MockProofLedger} from "../../src/verifiers/MockProofLedger.sol";
import {Base} from "./Base.sol";

contract ZkVotingRollupV2Test is Base {
    // ------------------------------------------------------------- many L2s, apart

    /// Two L2s with their own people, queues and batches; what one does the other never sees.
    function test_l2sDoNotTouchEachOther() public {
        address other = makeAddr("other");
        vm.prank(other);
        uint32 second = rollup.registerL2();
        assertEq(second, l2Id + 1);
        uint32 a = _create(1);
        uint32 b = _createOn(second, other, 1);
        assertEq(a, 1);
        assertEq(b, 1, "each L2 counts its own elections");

        // Neither may act on the other.
        I.NewElection memory e = _new(2);
        bytes[] memory s = _sign(second, e);
        vm.startPrank(admin);
        vm.expectRevert(I.NotClerk.selector);
        rollup.createElection(second, e, s);
        vm.expectRevert(I.NotClerk.selector);
        rollup.registerVoters(second, b, 0, new bytes(32));
        vm.expectRevert(I.NotOperator.selector);
        rollup.commitBatch(second, bytes32(0), _now(), 1, _none());
        vm.expectRevert(I.NotAdmin.selector);
        rollup.setOperator(second, admin, true);
        vm.stopPrank();

        // The first stands still; the second goes on, and only the first can be taken over.
        vm.prank(other);
        uint256 claim = rollup.commitBatch(second, keccak256("s"), _now(), 1, _none());
        batches.say(claim);
        rollup.finalizeBatches(second, 1);
        skip(4 days);
        assertTrue(rollup.isOverdue(l2Id));
        assertFalse(rollup.isOverdue(second));
        assertEq(rollup.getL2(l2Id).finalized, 0);
        assertEq(rollup.getL2(second).finalized, 1);
    }

    /// The same batch has another claim on another L2, contract or chain, so no proof fits two.
    function test_claimsAreBoundToTheirPlace() public {
        _create(1);
        uint256 snapshot = vm.snapshotState();
        uint256 here = _commit(l2Id, 1, _none());
        assertEq(
            here,
            uint256(
                sha256(
                    abi.encodePacked(
                        uint64(block.chainid),
                        rollup,
                        l2Id,
                        uint64(1),
                        _now(),
                        rollup.EMPTY_STATE(),
                        keccak256(abi.encode(l2Id, uint64(1), _none())),
                        bytes32(0),
                        rollup.getRequest(l2Id, 0).chain,
                        bytes32(0)
                    )
                )
            ) & ((1 << 253) - 1)
        );
        vm.revertToState(snapshot);
        vm.chainId(5);
        assertNotEq(here, _commit(l2Id, 1, _none()));
    }

    function test_admin() public {
        address next = makeAddr("next");
        vm.prank(stranger);
        vm.expectRevert(I.NotAdmin.selector);
        rollup.transferAdmin(l2Id, stranger);
        vm.prank(admin);
        rollup.transferAdmin(l2Id, next);
        vm.prank(stranger);
        vm.expectRevert(I.NotPending.selector);
        rollup.acceptAdmin(l2Id);
        assertEq(rollup.getL2(l2Id).admin, admin);
        vm.prank(next);
        rollup.acceptAdmin(l2Id);
        assertEq(rollup.getL2(l2Id).admin, next);
        vm.startPrank(next);
        rollup.setClerk(l2Id, stranger, true);
        rollup.setClerk(l2Id, admin, false);
        rollup.setOperator(l2Id, admin, false);
        vm.expectRevert(I.ZeroAddress.selector);
        rollup.setOperator(l2Id, address(0), true);
        vm.stopPrank();
        assertTrue(rollup.isClerk(l2Id, stranger));
        assertFalse(rollup.isClerk(l2Id, admin));
        vm.expectRevert(I.UnknownL2.selector);
        rollup.getL2(77);
    }

    // ------------------------------------------------------------- elections

    function test_anElectionNeedsEveryGuardian() public {
        I.NewElection memory e = _new(1);
        bytes[] memory s = _sign(l2Id, e);
        bytes memory good = s[1];
        vm.startPrank(admin);
        s[1] = s[0];
        vm.expectRevert(abi.encodeWithSelector(I.NotSigned.selector, e.guardians[1]));
        rollup.createElection(l2Id, e, s);
        s[1] = "";
        vm.expectRevert(abi.encodeWithSelector(I.NotSigned.selector, e.guardians[1]));
        rollup.createElection(l2Id, e, s);
        s[1] = good;
        // Changing anything after they signed.
        e.jointKey[5] = 4611686017353646080; // u = -1/4: another valid key
        vm.expectPartialRevert(I.NotSigned.selector);
        rollup.createElection(l2Id, e, s);
        e.jointKey[5] = 13835058052060938241;
        e.end += 1;
        vm.expectPartialRevert(I.NotSigned.selector);
        rollup.createElection(l2Id, e, s);
        e.end -= 1;
        rollup.createElection(l2Id, e, s);
        // One approval, one election.
        vm.expectRevert(I.AlreadyUsed.selector);
        rollup.createElection(l2Id, e, s);
        vm.stopPrank();
    }

    function test_signaturesAreForOneL2() public {
        vm.prank(admin);
        uint32 second = rollup.registerL2();
        I.NewElection memory e = _new(1);
        bytes[] memory s = _sign(l2Id, e);
        vm.prank(admin);
        vm.expectPartialRevert(I.NotSigned.selector);
        rollup.createElection(second, e, s);
    }

    function test_whatAnElectionMayBe() public {
        I.NewElection memory e;
        for (uint256 i; i < 12; ++i) {
            e = _new(i);
            bytes4 why = I.BadElection.selector;
            if (i == 0) e.start = _now();
            if (i == 1) e.end = e.start;
            if (i == 2) e.leastBallots = 4;
            if (i == 3) e.questionSizes = new uint8[](0);
            if (i == 4) e.questionSizes[0] = 1;
            if (i == 5) e.questionSizes[0] = 7;
            if (i == 6) (e.jointKey[3], why) = (e.jointKey[3] + 1, I.BadKey.selector);
            if (i == 7) (e.jointKey, why) = (_zeros(), I.BadKey.selector);
            if (i == 8) (e.threshold, why) = (1, I.BadGuardians.selector);
            if (i == 9) (e.threshold, why) = (4, I.BadGuardians.selector);
            if (i == 10) {
                (e.guardians[0], e.guardians[1], why) = (e.guardians[1], e.guardians[0], I.BadGuardians.selector);
            }
            if (i == 11) (e.guardians[1], why) = (e.guardians[0], I.BadGuardians.selector);
            bytes[] memory s = _sign(l2Id, e);
            if (i == 10) (s[0], s[1]) = (s[1], s[0]);
            if (i == 11) s[1] = s[0];
            vm.prank(admin);
            vm.expectRevert(why);
            rollup.createElection(l2Id, e, s);
        }
        vm.prank(stranger);
        e = _new(20);
        vm.expectRevert(I.NotClerk.selector);
        rollup.createElection(l2Id, e, new bytes[](3));
    }

    function _zeros() internal pure returns (uint64[10] memory z) {}

    function test_theRoll() public {
        uint32 id = _create(1);
        // 300 entries: two pages, two requests.
        bytes memory entries = new bytes(300 * 32);
        for (uint256 i; i < entries.length; ++i) {
            entries[i] = bytes1(uint8(i % 251));
        }
        vm.startPrank(admin);
        rollup.registerVoters(l2Id, id, 0, entries);
        assertEq(rollup.getL2(l2Id).requests, 3);
        assertEq(rollup.getElection(l2Id, id).pages, 2);
        // A device knows by this which batches have the roll as it is now.
        assertEq(rollup.getElection(l2Id, id).rollRequests, rollup.getL2(l2Id).requests);
        bytes32 chain = rollup.getRequest(l2Id, 0).chain;
        bytes memory page = _slice(entries, 0, 8192);
        chain = sha256(abi.encodePacked(chain, uint32(2), id, uint32(0), sha256(page)));
        assertEq(rollup.getRequest(l2Id, 1).chain, chain);
        page = bytes.concat(_slice(entries, 8192, 44 * 32), new bytes(212 * 32));
        chain = sha256(abi.encodePacked(chain, uint32(2), id, uint32(1), sha256(page)));
        assertEq(rollup.getRequest(l2Id, 2).chain, chain);
        // A page can be replaced, or be the next one; none may be left out.
        rollup.registerVoters(l2Id, id, 1, _slice(entries, 0, 64));
        rollup.registerVoters(l2Id, id, 2, _slice(entries, 0, 64));
        vm.expectRevert(I.BadInput.selector);
        rollup.registerVoters(l2Id, id, 4, _slice(entries, 0, 64));
        vm.expectRevert(I.BadInput.selector);
        rollup.registerVoters(l2Id, id, 0, new bytes(33));
        vm.expectRevert(I.BadInput.selector);
        rollup.registerVoters(l2Id, id, 0, "");
        // From the start on the roll is fixed.
        vm.warp(start);
        vm.expectRevert(I.TooLate.selector);
        rollup.registerVoters(l2Id, id, 0, new bytes(32));
        vm.expectRevert(I.TooLate.selector);
        rollup.cancelElection(l2Id, id);
        vm.stopPrank();
    }

    /// Another clerk of the same L2 keeps their hands off, and so does a dismissed one.
    function test_onlyItsClerkKeepsTheRoll() public {
        uint32 id = _create(1);
        vm.prank(admin);
        rollup.setClerk(l2Id, stranger, true);
        vm.prank(stranger);
        vm.expectRevert(I.NotClerk.selector);
        rollup.registerVoters(l2Id, id, 0, new bytes(32));
        vm.startPrank(admin);
        rollup.setClerk(l2Id, admin, false);
        vm.expectRevert(I.NotClerk.selector);
        rollup.registerVoters(l2Id, id, 0, new bytes(32));
        vm.stopPrank();
    }

    function test_cancel() public {
        uint32 id = _create(1);
        assertEq(rollup.getL2(l2Id).running, 1);
        vm.prank(admin);
        rollup.cancelElection(l2Id, id);
        assertEq(rollup.getL2(l2Id).running, 0);
        vm.warp(end);
        vm.expectRevert(abi.encodeWithSelector(I.WrongStatus.selector, I.Status.Cancelled));
        rollup.closeElection(l2Id, id);
    }

    function test_theResult() public {
        uint32 id = _create(1);
        vm.warp(end - 1);
        vm.expectRevert(I.TooEarly.selector);
        rollup.closeElection(l2Id, id);
        vm.warp(end);
        vm.prank(stranger);
        rollup.closeElection(l2Id, id);
        uint32[8] memory totals = [uint32(1), 2, 3, 4, 2, 0, 0, 0];
        vm.expectRevert(I.UnknownBatch.selector);
        rollup.postResult(l2Id, id, 1, 6, totals);
        _settle(l2Id);
        vm.expectRevert(I.NotProven.selector);
        rollup.postResult(l2Id, id, 1, 6, totals);
        _result(l2Id, id, 1, 6, totals);
        I.Election memory e = rollup.getElection(l2Id, id);
        assertEq(uint8(e.status), uint8(I.Status.Counted));
        assertEq(e.ballots, 6);
        assertEq(
            e.totals, (uint256(1) << 224) | (uint256(2) << 192) | (uint256(3) << 160) | (uint256(4) << 128) | (2 << 96)
        );
        assertEq(rollup.getL2(l2Id).running, 0);
        vm.expectRevert(abi.encodeWithSelector(I.WrongStatus.selector, I.Status.Counted));
        rollup.postResult(l2Id, id, 1, 6, totals);
    }

    function test_tooFewBallotsStayClosed() public {
        uint32 id = _create(1);
        vm.warp(end);
        rollup.closeElection(l2Id, id);
        _settle(l2Id);
        uint32[8] memory none;
        _result(l2Id, id, 1, 4, none);
        assertEq(uint8(rollup.getElection(l2Id, id).status), uint8(I.Status.Withheld));
        assertEq(rollup.getElection(l2Id, id).totals, 0);
    }

    function test_anElectionThatNobodyOpens() public {
        uint32 id = _create(1);
        vm.warp(end);
        rollup.closeElection(l2Id, id);
        vm.expectRevert(I.TooEarly.selector);
        rollup.giveUp(l2Id, id);
        vm.warp(end + 90 days);
        rollup.giveUp(l2Id, id);
        assertEq(uint8(rollup.getElection(l2Id, id).status), uint8(I.Status.Unopened));
        assertEq(rollup.getL2(l2Id).running, 0);
    }

    // ------------------------------------------------------------- ballots sent here

    function test_forceBallot() public {
        uint32 id = _create(1);
        bytes memory ballot = new bytes(640);
        bytes32 z;
        vm.expectRevert(I.TooEarly.selector);
        rollup.forceBallot(l2Id, id, bytes8(uint64(9)), z, z, z, ballot);
        vm.warp(start);
        vm.expectRevert(I.NotProven.selector);
        rollup.forceBallot(l2Id, id, bytes8(uint64(9)), z, z, z, ballot);
        vm.expectRevert(I.BadInput.selector);
        rollup.forceBallot(l2Id, id, bytes8(uint64(9)), z, z, z, new bytes(639));
        vm.prank(stranger);
        uint64 index = _force(l2Id, id, bytes8(uint64(9)));
        bytes32 h = keccak256(abi.encode(bytes8(uint64(9))));
        assertEq(
            rollup.getRequest(l2Id, index).chain,
            sha256(
                abi.encodePacked(rollup.getRequest(l2Id, index - 1).chain, uint32(3), id, bytes8(uint64(9)), h, h, h)
            )
        );
        // One proof is one request: the queue cannot be filled with copies.
        vm.expectRevert(I.AlreadyUsed.selector);
        rollup.forceBallot(l2Id, id, bytes8(uint64(9)), h, h, h, ballot);
        vm.warp(end);
        vm.expectRevert(I.TooLate.selector);
        rollup.forceBallot(l2Id, id, bytes8(uint64(10)), z, z, z, ballot);
    }

    /// The operator cannot count other ballots and leave this one out.
    function test_aForcedBallotCannotBePassedOver() public {
        uint32 id = _create(1);
        vm.warp(start);
        _settle(l2Id);
        _force(l2Id, id, bytes8(uint64(9)));
        // Within the first hour it may still be on its way.
        skip(1 hours);
        _commit(l2Id, 0, _one());
        skip(1);
        vm.prank(admin);
        vm.expectRevert(I.RequestsLeftOut.selector);
        rollup.commitBatch(l2Id, bytes32(0), _now(), 0, _one());
        _commit(l2Id, 1, _one());
    }

    // ------------------------------------------------------------- batches

    function test_batchesInOrder() public {
        _create(1);
        _create(2);
        _create(3);
        uint256 first = _commit(l2Id, 1, _none());
        uint256 second = _commit(l2Id, 2, _none());
        vm.expectRevert(I.NotProven.selector);
        rollup.finalizeBatches(l2Id, 2);
        // The later proof is there first: nothing is final before the earlier one.
        batches.say(second);
        vm.expectRevert(I.NotProven.selector);
        rollup.finalizeBatches(l2Id, 2);
        batches.say(first);
        vm.prank(stranger);
        assertEq(rollup.finalizeBatches(l2Id, 2), 2);
        vm.expectRevert(I.NotProven.selector);
        rollup.finalizeBatches(l2Id, 2);
        vm.expectRevert(I.UnknownBatch.selector);
        rollup.finalizeBatches(l2Id, 3);
        assertEq(rollup.getBatch(l2Id, 2).requests, 3);
    }

    function test_whatABatchMayBe() public {
        _create(1);
        vm.startPrank(admin);
        vm.expectRevert(I.EmptyBatch.selector);
        rollup.commitBatch(l2Id, bytes32(0), _now(), 0, _none());
        vm.expectRevert(I.BadInput.selector);
        rollup.commitBatch(l2Id, bytes32(0), _now(), 2, _none());
        vm.expectRevert(I.BadTime.selector);
        rollup.commitBatch(l2Id, bytes32(0), _now() + 1, 1, _none());
        // Ballots of an old batch would count although they came after the end.
        vm.expectRevert(I.BadTime.selector);
        rollup.commitBatch(l2Id, bytes32(0), _now() - 15 minutes - 1, 1, _one());
        rollup.commitBatch(l2Id, bytes32(0), _now() - 15 minutes, 1, _one());
        vm.expectRevert(I.BadTime.selector);
        rollup.commitBatch(l2Id, bytes32(0), _now() - 16 minutes, 0, _one());
        vm.stopPrank();
    }

    function test_revertBatches() public {
        _create(1);
        _create(2);
        batches.say(_commit(l2Id, 1, _none()));
        uint256 second = _commit(l2Id, 1, _none());
        vm.prank(stranger);
        vm.expectRevert(I.NotOperator.selector);
        rollup.revertBatches(l2Id, 1);
        rollup.finalizeBatches(l2Id, 1);
        vm.startPrank(admin);
        vm.expectRevert(I.UnknownBatch.selector);
        rollup.revertBatches(l2Id, 0);
        rollup.revertBatches(l2Id, 1);
        vm.stopPrank();
        vm.expectRevert(I.UnknownBatch.selector);
        rollup.getBatch(l2Id, 2);
        // The request is free again.
        assertEq(_commit(l2Id, 1, _none()), second);
    }

    // ------------------------------------------------------------- when the operator is gone

    /// After the deadline anyone settles the queue, with proofs; the L2 never freezes, and once
    /// nothing is overdue it goes on as before.
    function test_anyoneCanGoOn() public {
        uint32 id = _create(1);
        _settle(l2Id);
        vm.warp(start);
        _force(l2Id, id, bytes8(uint64(9)));
        // The operator commits a batch that nobody can prove, and disappears.
        _commit(l2Id, 1, _none());
        skip(3 days);
        vm.startPrank(stranger);
        vm.expectRevert(I.NotOperator.selector);
        rollup.revertBatches(l2Id, 1);
        skip(1);
        assertTrue(rollup.isOverdue(l2Id));
        rollup.revertBatches(l2Id, 1);
        // Not without a proof, and not with ordinary ballots.
        vm.expectRevert(I.NotProven.selector);
        rollup.commitBatch(l2Id, keccak256("next"), _now(), 1, _none());
        vm.expectRevert(I.RequestsLeftOut.selector);
        rollup.commitBatch(l2Id, keccak256("next"), _now(), 1, _one());
        vm.stopPrank();
        // Nor may the operator come back and block the way with another one.
        vm.prank(admin);
        vm.expectRevert(I.NotProven.selector);
        rollup.commitBatch(l2Id, keccak256("bad"), _now(), 1, _none());

        uint256 claim = uint256(
            sha256(
                abi.encodePacked(
                    uint64(block.chainid),
                    rollup,
                    l2Id,
                    uint64(2),
                    _now(),
                    rollup.getBatch(l2Id, 1).state,
                    keccak256("next"),
                    rollup.getRequest(l2Id, 0).chain,
                    rollup.getRequest(l2Id, 1).chain,
                    bytes32(0)
                )
            )
        ) & ((1 << 253) - 1);
        batches.say(claim);
        vm.startPrank(stranger);
        assertEq(rollup.commitBatch(l2Id, keccak256("next"), _now(), 1, _none()), claim);
        rollup.finalizeBatches(l2Id, 2);
        vm.stopPrank();
        assertFalse(rollup.isOverdue(l2Id));
        rollup.closeElection(l2Id, id);
        vm.prank(stranger);
        vm.expectRevert(I.NotOperator.selector);
        rollup.commitBatch(l2Id, bytes32(0), _now(), 1, _none());
        _settle(l2Id);
    }

    /// A batch whose proof was checked is not taken back by a stranger, only made final.
    function test_aProvenBatchIsSafe() public {
        _create(1);
        batches.say(_commit(l2Id, 1, _none()));
        skip(4 days);
        vm.startPrank(stranger);
        vm.expectRevert(I.BatchesOpen.selector);
        rollup.revertBatches(l2Id, 0);
        rollup.finalizeBatches(l2Id, 1);
    }

    /// A long queue gets a longer deadline: ten seconds for each request before it.
    function test_theDeadlineGrowsWithTheQueue() public {
        uint32 id = _create(1);
        vm.startPrank(admin);
        for (uint32 i; i < 20; ++i) {
            rollup.registerVoters(l2Id, id, i, new bytes(8192));
        }
        assertEq(rollup.getRequest(l2Id, 0).deadline, _now() + 3 days);
        assertEq(rollup.getRequest(l2Id, 20).deadline, _now() + 3 days + 200);
        skip(1 hours);
        rollup.registerVoters(l2Id, id, 20, new bytes(32));
        assertEq(rollup.getRequest(l2Id, 21).deadline, _now() + 3 days);
    }

    // ------------------------------------------------------------- verifiers

    function test_newVerifiersTakeThirtyDaysAndWaitForElections() public {
        vm.expectRevert(I.NotGovernor.selector);
        rollup.listVersion(batches, forced, results);
        MockProofLedger next = new MockProofLedger();
        vm.prank(governor);
        uint32 v = rollup.listVersion(next, next, next);
        uint32 id = _create(1);
        _settle(l2Id);
        vm.startPrank(admin);
        vm.expectRevert(I.VersionNotReady.selector);
        rollup.adoptVersion(l2Id, v);
        vm.expectRevert(I.UnknownVersion.selector);
        rollup.adoptVersion(l2Id, v + 1);
        skip(30 days);
        vm.expectRevert(I.ElectionsRunning.selector);
        rollup.adoptVersion(l2Id, v);
        vm.stopPrank();
        rollup.closeElection(l2Id, id);
        _settle(l2Id);
        uint32[8] memory none;
        _result(l2Id, id, 2, 0, none);
        vm.prank(stranger);
        vm.expectRevert(I.NotAdmin.selector);
        rollup.adoptVersion(l2Id, v);
        vm.prank(admin);
        rollup.adoptVersion(l2Id, v);
        assertEq(rollup.getL2(l2Id).version, v);
        // New L2s start with it.
        assertEq(rollup.getL2(rollup.registerL2()).version, v);
    }

    /// Whoever can prove the claim 0 has broken a verifier. Then nothing rests on it any more, and
    /// its L2s may move at once, even in the middle of an election.
    function test_aBrokenVerifierIsStopped() public {
        MockProofLedger next = new MockProofLedger();
        vm.prank(governor);
        uint32 v = rollup.listVersion(next, next, next);
        uint32 id = _create(1);
        _settle(l2Id);
        vm.warp(start + 30 days);
        rollup.closeElection(l2Id, id);
        _commit(l2Id, 1, _none());

        vm.expectRevert(I.NotProven.selector);
        rollup.reportBroken(1);
        results.say(0);
        vm.prank(stranger);
        rollup.reportBroken(1);
        assertTrue(rollup.getVersion(1).broken);

        vm.expectRevert(I.VerifierBroken.selector);
        rollup.finalizeBatches(l2Id, 2);
        uint32[8] memory none;
        vm.expectRevert(I.VerifierBroken.selector);
        rollup.postResult(l2Id, id, 1, 0, none);
        vm.startPrank(admin);
        vm.expectRevert(I.VerifierBroken.selector);
        rollup.commitBatch(l2Id, bytes32(0), _now(), 1, _none());
        vm.expectRevert(I.VerifierBroken.selector);
        rollup.adoptVersion(l2Id, 1);
        rollup.adoptVersion(l2Id, v);
        vm.stopPrank();
        assertEq(rollup.getL2(l2Id).committed, 1, "what was not final is made again");
        uint256 claim = _commit(l2Id, 1, _none());
        next.say(claim);
        rollup.finalizeBatches(l2Id, 2);
    }

    function test_governor() public {
        vm.expectRevert(I.NotGovernor.selector);
        rollup.transferGovernor(stranger);
        vm.prank(governor);
        rollup.transferGovernor(stranger);
        vm.expectRevert(I.NotPending.selector);
        rollup.acceptGovernor();
        vm.prank(stranger);
        rollup.acceptGovernor();
        assertEq(rollup.governor(), stranger);
    }

    function test_mocksOnTestChainsOnly() public {
        (IProofLedger b, IProofLedger f, IProofLedger r) = _ledgers();
        vm.chainId(1);
        vm.expectRevert(I.MockOnTestChainsOnly.selector);
        new ZkVotingRollupV2(governor, b, f, r);
        vm.prank(governor);
        vm.expectRevert(I.MockOnTestChainsOnly.selector);
        rollup.listVersion(b, f, r);
    }

    /// It has to fit into a contract.
    function test_size() public {
        emit log_named_uint("bytes of 24,576", address(rollup).code.length);
        assertLe(address(rollup).code.length, 24_576);
    }
}
