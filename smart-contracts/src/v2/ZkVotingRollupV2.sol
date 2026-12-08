// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {IBatchVerifier} from "../interfaces/IBatchVerifier.sol";
import {IZkVotingRollupV2} from "./IZkVotingRollupV2.sol";

/// @title ZkVotingRollupV2
/// @notice The v2 rollup (docs/proposals/ROLLUP-V2.md): Goldilocks state, ecGFp5 ballots, and
///         one Plonky2 validity proof per batch, checked directly with FRI (`FriBatchVerifier`).
///         Nothing on L1 touches the ballot curve. L1 keeps time, roles and the queue; the batch
///         proof covers every state change, and L1 rebuilds the batch commitment from the
///         records the batch carries:
///
///           ops_0 = 0;  ops_{i+1} = sha256(ops_i || record_i)
///           commitment = sha256(prevRoot newRoot batchNumber(8) timestamp(8) chainId(8)
///                               rollup(20) ops) & (2^253 - 1)
///
///         as voting_node/prover (`state::batch_commitment`, `commitment.rs`) proves it.
///
/// @dev FIRST SLICE, NOT FOR DEPLOYMENT. Built: elections created with their joint key (the
///      prover's CREATE still carries it), registration and disqualification before the start,
///      CLOSE after the cutoff, L2 ballots, the batch life cycle (commit, verify, execute,
///      revert) and entering desert mode. Not built yet (ROLLUP-V2 §4–§6): forced ballots (no
///      censorship escape for ballots yet), the guardian ceremony and the TALLY result, desert
///      exits (a Goldilocks Poseidon `DesertVerifier`), and jurisdictions.
contract ZkVotingRollupV2 is IZkVotingRollupV2 {
    /// @notice An L1 request must be in an executed batch within this time, or desert mode opens.
    uint256 public constant PRIORITY_EXPIRATION = 3 days;
    /// @notice A batch timestamp may trail the L1 block by at most this much.
    uint256 public constant MAX_TIMESTAMP_LAG = 15 minutes;
    uint8 public constant MAX_OPTIONS = 8;

    /// @notice The empty L2 state: the root of an all-empty depth-32 election tree
    ///         (`SparseTree::new(32).root()` in voting_node/prover).
    bytes32 public constant EMPTY_STATE_ROOT = 0xe479b9bb36c3fc43b1e4dac93c0cde8e29332a714327ba72d65af5933a094e83;

    // Record types and sizes (`voting_node/prover/src/state.rs`).
    uint8 internal constant OP_CREATE = 1;
    uint8 internal constant OP_REGISTER = 2;
    uint8 internal constant OP_DISQUALIFY = 3;
    uint8 internal constant OP_BALLOT = 4;
    uint8 internal constant OP_CLOSE = 6;
    uint256 internal constant PRIORITY_RECORD_BYTES = 134;
    uint256 internal constant BALLOT_RECORD_BYTES = 70;

    uint256 internal constant GOLDILOCKS = 0xFFFFFFFF00000001;
    uint256 internal constant COMMITMENT_MASK = (uint256(1) << 253) - 1;

    IBatchVerifier public immutable batchVerifier;

    address public governor;
    address public pendingGovernor;
    mapping(address => bool) public isOperator;
    mapping(address => bool) public isClerk;

    uint32 public electionCount;
    mapping(uint32 => Election) private _elections;

    mapping(uint64 => PriorityRequest) public priorityRequests;
    /// @notice Oldest request not yet in an executed batch.
    uint64 public firstPriorityRequestId;
    uint64 public totalPriorityRequests;
    /// @notice Requests already carried by a committed batch.
    uint64 public totalCommittedPriorityRequests;

    mapping(uint64 => bytes32) public storedBatchHashes;
    mapping(uint64 => uint64) private _committedPriorityAfter;
    uint64 public totalBatchesCommitted;
    uint64 public totalBatchesVerified;
    uint64 public totalBatchesExecuted;
    bytes32 public executedStateRoot;
    bool public desertMode;

    modifier onlyGovernor() {
        if (msg.sender != governor) revert NotGovernor();
        _;
    }

    modifier onlyOperator() {
        if (!isOperator[msg.sender]) revert NotOperator();
        _;
    }

    modifier notDesert() {
        if (desertMode) revert DesertMode();
        _;
    }

    constructor(address governor_, IBatchVerifier batchVerifier_) {
        if (governor_ == address(0) || address(batchVerifier_) == address(0)) revert ZeroAddress();
        if (batchVerifier_.isMock() && !mockVerifierAllowed(block.chainid)) revert MockVerifierOnTestChainsOnly();
        governor = governor_;
        batchVerifier = batchVerifier_;
        executedStateRoot = EMPTY_STATE_ROOT;
        StoredBatch memory genesis = StoredBatch({
            batchNumber: 0,
            timestamp: 0,
            priorityOperations: 0,
            stateRoot: EMPTY_STATE_ROOT,
            onchainOpsHash: bytes32(0),
            commitment: bytes32(0)
        });
        storedBatchHashes[0] = keccak256(abi.encode(genesis));
        emit BatchCommitted(0, EMPTY_STATE_ROOT, bytes32(0));
        emit BatchExecuted(0, EMPTY_STATE_ROOT);
    }

    /// @notice Chains where a mock batch verifier may settle: the local chain (31337) and the
    ///         Sepolia (11155111) and Hoodi (560048) testnets. Trusted settlement only.
    function mockVerifierAllowed(uint256 chainId) public pure returns (bool) {
        return chainId == 31337 || chainId == 11155111 || chainId == 560048;
    }

    // =============================================================== governance

    function transferGovernor(address next) external onlyGovernor {
        if (next == address(0)) revert ZeroAddress();
        pendingGovernor = next;
        emit GovernorTransferStarted(governor, next);
    }

    function acceptGovernor() external {
        if (msg.sender != pendingGovernor) revert NotPendingGovernor();
        emit GovernorTransferred(governor, msg.sender);
        governor = msg.sender;
        pendingGovernor = address(0);
    }

    function setOperator(address operator, bool active) external onlyGovernor {
        if (operator == address(0)) revert ZeroAddress();
        isOperator[operator] = active;
        emit OperatorSet(operator, active);
    }

    /// @notice Clerks create elections and keep their rolls.
    function setClerk(address clerk, bool active) external onlyGovernor {
        if (clerk == address(0)) revert ZeroAddress();
        isClerk[clerk] = active;
        emit ClerkSet(clerk, active);
    }

    // ================================================================ elections

    /// @notice Create an election with its joint ElGamal key on ecGFp5 (ten Goldilocks limbs:
    ///         x then y, each five coefficients). Queues CREATE.
    /// @dev The circuit refuses a key that is not on the curve, and a CREATE it cannot prove
    ///      stalls the queue, so clerks are trusted to pass a real key. ROLLUP-V2 §4 moves the
    ///      key to a KEY op proved from the guardians' commitments.
    function createElection(
        bytes32 configHash,
        uint32 startTime,
        uint32 cutoffTime,
        uint8 optionCount,
        uint64[10] calldata jointKey
    ) external notDesert returns (uint32 electionId) {
        if (!isClerk[msg.sender]) revert NotClerk();
        if (optionCount < 2 || optionCount > MAX_OPTIONS || startTime <= block.timestamp || cutoffTime <= startTime) {
            revert BadElectionConfig();
        }
        bytes memory key;
        for (uint256 i; i < 10; ++i) {
            if (jointKey[i] >= GOLDILOCKS) revert BadElectionConfig();
            key = abi.encodePacked(key, jointKey[i]);
        }
        electionId = ++electionCount;
        _elections[electionId] = Election({
            status: Status.Open,
            optionCount: optionCount,
            startTime: startTime,
            cutoffTime: cutoffTime,
            ballotCount: 0,
            clerk: msg.sender,
            configHash: configHash,
            accumulatorDigest: bytes32(0)
        });
        emit ElectionCreated(electionId, configHash, startTime, cutoffTime, optionCount);
        // type(1) id(4) config(32) start(8) cutoff(8) options(1) jointKey(80): 134 bytes.
        _enqueue(
            OP_CREATE,
            abi.encodePacked(
                OP_CREATE, electionId, configHash, uint64(startTime), uint64(cutoffTime), optionCount, key
            ),
            false
        );
    }

    /// @notice Register identity commitments (Goldilocks digests) before the election starts.
    ///         One REGISTER request each. A commitment already registered or disqualified
    ///         changes nothing on L2.
    function registerVoters(uint32 electionId, bytes32[] calldata commitments) external notDesert {
        _beforeStart(electionId);
        if (commitments.length == 0) revert BadInput();
        for (uint256 i; i < commitments.length; ++i) {
            bytes32 c = commitments[i];
            if (c == bytes32(0) || !_isDigest(c)) revert BadInput();
            _enqueue(OP_REGISTER, abi.encodePacked(OP_REGISTER, electionId, c, new bytes(97)), false);
        }
    }

    /// @notice Disqualify a commitment before the election starts (its roll entry is cleared).
    function disqualify(uint32 electionId, bytes32 commitment, uint16 reasonCode) external notDesert {
        _beforeStart(electionId);
        if (commitment == bytes32(0) || !_isDigest(commitment)) revert BadInput();
        _enqueue(
            OP_DISQUALIFY, abi.encodePacked(OP_DISQUALIFY, electionId, commitment, reasonCode, new bytes(95)), false
        );
    }

    /// @notice After the cutoff, anyone may queue CLOSE. Its record brings back the ballot count
    ///         and the accumulator digest, stored when the batch executes.
    function closeElection(uint32 electionId) external notDesert {
        Election storage e = _election(electionId);
        if (e.status != Status.Open) revert WrongStatus(e.status);
        if (block.timestamp < e.cutoffTime) revert TooEarly();
        e.status = Status.Closing;
        emit CloseRequested(electionId);
        _enqueue(OP_CLOSE, abi.encodePacked(OP_CLOSE, electionId), true);
    }

    // =================================================================== batches

    function commitBatch(StoredBatch calldata last, NewBatch calldata next) external onlyOperator notDesert {
        uint64 number = totalBatchesCommitted + 1;
        if (_hash(last) != storedBatchHashes[number - 1] || last.batchNumber != number - 1) revert BadStoredBatch();
        if (
            next.timestamp < last.timestamp || next.timestamp > block.timestamp
                || next.timestamp + MAX_TIMESTAMP_LAG < block.timestamp
        ) revert BadTimestamp();

        (uint64 priorityOps, bytes32 ops, bytes32 onchainOpsHash) = _priorityLane(next.priorityRecords);
        ops = _ballotLane(next.ballotRecords, ops);
        bytes32 commitment = bytes32(
            uint256(
                sha256(
                    abi.encodePacked(
                        last.stateRoot,
                        next.newStateRoot,
                        number,
                        next.timestamp,
                        uint64(block.chainid),
                        address(this),
                        ops
                    )
                )
            ) & COMMITMENT_MASK
        );
        StoredBatch memory stored = StoredBatch({
            batchNumber: number,
            timestamp: next.timestamp,
            priorityOperations: priorityOps,
            stateRoot: next.newStateRoot,
            onchainOpsHash: onchainOpsHash,
            commitment: commitment
        });
        storedBatchHashes[number] = keccak256(abi.encode(stored));
        totalCommittedPriorityRequests += priorityOps;
        _committedPriorityAfter[number] = totalCommittedPriorityRequests;
        totalBatchesCommitted = number;
        emit BatchCommitted(number, next.newStateRoot, commitment);
    }

    /// @param proof The batch's last-layer proof (`FriBatchVerifier`: the prover service's `seal`).
    function verifyBatch(StoredBatch calldata batch, bytes calldata proof) external notDesert {
        uint64 number = totalBatchesVerified + 1;
        if (batch.batchNumber != number || number > totalBatchesCommitted) revert BatchNotCommitted();
        if (_hash(batch) != storedBatchHashes[number]) revert BadStoredBatch();
        if (!batchVerifier.verifyProof(proof, uint256(batch.commitment))) revert InvalidProof();
        totalBatchesVerified = number;
        emit BatchVerified(number);
    }

    /// @param closeRecords Per batch, its CLOSE records concatenated, as committed.
    function executeBatches(StoredBatch[] calldata batches, bytes[] calldata closeRecords) external notDesert {
        if (batches.length != closeRecords.length) revert BadInput();
        for (uint256 i; i < batches.length; ++i) {
            StoredBatch calldata batch = batches[i];
            uint64 number = totalBatchesExecuted + 1;
            if (batch.batchNumber != number) revert BadStoredBatch();
            if (number > totalBatchesVerified) revert BatchNotVerified();
            if (_hash(batch) != storedBatchHashes[number]) revert BadStoredBatch();
            if (_applyCloses(closeRecords[i]) != batch.onchainOpsHash) revert OnchainOpsMismatch();

            uint64 first = firstPriorityRequestId;
            uint64 end = first + batch.priorityOperations;
            for (uint64 id = first; id < end; ++id) {
                delete priorityRequests[id];
            }
            firstPriorityRequestId = end;
            totalBatchesExecuted = number;
            executedStateRoot = batch.stateRoot;
            emit BatchExecuted(number, batch.stateRoot);
        }
    }

    function revertBatches(StoredBatch calldata newLast) external onlyOperator notDesert {
        uint64 keep = newLast.batchNumber;
        if (keep < totalBatchesExecuted || keep >= totalBatchesCommitted) revert CannotRevertExecuted();
        if (_hash(newLast) != storedBatchHashes[keep]) revert BadStoredBatch();
        for (uint64 b = keep + 1; b <= totalBatchesCommitted; ++b) {
            delete storedBatchHashes[b];
            delete _committedPriorityAfter[b];
        }
        totalBatchesCommitted = keep;
        if (totalBatchesVerified > keep) totalBatchesVerified = keep;
        totalCommittedPriorityRequests = _committedPriorityAfter[keep];
        emit BatchesReverted(keep);
    }

    // ===================================================================== desert

    /// @notice Anyone may freeze the rollup once the oldest request has expired unexecuted.
    ///         (Desert exits, which close elections from `executedStateRoot`, are not built yet.)
    function activateDesertMode() external notDesert {
        uint64 first = firstPriorityRequestId;
        if (first == totalPriorityRequests || block.timestamp <= priorityRequests[first].expiration) {
            revert NoExpiredRequest();
        }
        desertMode = true;
        emit DesertModeActivated(first);
    }

    // ====================================================================== views

    function election(uint32 electionId) external view returns (Election memory) {
        return _election(electionId);
    }

    /// @notice Requests waiting for an executed batch.
    function openPriorityRequests() external view returns (uint64) {
        return totalPriorityRequests - firstPriorityRequestId;
    }

    // =================================================================== internal

    function _enqueue(uint8 opType, bytes memory record, bool prefixOnly) internal returns (uint64 id) {
        id = totalPriorityRequests;
        uint64 expiration = uint64(block.timestamp + PRIORITY_EXPIRATION);
        if (!prefixOnly && record.length != PRIORITY_RECORD_BYTES) revert BadInput();
        priorityRequests[id] = PriorityRequest({recordHash: keccak256(record), expiration: expiration, opType: opType});
        totalPriorityRequests = id + 1;
        emit PriorityRequestQueued(id, opType, record, expiration);
    }

    /// @dev Each priority record must be the next queued request, in order. A CLOSE record
    ///      matches on its type and id; the rest is L2's response (ballot count, accumulator).
    function _priorityLane(bytes calldata records)
        internal
        view
        returns (uint64 count, bytes32 ops, bytes32 onchainOpsHash)
    {
        if (records.length % PRIORITY_RECORD_BYTES != 0) revert BadRecords();
        uint64 cursor = totalCommittedPriorityRequests;
        for (uint256 o; o < records.length; o += PRIORITY_RECORD_BYTES) {
            bytes calldata record = records[o:o + PRIORITY_RECORD_BYTES];
            if (cursor >= totalPriorityRequests) revert MissingPriorityOps();
            PriorityRequest storage r = priorityRequests[cursor];
            uint8 opType = uint8(record[0]);
            bytes32 h = opType == OP_CLOSE ? keccak256(record[0:5]) : keccak256(record);
            if (r.opType != opType || h != r.recordHash) revert PriorityOpMismatch();
            if (opType == OP_CLOSE) onchainOpsHash = keccak256(abi.encode(onchainOpsHash, keccak256(record)));
            ops = sha256(abi.encodePacked(ops, record));
            unchecked {
                ++cursor;
                ++count;
            }
        }
    }

    /// @dev L2 ballots. Their validity is the circuit's; L1 only chains them.
    function _ballotLane(bytes calldata records, bytes32 ops) internal pure returns (bytes32) {
        if (records.length % BALLOT_RECORD_BYTES != 0) revert BadRecords();
        for (uint256 o; o < records.length; o += BALLOT_RECORD_BYTES) {
            bytes calldata record = records[o:o + BALLOT_RECORD_BYTES];
            // type(1) = 4, id(4) nullifier(32) commitment(32) forced(1) = 0
            if (uint8(record[0]) != OP_BALLOT || uint8(record[69]) != 0) revert BadRecords();
            ops = sha256(abi.encodePacked(ops, record));
        }
        return ops;
    }

    /// @dev CLOSE records: type(1) id(4) ballotCount(4) accumulatorDigest(32), zero padded.
    function _applyCloses(bytes calldata records) internal returns (bytes32 chained) {
        if (records.length % PRIORITY_RECORD_BYTES != 0) revert OnchainOpsMismatch();
        for (uint256 o; o < records.length; o += PRIORITY_RECORD_BYTES) {
            bytes calldata record = records[o:o + PRIORITY_RECORD_BYTES];
            if (uint8(record[0]) != OP_CLOSE) revert OnchainOpsMismatch();
            chained = keccak256(abi.encode(chained, keccak256(record)));
            uint32 electionId = uint32(bytes4(record[1:5]));
            Election storage e = _election(electionId);
            if (e.status != Status.Closing) revert OnchainOpsMismatch();
            e.ballotCount = uint32(bytes4(record[5:9]));
            e.accumulatorDigest = bytes32(record[9:41]);
            e.status = Status.Closed;
            emit ElectionClosed(electionId, e.ballotCount, e.accumulatorDigest);
        }
    }

    /// @dev Four canonical Goldilocks elements, big-endian.
    function _isDigest(bytes32 d) internal pure returns (bool) {
        uint256 v = uint256(d);
        for (uint256 i; i < 4; ++i) {
            if ((v >> (64 * i)) & 0xFFFFFFFFFFFFFFFF >= GOLDILOCKS) return false;
        }
        return true;
    }

    function _hash(StoredBatch calldata b) internal pure returns (bytes32) {
        return keccak256(abi.encode(b));
    }

    function _election(uint32 electionId) internal view returns (Election storage e) {
        e = _elections[electionId];
        if (e.status == Status.None) revert UnknownElection();
    }

    function _beforeStart(uint32 electionId) internal view returns (Election storage e) {
        e = _election(electionId);
        if (msg.sender != e.clerk) revert NotClerk();
        if (e.status != Status.Open) revert WrongStatus(e.status);
        if (block.timestamp >= e.startTime) revert TooLate();
    }
}
