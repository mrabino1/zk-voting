// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {IZkVotingRollup} from "../src/interfaces/IZkVotingRollup.sol";
import {BabyJub} from "../src/libraries/BabyJub.sol";
import {Guardians} from "../src/libraries/Guardians.sol";
import {RollupTest} from "./helpers/RollupTest.sol";

/// @notice The outcome is enforced only as the sum: one decryption of the final accumulator,
///         by a threshold of guardians, above the anonymity floor.
contract ResultsTest is RollupTest {
    function _votes() internal pure returns (uint256[] memory v) {
        v = new uint256[](5);
        (v[0], v[1], v[2], v[3], v[4]) = (0, 2, 2, 1, 2);
    }

    function _expected() internal pure returns (uint256[] memory c) {
        c = new uint256[](3);
        (c[0], c[1], c[2]) = (1, 1, 3);
    }

    function _subset(uint8 a, uint8 b) internal pure returns (uint8[] memory s) {
        s = new uint8[](2);
        (s[0], s[1]) = (a, b);
    }

    function test_EndToEndFinalizesTheSum() public {
        uint32 id = runElection(_votes());
        IZkVotingRollup.ElectionInfo memory e = info(id);
        assertEq(uint8(e.status), uint8(IZkVotingRollup.Status.Closed));
        assertEq(e.ballotCount, 5);

        postShares(id, 1);
        postShares(id, 3);
        rollup.finalizeResult(id, _expected(), _subset(3, 1));

        (uint256[] memory counts, bytes32 resultHash) = rollup.result(id);
        assertEq(counts, _expected());
        assertEq(resultHash, keccak256(abi.encode(block.chainid, address(rollup), id, _expected())));
        assertEq(uint8(info(id).status), uint8(IZkVotingRollup.Status.Finalized));
    }

    function test_PostedSharesAreReadable() public {
        uint32 id = runElection(_votes());
        assertEq(rollup.decryptionShares(id, 1).length, 0);
        postShares(id, 1);
        uint256[2][] memory d = rollup.decryptionShares(id, 1);
        Guardians.Share[] memory s = decryptionShares(id, 1);
        assertEq(d.length, 3);
        assertEq(d[2][0], s[2].dX);
        assertEq(d[2][1], s[2].dY);
    }

    function test_AnyThresholdSubsetOpensTheSameSum() public {
        uint32 id = runElection(_votes());
        postShares(id, 2);
        postShares(id, 3);
        rollup.finalizeResult(id, _expected(), _subset(2, 3));
        (uint256[] memory counts,) = rollup.result(id);
        assertEq(counts, _expected());
    }

    function test_WrongCountsRevertEvenWhenTheyAddUp() public {
        uint32 id = runElection(_votes());
        postShares(id, 1);
        postShares(id, 2);
        uint256[] memory wrong = new uint256[](3);
        (wrong[0], wrong[1], wrong[2]) = (2, 0, 3);
        vm.expectRevert(IZkVotingRollup.DecryptionMismatch.selector);
        rollup.finalizeResult(id, wrong, _subset(1, 2));
    }

    function test_CountsMustAddUpToTheBallotCount() public {
        uint32 id = runElection(_votes());
        uint256[] memory wrong = new uint256[](3);
        (wrong[0], wrong[1], wrong[2]) = (1, 1, 2);
        vm.expectRevert(IZkVotingRollup.CountMismatch.selector);
        rollup.finalizeResult(id, wrong, _subset(1, 2));
    }

    function test_BelowThresholdCannotDecrypt() public {
        uint32 id = runElection(_votes());
        postShares(id, 1);
        uint8[] memory one = new uint8[](1);
        one[0] = 1;
        vm.expectRevert(Guardians.BadSubset.selector);
        rollup.finalizeResult(id, _expected(), one);
        vm.expectRevert(Guardians.BadSubset.selector);
        rollup.finalizeResult(id, _expected(), _subset(1, 2));
    }

    function test_DuplicateGuardianInSubsetReverts() public {
        uint32 id = runElection(_votes());
        postShares(id, 1);
        vm.expectRevert(Guardians.BadSubset.selector);
        rollup.finalizeResult(id, _expected(), _subset(1, 1));
    }

    function test_ThereIsOnlyOneDecryption() public {
        uint32 id = runElection(_votes());
        postShares(id, 1);
        postShares(id, 2);
        rollup.finalizeResult(id, _expected(), _subset(1, 2));
        vm.expectRevert(abi.encodeWithSelector(IZkVotingRollup.WrongStatus.selector, IZkVotingRollup.Status.Finalized));
        rollup.finalizeResult(id, _expected(), _subset(1, 2));
        vm.expectRevert(abi.encodeWithSelector(IZkVotingRollup.WrongStatus.selector, IZkVotingRollup.Status.Finalized));
        rollup.postDecryptionShares(id, 3, new Guardians.Share[](0));
    }

    function test_SharesBeforeCloseAreRefused() public {
        uint32 id = scheduledElection();
        vm.expectRevert(abi.encodeWithSelector(IZkVotingRollup.WrongStatus.selector, IZkVotingRollup.Status.Scheduled));
        rollup.postDecryptionShares(id, 1, new Guardians.Share[](0));
    }

    function test_TurnoutBelowTheFloorIsWithheldForever() public {
        uint256[] memory two = new uint256[](2);
        (two[0], two[1]) = (0, 1);
        uint32 id = runElection(two);
        IZkVotingRollup.ElectionInfo memory e = info(id);
        assertEq(uint8(e.status), uint8(IZkVotingRollup.Status.Withheld));
        assertEq(e.ballotCount, 2);

        vm.expectRevert(abi.encodeWithSelector(IZkVotingRollup.WrongStatus.selector, IZkVotingRollup.Status.Withheld));
        rollup.postDecryptionShares(id, 1, new Guardians.Share[](0));
        uint256[] memory counts = new uint256[](3);
        (counts[0], counts[1]) = (1, 1);
        vm.expectRevert(abi.encodeWithSelector(IZkVotingRollup.WrongStatus.selector, IZkVotingRollup.Status.Withheld));
        rollup.finalizeResult(id, counts, _subset(1, 2));
    }

    function test_ForgedShareIsRejected() public {
        uint32 id = runElection(_votes());
        Guardians.Share[] memory shares = decryptionShares(id, 1);
        shares[1].z = addmod(shares[1].z, 1, ORDER);
        vm.expectRevert(Guardians.BadShares.selector);
        rollup.postDecryptionShares(id, 1, shares);
    }

    /// D = s · c1 + T with a T of order 2 passes the proof whenever the challenge is even, and
    /// would spoil every combination that it is in.
    function test_AShareWithAPartOfSmallOrderIsRejected() public {
        uint32 id = runElection(_votes());
        uint256[4][] memory acc = rollup.accumulator(id);
        Guardians.Share[] memory shares = decryptionShares(id, 2);
        shares[1] = _withSmallOrder(id, 1, [acc[1][0], acc[1][1]]);
        vm.expectRevert(Guardians.BadShares.selector);
        rollup.postDecryptionShares(id, 2, shares);
    }

    /// @dev Guardian 2's share for option `o` plus the point of order 2, with a proof that fits.
    function _withSmallOrder(uint32 id, uint256 o, uint256[2] memory c1)
        internal
        view
        returns (Guardians.Share memory sh)
    {
        uint256 s = secretShare(id, 2);
        (sh.dX, sh.dY) = BabyJub.mul(c1[0], c1[1], s);
        (sh.dX, sh.dY) = BabyJub.add(sh.dX, sh.dY, 0, BabyJub.P - 1);
        for (uint256 t;; ++t) {
            uint256 w = uint256(keccak256(abi.encode(o, t))) % ORDER;
            (sh.aX, sh.aY) = BabyJub.mulBase(w);
            (sh.bX, sh.bY) = BabyJub.mul(c1[0], c1[1], w);
            uint256 e = _challenge(id, o, c1, sh);
            if (e % 2 != 0) continue;
            sh.z = addmod(w, mulmod(e, s, ORDER), ORDER);
            return sh;
        }
    }

    function _challenge(uint32 id, uint256 o, uint256[2] memory c1, Guardians.Share memory sh)
        internal
        view
        returns (uint256)
    {
        uint256[2] memory pk;
        (pk[0], pk[1]) = rollup.guardianPublicShare(id, 2);
        bytes memory head =
            abi.encode(Guardians.DECRYPT_DOMAIN, block.chainid, address(rollup), id, o, uint8(2), pk, c1);
        bytes memory rest = abi.encode([sh.dX, sh.dY], [sh.aX, sh.aY], [sh.bX, sh.bY]);
        return uint256(keccak256(bytes.concat(head, rest))) % ORDER;
    }

    function test_SharesCannotBeReplayedForAnotherGuardian() public {
        uint32 id = runElection(_votes());
        Guardians.Share[] memory shares = decryptionShares(id, 1);
        vm.expectRevert(Guardians.BadShares.selector);
        rollup.postDecryptionShares(id, 2, shares);
    }

    function test_SharesArePostedOnce() public {
        uint32 id = runElection(_votes());
        postShares(id, 1);
        Guardians.Share[] memory shares = decryptionShares(id, 1);
        vm.expectRevert(Guardians.SharesAlreadyPosted.selector);
        rollup.postDecryptionShares(id, 1, shares);
    }

    function test_UnknownGuardianIndexCannotPostShares() public {
        uint32 id = runElection(_votes());
        Guardians.Share[] memory shares = decryptionShares(id, 1);
        vm.expectRevert(Guardians.NotMember.selector);
        rollup.postDecryptionShares(id, 4, shares);
        vm.expectRevert(Guardians.NotMember.selector);
        rollup.postDecryptionShares(id, 0, shares);
    }

    function test_ZeroTurnoutElectionIsWithheld() public {
        IZkVotingRollup.ElectionConfig memory c = defaultConfig();
        vm.recordLogs();
        uint32 id = createElection(c);
        commitAllGuardians(id);
        vm.warp(block.timestamp + Guardians.COMPLAINT_WINDOW);
        rollup.finalizeKey(id);
        vm.warp(c.cutoffTime);
        rollup.closeElection(id);
        recordRequests();
        processQueue("");
        assertEq(uint8(info(id).status), uint8(IZkVotingRollup.Status.Withheld));
    }

    function test_GuardianPublicShareMatchesTheSecretShare() public {
        uint32 id = runElection(_votes());
        for (uint8 j = 1; j <= 3; ++j) {
            (uint256 x, uint256 y) = rollup.guardianPublicShare(id, j);
            uint256 s = secretShare(id, j);
            (uint256 ex, uint256 ey) = BabyJub.mulBase(s);
            assertEq(x, ex);
            assertEq(y, ey);
        }
    }

    // ------------------------------------------------------- several questions

    /// @dev Question 1 has options 0..2, question 2 options 3..4 (yes / no / abstain, then yes / no).
    function _twoQuestions() internal view returns (IZkVotingRollup.ElectionConfig memory c) {
        c = defaultConfig();
        c.questionSizes = sizes2(3, 2);
    }

    function _pair(uint256 a, uint256 b) internal pure returns (uint256[] memory v) {
        v = new uint256[](2);
        (v[0], v[1]) = (a, b);
    }

    /// @dev Five voters, one choice per question (global option indexes).
    function _twoQuestionBallots() internal pure returns (uint256[][] memory b) {
        b = new uint256[][](5);
        b[0] = _pair(0, 3);
        b[1] = _pair(2, 4);
        b[2] = _pair(2, 3);
        b[3] = _pair(1, 3);
        b[4] = _pair(1, 4);
    }

    function _twoQuestionCounts() internal pure returns (uint256[] memory c) {
        c = new uint256[](5);
        (c[0], c[1], c[2], c[3], c[4]) = (1, 2, 2, 3, 2);
    }

    function test_ElectionCommitsItsQuestionLayout() public {
        IZkVotingRollup.ElectionConfig memory c = _twoQuestions();
        vm.expectEmit(true, true, false, false, address(rollup));
        emit IZkVotingRollup.ElectionCreated(1, JURISDICTION, bytes32(0), 0, 0, c.questionSizes, "");
        uint32 id = createElection(c);
        IZkVotingRollup.ElectionInfo memory e = info(id);
        assertEq(e.optionCount, 5);
        assertEq(e.questionStarts, 0x09);
        uint8[] memory sizes = rollup.questionSizes(id);
        assertEq(sizes.length, 2);
        assertEq(sizes[0], 3);
        assertEq(sizes[1], 2);
        // The layout is part of the config, so of the config hash the L2 leaf carries.
        IZkVotingRollup.ElectionConfig memory other = _twoQuestions();
        other.questionSizes = sizes2(2, 3);
        uint32 id2 = createElection(other);
        assertTrue(info(id2).configHash != keccak256(abi.encode(block.chainid, address(rollup), id2, c)));
        assertEq(info(id2).configHash, keccak256(abi.encode(block.chainid, address(rollup), id2, other)));
        assertEq(info(id2).questionStarts, 0x05);
    }

    function test_MultiQuestionElectionFinalizesEachQuestion() public {
        uint32 id = runElection(_twoQuestions(), _twoQuestionBallots());
        assertEq(info(id).ballotCount, 5);
        assertEq(rollup.accumulator(id).length, 5);
        postShares(id, 2);
        postShares(id, 3);
        rollup.finalizeResult(id, _twoQuestionCounts(), _subset(2, 3));
        (uint256[] memory counts,) = rollup.result(id);
        assertEq(counts, _twoQuestionCounts());
        assertEq(uint8(info(id).status), uint8(IZkVotingRollup.Status.Finalized));
    }

    function test_EachQuestionMustAddUpToTheBallotCount() public {
        uint32 id = runElection(_twoQuestions(), _twoQuestionBallots());
        postShares(id, 1);
        postShares(id, 2);
        // Ten votes in all (two per ballot), but six in question 1 and four in question 2.
        uint256[] memory wrong = new uint256[](5);
        (wrong[0], wrong[1], wrong[2], wrong[3], wrong[4]) = (2, 2, 2, 2, 2);
        vm.expectRevert(IZkVotingRollup.CountMismatch.selector);
        rollup.finalizeResult(id, wrong, _subset(1, 2));
        // One count short in the last question.
        wrong = _twoQuestionCounts();
        wrong[4] = 1;
        vm.expectRevert(IZkVotingRollup.CountMismatch.selector);
        rollup.finalizeResult(id, wrong, _subset(1, 2));
        // The flat vector must cover every option of every question.
        vm.expectRevert(IZkVotingRollup.CountMismatch.selector);
        rollup.finalizeResult(id, _expected(), _subset(1, 2));
    }

    /// @dev A vector with two votes in question 1 and none in question 2 has as many 1s as a
    ///      valid ballot. The operator must refuse it (the ballot proof fails); if one slipped
    ///      through, the true totals break the per-question sums and L1 refuses to certify.
    function test_ABallotThatSkipsAQuestionCannotBeCertified() public {
        uint256[][] memory b = _twoQuestionBallots();
        b[3] = _pair(0, 1);
        uint32 id = runElection(_twoQuestions(), b);
        postShares(id, 1);
        postShares(id, 2);
        uint256[] memory truth = new uint256[](5);
        (truth[0], truth[1], truth[2], truth[3], truth[4]) = (2, 2, 2, 2, 2);
        vm.expectRevert(IZkVotingRollup.CountMismatch.selector);
        rollup.finalizeResult(id, truth, _subset(1, 2));
    }
}
