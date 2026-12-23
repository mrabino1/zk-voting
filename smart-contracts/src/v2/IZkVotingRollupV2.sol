// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {IProofLedger} from "../interfaces/IProofLedger.sol";

/// @notice Types, events and errors of `ZkVotingRollupV2` (docs/proposals/ROLLUP-V2.md).
interface IZkVotingRollupV2 {
    enum Status {
        None,
        /// Created. Ballots count from `start` to `end`.
        Open,
        /// Over; its end is queued for L2, then the guardians open the result.
        Closing,
        /// The totals are final.
        Counted,
        /// Over with fewer ballots than `leastBallots`: the totals stay closed.
        Withheld,
        /// Called off by its clerk before the start.
        Cancelled,
        /// No result came within `RESULT_TIME` after the end.
        Unopened
    }

    /// @notice What a clerk proposes and every guardian signs.
    struct NewElection {
        /// Hash of everything voters are shown: questions, options, who may vote.
        bytes32 configHash;
        uint32 start;
        uint32 end;
        /// With fewer ballots the totals are never shown.
        uint32 leastBallots;
        /// Options per question (`BallotLayout`).
        uint8[] questionSizes;
        /// The guardians' joint key on ecGFp5: x, then u.
        uint64[10] jointKey;
        /// How many guardians open the result.
        uint8 threshold;
        /// The guardians' accounts, in ascending order.
        address[] guardians;
        /// Hash of the guardians' ceremony: who dealt what, and each one's public share.
        bytes32 ceremony;
    }

    struct Election {
        Status status;
        uint8 optionCount;
        /// Bit i set when option i opens a question (`BallotLayout`).
        uint8 questionStarts;
        uint8 threshold;
        uint32 start;
        uint32 end;
        uint32 leastBallots;
        /// Known with the result.
        uint32 ballots;
        /// Pages of 256 entries that the roll has.
        uint32 pages;
        /// How many requests the queue had when the roll was last written. A batch that has taken
        /// as many has the roll as it is; after the start it is final. A voter's device votes
        /// with no other: a roll shown to one person only would say whose the ballot is.
        uint64 rollRequests;
        address clerk;
        bytes32 configHash;
        /// Eight totals of 32 bits, option 0 highest.
        uint256 totals;
    }

    /// @notice An L2: a queue of requests, a chain of batches, and the people who run it.
    struct L2 {
        address admin;
        address nextAdmin;
        /// Which verifiers check its proofs.
        uint32 version;
        uint32 elections;
        /// Elections that have no outcome yet.
        uint32 running;
        uint64 requests;
        uint64 committed;
        uint64 finalized;
    }

    struct Request {
        /// sha256 chain over all requests up to this one.
        bytes32 chain;
        uint64 time;
        uint64 deadline;
    }

    struct Batch {
        uint256 claim;
        bytes32 state;
        /// Requests taken by this batch and all before it.
        uint64 requests;
        uint32 time;
    }

    /// @notice A set of verifiers. Any L2 may use it from `from` on.
    struct Version {
        IProofLedger batches;
        uint64 from;
        bool broken;
        IProofLedger forcedBallots;
        IProofLedger results;
    }

    event GovernorTransferStarted(address indexed governor, address indexed pending);
    event GovernorTransferred(address indexed previous, address indexed governor);
    event VersionListed(uint32 indexed version, address batches, address forcedBallots, address results, uint64 from);
    event VersionBroken(uint32 indexed version, address verifier);

    event L2Registered(uint32 indexed l2Id, address indexed admin, uint32 version);
    event AdminTransferStarted(uint32 indexed l2Id, address indexed next);
    event AdminTransferred(uint32 indexed l2Id, address indexed admin);
    event OperatorSet(uint32 indexed l2Id, address indexed operator, bool active);
    event ClerkSet(uint32 indexed l2Id, address indexed clerk, bool active);
    event VersionAdopted(uint32 indexed l2Id, uint32 version);

    /// @notice `index` is the request's place in the L2's queue, for this and the next three.
    event ElectionCreated(uint32 indexed l2Id, uint32 indexed electionId, uint64 index, NewElection election);
    event RollPage(uint32 indexed l2Id, uint32 indexed electionId, uint64 index, uint32 page, bytes entries);
    event ForcedBallot(
        uint32 indexed l2Id,
        uint32 indexed electionId,
        uint64 index,
        bytes8 nullifier,
        bytes32 roll,
        bytes32 key,
        bytes32 commitment,
        bytes ballot
    );
    event ElectionClosing(uint32 indexed l2Id, uint32 indexed electionId, uint64 index);
    event ElectionCancelled(uint32 indexed l2Id, uint32 indexed electionId);
    event ElectionResult(
        uint32 indexed l2Id, uint32 indexed electionId, Status status, uint32 ballots, uint32[8] totals
    );

    /// @notice `requests`: how many the batch took. `records`: its data, enough to rebuild the L2.
    event BatchCommitted(
        uint32 indexed l2Id,
        uint64 indexed number,
        uint32 time,
        uint64 requests,
        bytes32 state,
        uint256 claim,
        bytes[] records
    );
    event BatchFinalized(uint32 indexed l2Id, uint64 indexed number, bytes32 state);
    event BatchesReverted(uint32 indexed l2Id, uint64 last);

    error ZeroAddress();
    error NotGovernor();
    error NotPending();
    error MockOnTestChainsOnly();
    error UnknownVersion();
    error VersionNotReady();
    error VerifierBroken();
    error UnknownL2();
    error NotAdmin();
    error NotOperator();
    error NotClerk();
    error ElectionsRunning();
    error BatchesOpen();
    error BadElection();
    error BadKey();
    error BadGuardians();
    error NotSigned(address guardian);
    error AlreadyUsed();
    error UnknownElection();
    error WrongStatus(Status status);
    error TooEarly();
    error TooLate();
    error BadInput();
    error BadTime();
    error EmptyBatch();
    error RequestsLeftOut();
    error NotProven();
    error UnknownBatch();
}
