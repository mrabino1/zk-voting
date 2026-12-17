// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {IBatchVerifier} from "../interfaces/IBatchVerifier.sol";
import {BallotLayout} from "../libraries/BallotLayout.sol";
import {ForcedBallotClaim} from "../libraries/ForcedBallotClaim.sol";
import {GoldilocksPoseidon as Poseidon} from "../libraries/GoldilocksPoseidon.sol";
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
///         Forced ballots: a voter the operator ignores calls `forceBallot` with a proof of their
///         ballot (`FriForcedBallotVerifier`) and its ciphertexts. L1 queues it; the batch must
///         either apply it in the ballot lane (record type 5, forced byte 1) or, in the
///         priority lane, prove it rejected (the election is not open, or the ballot was proved
///         against another roll). Both records carry Poseidon(commitment || eligibleRoot), so
///         they match only the request L1 verified.
///
/// @dev NOT FOR DEPLOYMENT YET. Built: elections created with their joint key (the prover's
///      CREATE still carries it), registration and disqualification before the start, CLOSE
///      after the cutoff, L2 and forced ballots, the batch life cycle (commit, verify, execute,
///      revert), desert mode and desert exits. Not built yet (ROLLUP-V2 §4): the guardian
///      ceremony and the TALLY result, and jurisdictions.
contract ZkVotingRollupV2 is IZkVotingRollupV2 {
    /// @notice An L1 request must be in an executed batch within this time, or desert mode opens.
    uint256 public constant PRIORITY_EXPIRATION = 3 days;
    /// @notice A batch timestamp may trail the L1 block by at most this much.
    uint256 public constant MAX_TIMESTAMP_LAG = 15 minutes;
    /// @notice Options over all questions, and questions per election (`BallotLayout`). The
    ///         voter and chunk circuits are built for `MAX_OPTIONS` slots.
    uint8 public constant MAX_OPTIONS = BallotLayout.MAX_OPTIONS;
    uint8 public constant MAX_QUESTIONS = BallotLayout.MAX_QUESTIONS;

    /// @notice The empty L2 state: the root of an all-empty depth-32 election tree
    ///         (`SparseTree::new(32).root()` in voting_node/prover).
    bytes32 public constant EMPTY_STATE_ROOT = 0xe479b9bb36c3fc43b1e4dac93c0cde8e29332a714327ba72d65af5933a094e83;

    // Record types and sizes (`voting_node/prover/src/state.rs`).
    uint8 internal constant OP_CREATE = 1;
    uint8 internal constant OP_REGISTER = 2;
    uint8 internal constant OP_DISQUALIFY = 3;
    uint8 internal constant OP_BALLOT = 4;
    uint8 internal constant OP_FORCED = 5;
    uint8 internal constant OP_CLOSE = 6;
    /// The part of a FORCED record L1 matches: type(1) id(4) nullifier(32) binding(32).
    uint256 internal constant FORCED_PREFIX_BYTES = 69;
    /// A ballot commitment hashes the option count and eight options' 20 limbs.
    uint256 internal constant COMMITMENT_INPUTS = 1 + 20 * 8;
    uint256 internal constant PRIORITY_RECORD_BYTES = 134;
    uint256 internal constant BALLOT_RECORD_BYTES = 70;

    uint256 internal constant GOLDILOCKS = 0xFFFFFFFF00000001;
    uint256 internal constant COMMITMENT_MASK = (uint256(1) << 253) - 1;

    IBatchVerifier public immutable batchVerifier;
    /// @notice Checks forced ballots' proofs (`FriForcedBallotVerifier`).
    IBatchVerifier public immutable forcedBallotVerifier;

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

    constructor(address governor_, IBatchVerifier batchVerifier_, IBatchVerifier forcedBallotVerifier_) {
        if (
            governor_ == address(0) || address(batchVerifier_) == address(0)
                || address(forcedBallotVerifier_) == address(0)
        ) revert ZeroAddress();
        if ((batchVerifier_.isMock() || forcedBallotVerifier_.isMock()) && !mockVerifierAllowed(block.chainid)) {
            revert MockVerifierOnTestChainsOnly();
        }
        governor = governor_;
        batchVerifier = batchVerifier_;
        forcedBallotVerifier = forcedBallotVerifier_;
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

    /// @notice Create an election with its question layout and its joint ElGamal key on ecGFp5
    ///         (ten Goldilocks limbs: x then y, each five coefficients). Queues CREATE.
    /// @param sizes_ Options per question, in ballot order (each at least 2; at most
    ///        `MAX_OPTIONS` options and `MAX_QUESTIONS` questions). Every ballot chooses exactly
    ///        one option per question: the voter proof binds the layout through the election
    ///        key `Poseidon(jointKey, optionCount, questionStarts)` (`BallotLayout`).
    /// @dev The circuit refuses a key that is not on the curve, and a CREATE it cannot prove
    ///      stalls the queue, so clerks are trusted to pass a real key. ROLLUP-V2 §4 moves the
    ///      key to a KEY op proved from the guardians' commitments.
    function createElection(
        bytes32 configHash,
        uint32 startTime,
        uint32 cutoffTime,
        uint8[] calldata sizes_,
        uint64[10] calldata jointKey
    ) external notDesert returns (uint32 electionId) {
        if (!isClerk[msg.sender]) revert NotClerk();
        (bool layoutOk, uint8 optionCount, uint8 questionStarts) = BallotLayout.encode(sizes_);
        if (!layoutOk || startTime <= block.timestamp || cutoffTime <= startTime) revert BadElectionConfig();
        bytes memory key;
        uint256[] memory keyInputs = new uint256[](12);
        for (uint256 i; i < 10; ++i) {
            if (jointKey[i] >= GOLDILOCKS) revert BadElectionConfig();
            key = abi.encodePacked(key, jointKey[i]);
            keyInputs[i] = jointKey[i];
        }
        keyInputs[10] = optionCount;
        keyInputs[11] = questionStarts;
        electionId = ++electionCount;
        _elections[electionId] = Election({
            status: Status.Open,
            optionCount: optionCount,
            questionStarts: questionStarts,
            startTime: startTime,
            cutoffTime: cutoffTime,
            ballotCount: 0,
            clerk: msg.sender,
            configHash: configHash,
            accumulatorDigest: bytes32(0),
            electionKey: Poseidon.toBytes32(Poseidon.hashNoPad(keyInputs))
        });
        emit ElectionCreated(electionId, configHash, startTime, cutoffTime, sizes_);
        // type(1) id(4) config(32) start(4) cutoff(4) options(1) questionStarts(1) jointKey(80),
        // zero-padded to 134 bytes.
        _enqueue(
            OP_CREATE,
            abi.encodePacked(
                OP_CREATE, electionId, configHash, startTime, cutoffTime, optionCount, questionStarts, key, new bytes(7)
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

    /// @notice Force a ballot the operator ignores. `proof` is the ballot's forced-ballot proof
    ///         (the prover service's `force_prove`), for this rollup and chain. `ciphertexts` are
    ///         the ballot's ElGamal pairs, ten limbs a point, `optionCount` pairs: L1 checks they
    ///         hash to the proven commitment, so the operator gets the ballot it must apply.
    ///         Only during the voting window; the caller pays (about 14M gas plus calldata).
    function forceBallot(
        uint32 electionId,
        bytes32 eligibleRoot,
        bytes32 nullifier,
        uint64[] calldata ciphertexts,
        bytes calldata proof
    ) external notDesert returns (uint64 requestId) {
        Election storage e = _election(electionId);
        if (e.status != Status.Open) revert WrongStatus(e.status);
        if (block.timestamp < e.startTime) revert TooEarly();
        if (block.timestamp >= e.cutoffTime) revert TooLate();
        if (!_isDigest(eligibleRoot)) revert BadInput();
        bytes32 commitment = _ballotCommitment(e.optionCount, ciphertexts);
        uint256 claim = ForcedBallotClaim.claim(
            block.chainid,
            address(this),
            ForcedBallotClaim.Claim({
                electionId: electionId,
                eligibleRoot: eligibleRoot,
                nullifier: nullifier,
                commitment: commitment,
                electionKey: e.electionKey
            })
        );
        if (!forcedBallotVerifier.verifyProof(proof, claim)) revert InvalidProof();
        bytes32 binding = Poseidon.node(commitment, eligibleRoot);
        requestId = _enqueue(OP_FORCED, abi.encodePacked(OP_FORCED, electionId, nullifier, binding), true);
        emit ForcedBallotQueued(requestId, electionId, nullifier, eligibleRoot, commitment, ciphertexts);
    }

    // =================================================================== batches

    function commitBatch(StoredBatch calldata last, NewBatch calldata next) external onlyOperator notDesert {
        uint64 number = totalBatchesCommitted + 1;
        if (_hash(last) != storedBatchHashes[number - 1] || last.batchNumber != number - 1) revert BadStoredBatch();
        if (
            next.timestamp < last.timestamp || next.timestamp > block.timestamp
                || next.timestamp + MAX_TIMESTAMP_LAG < block.timestamp
        ) revert BadTimestamp();

        (uint64 priorityOps, bytes32 ops, bytes32 onchainOpsHash) = _lanes(next.priorityRecords, next.ballotRecords);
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
    ///         Elections are then settled from `executedStateRoot` with `desertExit`.
    function activateDesertMode() external notDesert {
        uint64 first = firstPriorityRequestId;
        if (first == totalPriorityRequests || block.timestamp <= priorityRequests[first].expiration) {
            revert NoExpiredRequest();
        }
        desertMode = true;
        emit DesertModeActivated(first);
    }

    /// @notice In desert mode, settle an election from the last executed state: a Merkle path
    ///         of its leaf (29 elements, `state::ElectionLeaf::fields`) to `executedStateRoot`.
    ///         The leaf's ballot count and accumulator digest become final, as a CLOSE would make
    ///         them (the tally still needs the accumulator's points, which only L2 holds). If the
    ///         path shows an empty slot (`present` false), the election never reached L2 and is
    ///         cancelled. Anyone may call it, once per election; about 7M gas.
    /// @param siblings The path's sibling digests, from the leaf level up (bit i of the id
    ///        puts the node on the right at level i).
    function desertExit(uint32 electionId, bool present, uint64[29] calldata leaf, bytes32[32] calldata siblings)
        external
    {
        if (!desertMode) revert NotDesertMode();
        Election storage e = _election(electionId);
        if (e.status == Status.Closed || e.status == Status.Cancelled) revert WrongStatus(e.status);
        bytes32 h;
        if (present) {
            uint256[] memory fields = new uint256[](29);
            for (uint256 i; i < 29; ++i) {
                if (leaf[i] >= GOLDILOCKS) revert BadStateProof();
                fields[i] = leaf[i];
            }
            h = Poseidon.toBytes32(Poseidon.hashNoPad(fields));
        }
        for (uint256 level; level < 32; ++level) {
            h = (electionId >> level) & 1 == 1 ? Poseidon.node(siblings[level], h) : Poseidon.node(h, siblings[level]);
        }
        if (h != executedStateRoot) revert BadStateProof();
        if (present) {
            // Leaf fields: config 0..4, key 4..8, roll 8..12, members 12..16, nullifiers
            // 16..20, accumulator 20..24, rollSize 24, ballotCount 25, status 26, start 27,
            // cutoff 28.
            e.ballotCount = uint32(leaf[25]);
            e.accumulatorDigest =
                bytes32((uint256(leaf[20]) << 192) | (uint256(leaf[21]) << 128) | (uint256(leaf[22]) << 64) | leaf[23]);
            e.status = Status.Closed;
            emit ElectionClosed(electionId, e.ballotCount, e.accumulatorDigest);
        } else {
            e.status = Status.Cancelled;
        }
        emit DesertExit(electionId, e.status);
    }

    // ====================================================================== views

    function election(uint32 electionId) external view returns (Election memory) {
        return _election(electionId);
    }

    /// @notice Options per question, in ballot order.
    function questionSizes(uint32 electionId) external view returns (uint8[] memory) {
        Election storage e = _election(electionId);
        return BallotLayout.sizes(e.optionCount, e.questionStarts);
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

    /// @dev Both lanes against the queue. The batch consumes the queue's oldest requests in
    ///      order. Each priority record must be the next one; a CLOSE matches on its type and
    ///      id (the rest is L2's response). A forced request is either rejected in place by a
    ///      priority record (type 5, accepted byte 0) or, if the next priority record is not
    ///      its rejection, accepted: it must then appear in the ballot lane (type 5, forced
    ///      byte 1), accepted ones in queue order. Accepted forced requests after the last
    ///      priority record are taken from the queue as the ballot lane meets them.
    function _lanes(bytes calldata priority, bytes calldata ballots)
        internal
        view
        returns (uint64 count, bytes32 ops, bytes32 onchainOpsHash)
    {
        if (priority.length % PRIORITY_RECORD_BYTES != 0 || ballots.length % BALLOT_RECORD_BYTES != 0) {
            revert BadRecords();
        }
        uint64 cursor = totalCommittedPriorityRequests;
        uint64 end = totalPriorityRequests;
        bytes32[] memory accepted = new bytes32[](ballots.length / BALLOT_RECORD_BYTES);
        uint256 nAccepted;
        for (uint256 o; o < priority.length; o += PRIORITY_RECORD_BYTES) {
            bytes calldata record = priority[o:o + PRIORITY_RECORD_BYTES];
            uint8 opType = uint8(record[0]);
            // Forced requests before this record that it does not reject were accepted.
            while (true) {
                if (cursor >= end) revert MissingPriorityOps();
                PriorityRequest storage q = priorityRequests[cursor];
                if (q.opType != OP_FORCED) break;
                if (opType == OP_FORCED && keccak256(record[0:FORCED_PREFIX_BYTES]) == q.recordHash) break;
                if (nAccepted == accepted.length) revert BadRecords();
                accepted[nAccepted++] = q.recordHash;
                ++cursor;
            }
            PriorityRequest storage r = priorityRequests[cursor];
            bytes32 h;
            if (opType == OP_CLOSE) h = keccak256(record[0:5]);
            else if (opType == OP_FORCED) h = keccak256(record[0:FORCED_PREFIX_BYTES]);
            else h = keccak256(record);
            if (r.opType != opType || h != r.recordHash) revert PriorityOpMismatch();
            if (opType == OP_FORCED && uint8(record[FORCED_PREFIX_BYTES]) != 0) revert BadRecords();
            if (opType == OP_CLOSE) onchainOpsHash = keccak256(abi.encode(onchainOpsHash, keccak256(record)));
            ops = sha256(abi.encodePacked(ops, record));
            ++cursor;
        }

        uint256 next;
        for (uint256 o; o < ballots.length; o += BALLOT_RECORD_BYTES) {
            bytes calldata record = ballots[o:o + BALLOT_RECORD_BYTES];
            uint8 opType = uint8(record[0]);
            uint8 forced = uint8(record[69]);
            if (opType == OP_BALLOT) {
                if (forced != 0) revert BadRecords();
            } else if (opType == OP_FORCED && forced == 1) {
                bytes32 h = keccak256(record[0:FORCED_PREFIX_BYTES]);
                if (next < nAccepted) {
                    if (accepted[next++] != h) revert PriorityOpMismatch();
                } else {
                    if (cursor >= end) revert MissingPriorityOps();
                    PriorityRequest storage r = priorityRequests[cursor];
                    if (r.opType != OP_FORCED || r.recordHash != h) revert PriorityOpMismatch();
                    ++cursor;
                }
            } else {
                revert BadRecords();
            }
            ops = sha256(abi.encodePacked(ops, record));
        }
        if (next != nAccepted) revert MissingPriorityOps();
        count = cursor - totalCommittedPriorityRequests;
    }

    /// @dev `voter::ballot_commitment`: Poseidon(optionCount, each option's c1 then c2 limbs,
    ///      zeros for the options past `optionCount`).
    function _ballotCommitment(uint8 optionCount, uint64[] calldata ciphertexts) internal pure returns (bytes32) {
        uint256 n = ciphertexts.length;
        if (n != 20 * uint256(optionCount)) revert BadCiphertexts();
        uint256[] memory inputs = new uint256[](COMMITMENT_INPUTS);
        inputs[0] = optionCount;
        for (uint256 i; i < n; ++i) {
            if (ciphertexts[i] >= GOLDILOCKS) revert BadCiphertexts();
            inputs[i + 1] = ciphertexts[i];
        }
        return Poseidon.toBytes32(Poseidon.hashNoPad(inputs));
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
