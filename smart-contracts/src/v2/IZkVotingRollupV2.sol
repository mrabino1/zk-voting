// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

/// @notice Types, events and errors of `ZkVotingRollupV2` (docs/proposals/ROLLUP-V2.md).
interface IZkVotingRollupV2 {
    enum Status {
        None,
        /// Created; open on L2 from `startTime` to `cutoffTime`.
        Open,
        /// CLOSE queued, waiting for a batch.
        Closing,
        /// CLOSE executed (or, in desert mode, the election closed from the last proven
        /// state): the ballot count and accumulator digest are final.
        Closed,
        /// Desert mode: the last proven state never held the election (its CREATE never ran).
        Cancelled
    }

    struct Election {
        Status status;
        /// Total options over all questions.
        uint8 optionCount;
        /// Bit i set when option i opens a question (`BallotLayout`).
        uint8 questionStarts;
        uint32 startTime;
        uint32 cutoffTime;
        uint32 ballotCount;
        address clerk;
        bytes32 configHash;
        /// Poseidon digest of the final ElGamal sums (ecGFp5), from the CLOSE record.
        bytes32 accumulatorDigest;
        /// Poseidon(joint key, option count, question starts): the election key voter proofs
        /// commit to, so a voter proof is bound to the ballot layout.
        bytes32 electionKey;
    }

    struct PriorityRequest {
        /// keccak256 of the record the batch must carry (CLOSE: of its type and id only).
        bytes32 recordHash;
        uint64 expiration;
        uint8 opType;
    }

    /// @notice A committed batch, as `storedBatchHashes` commits to it.
    struct StoredBatch {
        uint64 batchNumber;
        uint64 timestamp;
        uint64 priorityOperations;
        /// The L2 state root after the batch: four Goldilocks elements, big-endian.
        bytes32 stateRoot;
        /// Chained keccak256 of the batch's CLOSE records, applied by `executeBatches`.
        bytes32 onchainOpsHash;
        /// The value the batch proof is checked against.
        bytes32 commitment;
    }

    /// @notice A batch to commit. Records are in the order the circuit chains them: the
    ///         priority lane (134-byte records, the queue's next requests in order), then the
    ///         ballot lane (70-byte records).
    struct NewBatch {
        bytes32 newStateRoot;
        uint64 timestamp;
        bytes priorityRecords;
        bytes ballotRecords;
    }

    event GovernorTransferStarted(address indexed governor, address indexed pending);
    event GovernorTransferred(address indexed previous, address indexed governor);
    event OperatorSet(address indexed operator, bool active);
    event ClerkSet(address indexed clerk, bool active);
    event ElectionCreated(
        uint32 indexed electionId, bytes32 configHash, uint32 startTime, uint32 cutoffTime, uint8[] questionSizes
    );
    event CloseRequested(uint32 indexed electionId);
    event ElectionClosed(uint32 indexed electionId, uint32 ballotCount, bytes32 accumulatorDigest);
    event PriorityRequestQueued(uint64 indexed requestId, uint8 opType, bytes record, uint64 expiration);
    event BatchCommitted(uint64 indexed batchNumber, bytes32 stateRoot, bytes32 commitment);
    event BatchVerified(uint64 indexed batchNumber);
    event BatchExecuted(uint64 indexed batchNumber, bytes32 stateRoot);
    event BatchesReverted(uint64 lastBatch);
    event DesertModeActivated(uint64 expiredRequestId);
    /// @notice A forced ballot, verified and queued. The operator applies `ciphertexts` (each
    ///         option's two ecGFp5 points, ten limbs each) or proves why it rejects them.
    event ForcedBallotQueued(
        uint64 indexed requestId,
        uint32 indexed electionId,
        bytes32 nullifier,
        bytes32 eligibleRoot,
        bytes32 commitment,
        uint64[] ciphertexts
    );
    event DesertExit(uint32 indexed electionId, Status status);

    error ZeroAddress();
    error NotGovernor();
    error NotPendingGovernor();
    error NotOperator();
    error NotClerk();
    error DesertMode();
    error MockVerifierOnTestChainsOnly();
    error BadElectionConfig();
    error BadInput();
    error UnknownElection();
    error WrongStatus(Status status);
    error TooEarly();
    error TooLate();
    error BadStoredBatch();
    error BadTimestamp();
    error BadRecords();
    error MissingPriorityOps();
    error PriorityOpMismatch();
    error BatchNotCommitted();
    error BatchNotVerified();
    error InvalidProof();
    error OnchainOpsMismatch();
    error CannotRevertExecuted();
    error NoExpiredRequest();
    error NotDesertMode();
    error BadCiphertexts();
    error BadStateProof();
}
