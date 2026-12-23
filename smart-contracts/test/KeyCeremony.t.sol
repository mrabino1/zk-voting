// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {IZkVotingRollup} from "../src/interfaces/IZkVotingRollup.sol";
import {BabyJub} from "../src/libraries/BabyJub.sol";
import {Guardians} from "../src/libraries/Guardians.sol";
import {Ops} from "../src/libraries/Ops.sol";
import {RollupTest} from "./helpers/RollupTest.sol";

contract KeyCeremonyTest is RollupTest {
    function test_CreateElectionStartsTheCeremony() public {
        uint32 id = createElection();
        IZkVotingRollup.ElectionInfo memory e = info(id);
        assertEq(id, 1);
        assertEq(uint8(e.status), uint8(IZkVotingRollup.Status.KeyGen));
        assertEq(e.clerk, clerk);
        assertEq(e.guardianCount, 3);
        assertEq(e.threshold, 2);
        (uint256 kx, uint256 ky,,,) = rollup.guardian(id, 2);
        assertEq(kx, guardianKeys[1][0]);
        assertEq(ky, guardianKeys[1][1]);
        assertEq(rollup.totalPriorityRequests(), 0, "nothing reaches the L2 before the key is final");
    }

    function test_OnlyAClerkOfTheJurisdictionCreates() public {
        IZkVotingRollup.ElectionConfig memory c = defaultConfig();
        vm.expectRevert(IZkVotingRollup.NotClerk.selector);
        rollup.createElection(c);
    }

    function test_ElectionConfigIsValidated() public {
        IZkVotingRollup.ElectionConfig memory c = defaultConfig();
        c.questionSizes = sizes1(1);
        _expectBadConfig(c);
        c = defaultConfig();
        c.questionSizes = sizes1(9);
        _expectBadConfig(c);
        c = defaultConfig();
        c.questionSizes = new uint8[](0);
        _expectBadConfig(c);
        c = defaultConfig();
        // A question of one option, after a valid one.
        c.questionSizes = sizes2(3, 1);
        _expectBadConfig(c);
        c = defaultConfig();
        // Two valid questions, nine options in all.
        c.questionSizes = sizes2(5, 4);
        _expectBadConfig(c);
        c = defaultConfig();
        // Five questions of two: ten options, and one question too many.
        c.questionSizes = new uint8[](5);
        for (uint256 q; q < 5; ++q) {
            c.questionSizes[q] = 2;
        }
        _expectBadConfig(c);
        c = defaultConfig();
        c.minBallots = rollup.MIN_BALLOTS() - 1;
        _expectBadConfig(c);
        c = defaultConfig();
        c.startTime = uint64(block.timestamp);
        _expectBadConfig(c);
        c = defaultConfig();
        c.cutoffTime = c.startTime;
        _expectBadConfig(c);

        c = defaultConfig();
        c.threshold = 4;
        vm.expectRevert(Guardians.BadCommittee.selector);
        vm.prank(clerk);
        rollup.createElection(c);

        // Nobody opens a result alone.
        c = defaultConfig();
        c.threshold = 1;
        vm.expectRevert(Guardians.BadCommittee.selector);
        vm.prank(clerk);
        rollup.createElection(c);

        c = defaultConfig();
        c.guardians[2] = c.guardians[0];
        vm.expectRevert(Guardians.BadCommittee.selector);
        vm.prank(clerk);
        rollup.createElection(c);

        c = defaultConfig();
        c.guardians[1] = [uint256(0), 1];
        vm.expectRevert(Guardians.BadCommittee.selector);
        vm.prank(clerk);
        rollup.createElection(c);
    }

    function _expectBadConfig(IZkVotingRollup.ElectionConfig memory c) internal {
        vm.expectRevert(IZkVotingRollup.BadElectionConfig.selector);
        vm.prank(clerk);
        rollup.createElection(c);
    }

    function test_FinalizeKeyQueuesCreateElectionWithTheJointKey() public {
        uint32 id = createElection();
        commitAllGuardians(id);
        vm.warp(block.timestamp + Guardians.COMPLAINT_WINDOW);
        vm.recordLogs();
        rollup.finalizeKey(id);
        recordRequests();

        IZkVotingRollup.ElectionInfo memory e = info(id);
        assertEq(uint8(e.status), uint8(IZkVotingRollup.Status.Scheduled));
        (uint256 jx, uint256 jy) = BabyJub.mulBase(addmod(addmod(coeff(1, 0), coeff(2, 0), ORDER), coeff(3, 0), ORDER));
        assertEq(e.jointKeyX, jx);
        assertEq(e.jointKeyY, jy);

        assertEq(rollup.totalPriorityRequests(), 1);
        assertEq(requestType[0], Ops.CREATE_ELECTION);
        assertEq(
            requestBytes[0],
            abi.encodePacked(
                Ops.CREATE_ELECTION, id, e.configHash, e.startTime, e.cutoffTime, e.optionCount, uint8(1), jx, jy
            )
        );
    }

    function test_FinalizeWaitsForTheComplaintWindow() public {
        uint32 id = createElection();
        commitAllGuardians(id);
        vm.expectRevert(Guardians.TooEarly.selector);
        rollup.finalizeKey(id);
    }

    function test_FinalizeNeedsThresholdOrTimeout() public {
        uint32 id = createElection();
        commitGuardian(id, 1);
        vm.warp(block.timestamp + Guardians.KEYGEN_TIMEOUT);
        vm.expectRevert(Guardians.NotEnoughGuardians.selector);
        rollup.finalizeKey(id);

        // One who is still needed may come late, and the others then have their hour.
        commitGuardian(id, 2);
        vm.expectRevert(Guardians.TooEarly.selector);
        rollup.finalizeKey(id);
        vm.warp(block.timestamp + Guardians.COMPLAINT_WINDOW);
        rollup.finalizeKey(id);
        assertEq(uint8(info(id).status), uint8(IZkVotingRollup.Status.Scheduled), "timeout drops the absent guardian");
    }

    /// A guardian who comes at the last moment and sends nobody a share would otherwise hold a
    /// part of the key that no result can do without.
    function test_ALateGuardianCannotSkipTheComplaintWindow() public {
        uint32 id = createElection();
        commitGuardian(id, 1);
        commitGuardian(id, 2);
        vm.warp(block.timestamp + Guardians.KEYGEN_TIMEOUT - 1);
        commitGuardian(id, 3);
        vm.warp(block.timestamp + 1);
        vm.expectRevert(Guardians.TooEarly.selector);
        rollup.finalizeKey(id);
        // Guardian 1 has no share from 3, and says so in time.
        rollup.openShareDispute(id, 3, 1, sign(id, 1, keccak256(abi.encode("dispute", uint8(3)))));
        vm.warp(block.timestamp + Guardians.COMPLAINT_WINDOW);
        rollup.expireShareDispute(id, 3, 1);
        rollup.finalizeKey(id);
        (uint256 jx, uint256 jy) = BabyJub.mulBase(addmod(coeff(1, 0), coeff(2, 0), ORDER));
        assertEq(info(id).jointKeyX, jx);
        assertEq(info(id).jointKeyY, jy);
    }

    function test_AfterTheTimeoutNobodyJoinsWhoIsNotNeeded() public {
        uint32 id = createElection();
        commitGuardian(id, 1);
        commitGuardian(id, 2);
        vm.warp(block.timestamp + Guardians.KEYGEN_TIMEOUT);
        (uint256[] memory cx, uint256[] memory cy) = commitments(3, 2);
        Guardians.Schnorr memory none;
        vm.expectRevert(Guardians.TooLate.selector);
        rollup.commitGuardian(id, 3, cx, cy, none, none);
        rollup.finalizeKey(id);
    }

    function test_CommitRejectsABadProofOfKnowledge() public {
        uint32 id = createElection();
        (uint256[] memory cx, uint256[] memory cy) = commitments(1, 2);
        Guardians.Schnorr memory pok = pokOf(id, 1, cx, cy);
        pok.z = addmod(pok.z, 1, ORDER);
        vm.expectRevert(Guardians.BadSchnorr.selector);
        rollup.commitGuardian(id, 1, cx, cy, pok, sign(id, 1, keccak256(abi.encode("commit", cx, cy))));
    }

    function test_CommitMustBeSignedByThatGuardian() public {
        uint32 id = createElection();
        (uint256[] memory cx, uint256[] memory cy) = commitments(1, 2);
        Guardians.Schnorr memory pok = pokOf(id, 1, cx, cy);
        // Guardian 2 signs a commitment for slot 1: a relayer cannot take over a slot.
        vm.expectRevert(Guardians.BadSignature.selector);
        rollup.commitGuardian(id, 1, cx, cy, pok, sign(id, 2, keccak256(abi.encode("commit", cx, cy))));
        // A signature over other commitments does not transfer.
        (uint256[] memory ox, uint256[] memory oy) = commitments(3, 2);
        vm.expectRevert(Guardians.BadSignature.selector);
        rollup.commitGuardian(id, 1, cx, cy, pok, sign(id, 1, keccak256(abi.encode("commit", ox, oy))));
    }

    function test_CommitRejectsWrongDegreeAndOffCurvePoints() public {
        uint32 id = createElection();
        Guardians.Schnorr memory none;
        (uint256[] memory cx, uint256[] memory cy) = commitments(1, 3);
        vm.expectRevert(Guardians.BadCommitments.selector);
        rollup.commitGuardian(id, 1, cx, cy, none, none);

        (cx, cy) = commitments(1, 2);
        cy[1] = cy[1] + 1;
        vm.expectRevert(Guardians.BadPoint.selector);
        rollup.commitGuardian(id, 1, cx, cy, none, none);
    }

    function test_CommitOnceAndOnlyKnownIndexes() public {
        uint32 id = createElection();
        commitGuardian(id, 1);
        (uint256[] memory cx, uint256[] memory cy) = commitments(1, 2);
        Guardians.Schnorr memory none;
        vm.expectRevert(Guardians.AlreadyCommitted.selector);
        rollup.commitGuardian(id, 1, cx, cy, none, none);
        vm.expectRevert(Guardians.NotMember.selector);
        rollup.commitGuardian(id, 4, cx, cy, none, none);
        vm.expectRevert(Guardians.NotMember.selector);
        rollup.commitGuardian(id, 0, cx, cy, none, none);
    }

    function test_SignedBadShareExcludesTheDealer() public {
        uint32 id = createElection();
        commitAllGuardians(id);
        uint256 bad = dealtShare(2, 1, 2) + 1;
        rollup.complainShare(id, 2, 1, bad, signShare(id, 2, 1, bad));

        (,, bool committed, bool excluded,) = rollup.guardian(id, 2);
        assertTrue(committed);
        assertTrue(excluded);

        vm.warp(block.timestamp + Guardians.COMPLAINT_WINDOW);
        rollup.finalizeKey(id);
        (uint256 jx, uint256 jy) = BabyJub.mulBase(addmod(coeff(1, 0), coeff(3, 0), ORDER));
        assertEq(info(id).jointKeyX, jx);
        assertEq(info(id).jointKeyY, jy);
    }

    function test_ComplaintAboutAGoodShareFails() public {
        uint32 id = createElection();
        commitAllGuardians(id);
        uint256 good = dealtShare(2, 1, 2);
        vm.expectRevert(Guardians.ComplaintUnfounded.selector);
        rollup.complainShare(id, 2, 1, good, signShare(id, 2, 1, good));
    }

    function test_ComplaintNeedsTheDealersSignatureForThatRecipient() public {
        uint32 id = createElection();
        commitAllGuardians(id);
        uint256 bad = 42;
        vm.expectRevert(Guardians.BadSchnorr.selector);
        rollup.complainShare(id, 2, 1, bad, signShare(id, 3, 1, bad));
        vm.expectRevert(Guardians.BadSchnorr.selector);
        rollup.complainShare(id, 2, 1, bad, signShare(id, 2, 3, bad));
    }

    function test_DisputeMustBeSignedByTheRecipient() public {
        uint32 id = createElection();
        commitAllGuardians(id);
        vm.expectRevert(Guardians.BadSignature.selector);
        rollup.openShareDispute(id, 3, 1, sign(id, 2, keccak256(abi.encode("dispute", uint8(3)))));
    }

    function test_DisputeRevealedCorrectlyKeepsTheDealer() public {
        uint32 id = createElection();
        commitAllGuardians(id);
        rollup.openShareDispute(id, 3, 1, sign(id, 1, keccak256(abi.encode("dispute", uint8(3)))));

        vm.warp(block.timestamp + Guardians.COMPLAINT_WINDOW);
        vm.expectRevert(Guardians.DisputeOpen.selector);
        rollup.finalizeKey(id);

        vm.expectRevert(Guardians.ShareDoesNotOpen.selector);
        rollup.revealShare(id, 3, 1, 5);
        vm.expectRevert(Guardians.NoDispute.selector);
        rollup.revealShare(id, 3, 2, dealtShare(3, 2, 2));

        rollup.revealShare(id, 3, 1, dealtShare(3, 1, 2));
        (,,, bool excluded,) = rollup.guardian(id, 3);
        assertFalse(excluded);
        rollup.finalizeKey(id);
    }

    function test_SilentDealerIsExcludedAfterTheRevealWindow() public {
        uint32 id = createElection();
        commitAllGuardians(id);
        rollup.openShareDispute(id, 3, 1, sign(id, 1, keccak256(abi.encode("dispute", uint8(3)))));
        vm.expectRevert(Guardians.TooEarly.selector);
        rollup.expireShareDispute(id, 3, 1);
        vm.warp(block.timestamp + Guardians.REVEAL_WINDOW);
        rollup.expireShareDispute(id, 3, 1);
        (,,, bool excluded,) = rollup.guardian(id, 3);
        assertTrue(excluded);
        vm.expectRevert(Guardians.NoDispute.selector);
        rollup.expireShareDispute(id, 3, 1);
    }

    /// The signature of a dispute is public. Sent again after the answer, it would put an honest
    /// dealer out who does not answer twice.
    function test_AnAnsweredDisputeCannotBeSentAgain() public {
        uint32 id = createElection();
        commitAllGuardians(id);
        Guardians.Schnorr memory sig = sign(id, 1, keccak256(abi.encode("dispute", uint8(3))));
        rollup.openShareDispute(id, 3, 1, sig);
        rollup.revealShare(id, 3, 1, dealtShare(3, 1, 2));
        vm.prank(makeAddr("outsider"));
        vm.expectRevert(Guardians.AlreadyAsked.selector);
        rollup.openShareDispute(id, 3, 1, sig);
        vm.warp(block.timestamp + Guardians.COMPLAINT_WINDOW);
        rollup.finalizeKey(id);
    }

    /// One recipient's dispute does not take the place of another's.
    function test_EveryRecipientCanAskTheSameDealer() public {
        uint32 id = createElection();
        commitAllGuardians(id);
        for (uint8 r = 1; r <= 2; ++r) {
            rollup.openShareDispute(id, 3, r, sign(id, r, keccak256(abi.encode("dispute", uint8(3)))));
        }
        rollup.revealShare(id, 3, 1, dealtShare(3, 1, 2));
        vm.warp(block.timestamp + Guardians.COMPLAINT_WINDOW);
        vm.expectRevert(Guardians.DisputeOpen.selector);
        rollup.finalizeKey(id);
        rollup.revealShare(id, 3, 2, dealtShare(3, 2, 2));
        rollup.finalizeKey(id);
        (,, uint32 disputed,,) = rollup.committeeState(id);
        assertEq(disputed, 0);
    }

    function test_CeremonyClosesAtStartTime() public {
        uint32 id = createElection();
        vm.warp(info(id).startTime);
        (uint256[] memory cx, uint256[] memory cy) = commitments(1, 2);
        Guardians.Schnorr memory none;
        vm.expectRevert(IZkVotingRollup.TooLate.selector);
        rollup.commitGuardian(id, 1, cx, cy, none, none);
        vm.expectRevert(IZkVotingRollup.TooLate.selector);
        rollup.finalizeKey(id);
    }

    function test_ElectionWithoutAKeyByStartIsHalted() public {
        uint32 id = createElection();
        vm.expectRevert(IZkVotingRollup.TooEarly.selector);
        rollup.haltElection(id);
        vm.warp(info(id).startTime);
        rollup.haltElection(id);
        assertEq(uint8(info(id).status), uint8(IZkVotingRollup.Status.Halted));
    }

    function test_ScheduledElectionCannotBeHalted() public {
        uint32 id = scheduledElection();
        vm.warp(info(id).startTime);
        vm.expectRevert(abi.encodeWithSelector(IZkVotingRollup.WrongStatus.selector, IZkVotingRollup.Status.Scheduled));
        rollup.haltElection(id);
    }
}
