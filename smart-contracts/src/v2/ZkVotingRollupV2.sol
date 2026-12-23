// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.24;

// NOT FOR PROFIT — civic public good, not a commercial product.

import {IProofLedger} from "../interfaces/IProofLedger.sol";
import {BallotLayout} from "../libraries/BallotLayout.sol";
import {EcGFp5} from "../libraries/EcGFp5.sol";
import {IZkVotingRollupV2} from "./IZkVotingRollupV2.sol";

/// @title ZkVotingRollupV2
/// @notice One contract for any number of independent L2s that count secret ballots
///         (docs/proposals/ROLLUP-V2.md). Anyone may start an L2; nothing that happens on one can
///         touch another.
///
///         Of an election, L1 decides who may ask for what and when. What the L2 makes of it is
///         proved: a batch of an L2 is final only when `Version.batches` has checked a proof of
///
///           claim = sha256(chain id, this contract, L2 id, batch number, time,
///                          state before, state after, queue before, queue after, data)
///
///         where the queues are hash chains over the requests made here, and data one over the
///         records that came with the batch.
///
///         What nobody can do, whoever they are here:
///         - vote twice, vote without being on the roll, or count a ballot that is not there:
///           no proof exists;
///         - leave out a ballot that a voter sent here (`forceBallot`): a batch with ordinary
///           ballots must take every request older than an hour, and requests are taken in order;
///         - stop an L2: when a request waits longer than its deadline, anyone may settle batches
///           of requests, with proofs. Every request can be proved, as counted or as void;
///         - replace the verifiers under a running election, unless they are proven broken
///           (`reportBroken`).
///         What only guardians can do, k of them together: open the totals. Single ballots stay
///         closed, and their public trace is a number that points to nobody.
contract ZkVotingRollupV2 is IZkVotingRollupV2 {
    /// @notice New verifiers are public this long before an L2 can use them. Nobody can shorten it.
    uint256 public constant VERSION_NOTICE = 30 days;
    /// @notice A request must be in a final batch this long after it was made, plus
    ///         `TIME_PER_REQUEST` for each that waits before it.
    uint256 public constant REQUEST_TIME = 3 days;
    uint256 public constant TIME_PER_REQUEST = 10 seconds;
    /// @notice A batch that counts ordinary ballots takes all requests that are older than this.
    uint256 public constant MAX_REQUEST_DELAY = 1 hours;
    /// @notice How old the time of a batch with ordinary ballots may be when it gets here.
    uint256 public constant MAX_BATCH_AGE = 15 minutes;
    /// @notice After this, an election that has no result counts as over.
    uint256 public constant RESULT_TIME = 90 days;

    /// @notice No election may show totals of fewer ballots.
    uint32 public constant MIN_BALLOTS = 5;
    /// @notice No single guardian may be able to open a result.
    uint8 public constant MIN_THRESHOLD = 2;
    uint8 public constant MAX_THRESHOLD = 8;
    uint8 public constant MAX_GUARDIANS = 16;

    /// @notice A page of a roll: 256 entries of 32 bytes.
    uint256 public constant PAGE_BYTES = 8192;
    uint32 public constant MAX_PAGES = 65536;
    /// @notice An encrypted ballot: four pairs of points, 80 bytes a point.
    uint256 public constant BALLOT_BYTES = 640;

    /// @notice The state of an L2 without elections (`L2State::new` in voting_node/prover).
    bytes32 public constant EMPTY_STATE = 0xe479b9bb36c3fc43b1e4dac93c0cde8e29332a714327ba72d65af5933a094e83;

    // The first word of each request (`state::tag`).
    uint32 internal constant CREATE = 1;
    uint32 internal constant PAGE = 2;
    uint32 internal constant FORCED = 3;
    uint32 internal constant CLOSE = 4;

    uint256 internal constant CLAIM_MASK = (1 << 253) - 1;

    bytes32 public constant ELECTION_TYPEHASH = keccak256(
        "Election(uint32 l2Id,bytes32 configHash,uint32 start,uint32 end,uint32 leastBallots,uint8[] questionSizes,uint64[10] jointKey,uint8 threshold,address[] guardians,bytes32 ceremony)"
    );

    /// @notice May list new versions, and nothing else.
    address public governor;
    address public pendingGovernor;
    uint32 public versionCount;
    mapping(uint32 version => Version) internal _versions;

    uint32 public l2Count;
    mapping(uint32 l2Id => L2) internal _l2s;
    mapping(uint32 l2Id => mapping(address => bool)) public isOperator;
    mapping(uint32 l2Id => mapping(address => bool)) public isClerk;
    mapping(uint32 l2Id => mapping(uint64 index => Request)) internal _requests;
    mapping(uint32 l2Id => mapping(uint64 number => Batch)) internal _batches;
    mapping(uint32 l2Id => mapping(uint32 electionId => Election)) internal _elections;
    /// @notice Signed elections and forced ballots that were used, by their hash.
    mapping(bytes32 => bool) public used;

    modifier onlyAdmin(uint32 l2Id) {
        if (msg.sender != _l2(l2Id).admin) revert NotAdmin();
        _;
    }

    constructor(address governor_, IProofLedger batches, IProofLedger forcedBallots, IProofLedger results) {
        if (governor_ == address(0)) revert ZeroAddress();
        governor = governor_;
        emit GovernorTransferred(address(0), governor_);
        _list(batches, forcedBallots, results, uint64(block.timestamp));
    }

    /// @notice Where a verifier may be a mock: the local chain, Sepolia and Hoodi.
    function mockAllowed(uint256 chainId) public pure returns (bool) {
        return chainId == 31337 || chainId == 11155111 || chainId == 560048;
    }

    // ================================================================= verifiers

    function transferGovernor(address next) external {
        if (msg.sender != governor) revert NotGovernor();
        pendingGovernor = next;
        emit GovernorTransferStarted(governor, next);
    }

    function acceptGovernor() external {
        if (msg.sender != pendingGovernor) revert NotPending();
        emit GovernorTransferred(governor, msg.sender);
        governor = msg.sender;
        delete pendingGovernor;
    }

    /// @notice Lists verifiers that L2s can move to after `VERSION_NOTICE`.
    function listVersion(IProofLedger batches, IProofLedger forcedBallots, IProofLedger results)
        external
        returns (uint32)
    {
        if (msg.sender != governor) revert NotGovernor();
        return _list(batches, forcedBallots, results, uint64(block.timestamp + VERSION_NOTICE));
    }

    /// @notice Stops a version whose verifier has accepted what nobody can prove: the claim 0. No
    ///         data with that hash is known, so whoever can do this has broken the proof system,
    ///         and nothing that rests on it may be final any more. Needs no permission.
    function reportBroken(uint32 version) external {
        Version storage v = _version(version);
        IProofLedger[3] memory all = [v.batches, v.forcedBallots, v.results];
        for (uint256 i; i < 3; ++i) {
            if (all[i].proven(0)) {
                v.broken = true;
                emit VersionBroken(version, address(all[i]));
                return;
            }
        }
        revert NotProven();
    }

    // ======================================================================= L2s

    /// @notice Starts an L2 with the newest verifiers that may be used. The caller is its admin,
    ///         its first operator and its first clerk.
    function registerL2() external returns (uint32 l2Id) {
        uint32 version = versionCount;
        while (version > 0 && (_versions[version].from > block.timestamp || _versions[version].broken)) {
            --version;
        }
        if (version == 0) revert VerifierBroken();
        l2Id = ++l2Count;
        L2 storage l2 = _l2s[l2Id];
        l2.admin = msg.sender;
        l2.version = version;
        emit L2Registered(l2Id, msg.sender, version);
        _setOperator(l2Id, msg.sender, true);
        _setClerk(l2Id, msg.sender, true);
    }

    function transferAdmin(uint32 l2Id, address next) external onlyAdmin(l2Id) {
        _l2s[l2Id].nextAdmin = next;
        emit AdminTransferStarted(l2Id, next);
    }

    function acceptAdmin(uint32 l2Id) external {
        L2 storage l2 = _l2(l2Id);
        if (msg.sender != l2.nextAdmin) revert NotPending();
        l2.admin = msg.sender;
        delete l2.nextAdmin;
        emit AdminTransferred(l2Id, msg.sender);
    }

    /// @notice Operators commit batches. They cannot make a wrong one final.
    function setOperator(uint32 l2Id, address operator, bool active) external onlyAdmin(l2Id) {
        _setOperator(l2Id, operator, active);
    }

    /// @notice Clerks create elections and keep their rolls.
    function setClerk(uint32 l2Id, address clerk, bool active) external onlyAdmin(l2Id) {
        _setClerk(l2Id, clerk, active);
    }

    /// @notice Moves an L2 to other verifiers: between elections, or at once if the present ones
    ///         are proven broken. Batches that are not final then have to be made again.
    function adoptVersion(uint32 l2Id, uint32 version) external onlyAdmin(l2Id) {
        L2 storage l2 = _l2s[l2Id];
        Version storage v = _version(version);
        if (v.broken) revert VerifierBroken();
        if (v.from > block.timestamp) revert VersionNotReady();
        if (_versions[l2.version].broken) {
            if (l2.committed != l2.finalized) {
                l2.committed = l2.finalized;
                emit BatchesReverted(l2Id, l2.finalized);
            }
        } else {
            if (l2.running != 0) revert ElectionsRunning();
            if (l2.committed != l2.finalized) revert BatchesOpen();
        }
        l2.version = version;
        emit VersionAdopted(l2Id, version);
    }

    // ================================================================= elections

    /// @notice What the guardians sign (EIP-712).
    function electionDigest(uint32 l2Id, NewElection calldata e) public view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("ZkVotingRollup"),
                keccak256("2"),
                block.chainid,
                address(this)
            )
        );
        bytes32 what = keccak256(
            abi.encode(
                ELECTION_TYPEHASH,
                l2Id,
                e.configHash,
                e.start,
                e.end,
                e.leastBallots,
                keccak256(abi.encodePacked(e.questionSizes)),
                keccak256(abi.encodePacked(e.jointKey)),
                e.threshold,
                keccak256(abi.encodePacked(e.guardians)),
                e.ceremony
            )
        );
        return keccak256(abi.encodePacked(hex"1901", domain, what));
    }

    /// @notice Creates an election that all its guardians have signed. They sign only after each
    ///         has checked the ceremony and holds a working share of the key, so there is no
    ///         election whose ballots nobody can count, and no key that somebody slipped in.
    function createElection(uint32 l2Id, NewElection calldata e, bytes[] calldata signatures)
        external
        returns (uint32 electionId)
    {
        L2 storage l2 = _working(l2Id);
        if (!isClerk[l2Id][msg.sender]) revert NotClerk();
        (bool ok, uint8 optionCount, uint8 questionStarts) = BallotLayout.encode(e.questionSizes);
        if (!ok || e.start <= block.timestamp || e.end <= e.start || e.leastBallots < MIN_BALLOTS) {
            revert BadElection();
        }
        if (!EcGFp5.isElement(e.jointKey)) revert BadKey();
        _checkGuardians(electionDigest(l2Id, e), e, signatures);

        electionId = ++l2.elections;
        ++l2.running;
        Election storage n = _elections[l2Id][electionId];
        n.status = Status.Open;
        n.optionCount = optionCount;
        n.questionStarts = questionStarts;
        n.threshold = e.threshold;
        n.start = e.start;
        n.end = e.end;
        n.leastBallots = e.leastBallots;
        n.clerk = msg.sender;
        n.configHash = e.configHash;

        bytes memory key;
        for (uint256 i; i < 10; ++i) {
            key = abi.encodePacked(key, e.jointKey[i]);
        }
        uint32 layout = (uint32(optionCount) << 8) | questionStarts;
        uint64 index = _enqueue(l2Id, l2, abi.encodePacked(CREATE, electionId, e.start, e.end, layout, key));
        n.rollRequests = index + 1;
        emit ElectionCreated(l2Id, electionId, index, e);
    }

    /// @notice Puts entries on an election's roll, before it starts. An entry is the hash of a
    ///         secret that only the voter has. The whole roll is public here, and with it how
    ///         many people may vote; who cast a ballot is not.
    /// @param page The first page to write, at most the number of pages there are. A page that
    ///        exists is replaced.
    /// @param entries 32 bytes each. All pages but the last are full (256 entries).
    function registerVoters(uint32 l2Id, uint32 electionId, uint32 page, bytes calldata entries) external {
        L2 storage l2 = _l2(l2Id);
        Election storage e = _beforeStart(l2Id, electionId);
        if (entries.length == 0 || entries.length % 32 != 0 || page > e.pages) revert BadInput();
        for (uint256 at; at < entries.length; at += PAGE_BYTES) {
            if (page >= MAX_PAGES) revert BadInput();
            uint256 end = at + PAGE_BYTES < entries.length ? at + PAGE_BYTES : entries.length;
            bytes calldata part = entries[at:end];
            // The L2 hashes whole pages: missing entries are zero.
            bytes memory whole = new bytes(PAGE_BYTES);
            assembly ("memory-safe") {
                calldatacopy(add(whole, 32), part.offset, part.length)
            }
            uint64 index = _enqueue(l2Id, l2, abi.encodePacked(PAGE, electionId, page, sha256(whole)));
            emit RollPage(l2Id, electionId, index, page, part);
            ++page;
        }
        if (page > e.pages) e.pages = page;
        e.rollRequests = l2.requests;
    }

    /// @notice Calls an election off before it starts.
    function cancelElection(uint32 l2Id, uint32 electionId) external {
        Election storage e = _beforeStart(l2Id, electionId);
        e.status = Status.Cancelled;
        --_l2s[l2Id].running;
        emit ElectionCancelled(l2Id, electionId);
    }

    /// @notice Votes past the operator. Anybody can send it for the voter: it says nothing about
    ///         them. The operator has to count it, or prove that this nullifier has voted before
    ///         or that it was made for another roll or key.
    /// @dev First `Version.forcedBallots` must have checked the proof of the claim, which the
    ///      prover's `force` makes. The proof covers the encrypted ballot too, so that whoever
    ///      settles this request has what it needs.
    function forceBallot(
        uint32 l2Id,
        uint32 electionId,
        bytes8 nullifier,
        bytes32 roll,
        bytes32 key,
        bytes32 commitment,
        bytes calldata ballot
    ) external returns (uint64 index) {
        L2 storage l2 = _working(l2Id);
        Election storage e = _election(l2Id, electionId);
        if (e.status != Status.Open) revert WrongStatus(e.status);
        if (block.timestamp < e.start) revert TooEarly();
        if (block.timestamp >= e.end) revert TooLate();
        if (ballot.length != BALLOT_BYTES) revert BadInput();
        uint256 claim = uint256(
            sha256(abi.encodePacked(_place(l2Id), electionId, nullifier, roll, key, commitment, ballot))
        ) & CLAIM_MASK;
        if (!_versions[l2.version].forcedBallots.proven(claim)) revert NotProven();
        _useOnce(bytes32(claim));
        index = _enqueue(l2Id, l2, abi.encodePacked(FORCED, electionId, nullifier, roll, key, commitment));
        emit ForcedBallot(l2Id, electionId, index, nullifier, roll, key, commitment, ballot);
    }

    /// @notice Ends an election whose time is over. Anyone may.
    function closeElection(uint32 l2Id, uint32 electionId) external {
        L2 storage l2 = _l2(l2Id);
        Election storage e = _election(l2Id, electionId);
        if (e.status != Status.Open) revert WrongStatus(e.status);
        if (block.timestamp < e.end) revert TooEarly();
        e.status = Status.Closing;
        emit ElectionClosing(l2Id, electionId, _enqueue(l2Id, l2, abi.encodePacked(CLOSE, electionId)));
    }

    /// @notice Stores an election's result. Anyone may bring it: `Version.results` has checked
    ///         that the election is closed in the state after batch `number`, with this many
    ///         ballots, and that these totals are what they contain (or zeros, if there are too
    ///         few to show).
    function postResult(uint32 l2Id, uint32 electionId, uint64 number, uint32 ballots, uint32[8] calldata totals)
        external
    {
        L2 storage l2 = _working(l2Id);
        Election storage e = _election(l2Id, electionId);
        if (e.status != Status.Closing) revert WrongStatus(e.status);
        if (number == 0 || number > l2.finalized) revert UnknownBatch();
        uint256 packed;
        for (uint256 i; i < 8; ++i) {
            packed = (packed << 32) | totals[i];
        }
        uint256 claim = uint256(
            sha256(abi.encodePacked(_batches[l2Id][number].state, electionId, e.leastBallots, ballots, packed))
        ) & CLAIM_MASK;
        if (!_versions[l2.version].results.proven(claim)) revert NotProven();
        e.status = ballots < e.leastBallots ? Status.Withheld : Status.Counted;
        e.ballots = ballots;
        e.totals = packed;
        --l2.running;
        emit ElectionResult(l2Id, electionId, e.status, ballots, totals);
    }

    /// @notice Gives an election up whose guardians did not open it in time.
    function giveUp(uint32 l2Id, uint32 electionId) external {
        L2 storage l2 = _l2(l2Id);
        Election storage e = _election(l2Id, electionId);
        if (e.status != Status.Open && e.status != Status.Closing) revert WrongStatus(e.status);
        if (block.timestamp < e.end + RESULT_TIME) revert TooEarly();
        e.status = Status.Unopened;
        --l2.running;
        uint32[8] memory none;
        emit ElectionResult(l2Id, electionId, Status.Unopened, 0, none);
    }

    // =================================================================== batches

    /// @notice Commits the next batch of an L2. It becomes final with its proof.
    /// @param state The state after it.
    /// @param time When it was made. Ordinary ballots count if this is within the voting time.
    /// @param requests How many of the queue's next requests it takes.
    /// @param records What it counted (`state::count_record`): everything that is needed to
    ///        rebuild the L2.
    /// @dev Operators commit first and prove later. While a request is overdue, anyone may commit,
    ///      but only batches of requests and only with the proof already checked.
    function commitBatch(uint32 l2Id, bytes32 state, uint32 time, uint64 requests, bytes[] calldata records)
        external
        returns (uint256 claim)
    {
        L2 storage l2 = _working(l2Id);
        (bytes32 state0, uint64 taken0, uint32 time0) = _after(l2Id, l2.committed);
        uint64 taken = taken0 + requests;
        if (taken > l2.requests) revert BadInput();
        if (time < time0 || time > block.timestamp) revert BadTime();
        bytes32 data;
        if (records.length != 0) {
            if (time + MAX_BATCH_AGE < block.timestamp) revert BadTime();
            if (taken < l2.requests && _requests[l2Id][taken].time + MAX_REQUEST_DELAY < block.timestamp) {
                revert RequestsLeftOut();
            }
            for (uint256 i; i < records.length; ++i) {
                data = sha256(abi.encodePacked(data, records[i]));
            }
        } else if (requests == 0) {
            revert EmptyBatch();
        }
        uint64 number = ++l2.committed;
        claim = uint256(
            sha256(
                abi.encodePacked(
                    _place(l2Id), number, time, state0, state, _queue(l2Id, taken0), _queue(l2Id, taken), data
                )
            )
        ) & CLAIM_MASK;
        bool overdue = _overdue(l2Id, l2);
        if (overdue || !isOperator[l2Id][msg.sender]) {
            if (!overdue) revert NotOperator();
            if (records.length != 0) revert RequestsLeftOut();
            if (!_versions[l2.version].batches.proven(claim)) revert NotProven();
        }
        _batches[l2Id][number] = Batch({claim: claim, state: state, requests: taken, time: time});
        emit BatchCommitted(l2Id, number, time, requests, state, claim, records);
    }

    /// @notice Makes the next committed batches final, as far as their proofs were checked and up
    ///         to batch `last`. Anyone may.
    function finalizeBatches(uint32 l2Id, uint64 last) external returns (uint64 finalized) {
        L2 storage l2 = _working(l2Id);
        IProofLedger ledger = _versions[l2.version].batches;
        finalized = l2.finalized;
        if (last > l2.committed) revert UnknownBatch();
        uint64 before = finalized;
        while (finalized < last && ledger.proven(_batches[l2Id][finalized + 1].claim)) {
            ++finalized;
            emit BatchFinalized(l2Id, finalized, _batches[l2Id][finalized].state);
        }
        if (finalized == before) revert NotProven();
        l2.finalized = finalized;
    }

    /// @notice Takes back batches after `last` that are not final. An operator may; while a
    ///         request is overdue anyone may, if the next batch has no proof.
    function revertBatches(uint32 l2Id, uint64 last) external {
        L2 storage l2 = _l2(l2Id);
        if (last < l2.finalized || last >= l2.committed) revert UnknownBatch();
        if (!isOperator[l2Id][msg.sender]) {
            if (!_overdue(l2Id, l2)) revert NotOperator();
            if (_versions[l2.version].batches.proven(_batches[l2Id][l2.finalized + 1].claim)) revert BatchesOpen();
        }
        l2.committed = last;
        emit BatchesReverted(l2Id, last);
    }

    // ===================================================================== views

    function getL2(uint32 l2Id) external view returns (L2 memory) {
        return _l2(l2Id);
    }

    function getElection(uint32 l2Id, uint32 electionId) external view returns (Election memory) {
        return _election(l2Id, electionId);
    }

    function getBatch(uint32 l2Id, uint64 number) external view returns (Batch memory) {
        if (number > _l2(l2Id).committed) revert UnknownBatch();
        (bytes32 state, uint64 requests, uint32 time) = _after(l2Id, number);
        return Batch({claim: _batches[l2Id][number].claim, state: state, requests: requests, time: time});
    }

    function getRequest(uint32 l2Id, uint64 index) external view returns (Request memory) {
        if (index >= _l2(l2Id).requests) revert BadInput();
        return _requests[l2Id][index];
    }

    function getVersion(uint32 version) external view returns (Version memory) {
        return _version(version);
    }

    /// @notice Whether a request has waited too long, so that anyone may settle the queue.
    function isOverdue(uint32 l2Id) external view returns (bool) {
        return _overdue(l2Id, _l2(l2Id));
    }

    // ================================================================== internal

    function _list(IProofLedger batches, IProofLedger forcedBallots, IProofLedger results, uint64 from)
        internal
        returns (uint32 version)
    {
        if (address(batches) == address(0) || address(forcedBallots) == address(0) || address(results) == address(0)) {
            revert ZeroAddress();
        }
        if ((batches.isMock() || forcedBallots.isMock() || results.isMock()) && !mockAllowed(block.chainid)) {
            revert MockOnTestChainsOnly();
        }
        version = ++versionCount;
        _versions[version] =
            Version({batches: batches, from: from, broken: false, forcedBallots: forcedBallots, results: results});
        emit VersionListed(version, address(batches), address(forcedBallots), address(results), from);
    }

    function _setOperator(uint32 l2Id, address operator, bool active) internal {
        if (operator == address(0)) revert ZeroAddress();
        isOperator[l2Id][operator] = active;
        emit OperatorSet(l2Id, operator, active);
    }

    function _setClerk(uint32 l2Id, address clerk, bool active) internal {
        if (clerk == address(0)) revert ZeroAddress();
        isClerk[l2Id][clerk] = active;
        emit ClerkSet(l2Id, clerk, active);
    }

    function _checkGuardians(bytes32 digest, NewElection calldata e, bytes[] calldata signatures) internal {
        uint256 n = e.guardians.length;
        if (
            e.threshold < MIN_THRESHOLD || e.threshold > MAX_THRESHOLD || e.threshold > n || n > MAX_GUARDIANS
                || signatures.length != n
        ) revert BadGuardians();
        address previous;
        for (uint256 i; i < n; ++i) {
            address guardian = e.guardians[i];
            if (guardian <= previous) revert BadGuardians();
            previous = guardian;
            bytes calldata s = signatures[i];
            if (s.length != 65 || ecrecover(digest, uint8(s[64]), bytes32(s[:32]), bytes32(s[32:64])) != guardian) {
                revert NotSigned(guardian);
            }
        }
        _useOnce(digest);
    }

    function _useOnce(bytes32 id) internal {
        if (used[id]) revert AlreadyUsed();
        used[id] = true;
    }

    /// @dev Requests are whole numbers of 32-bit words, which is how the circuits hash them.
    function _enqueue(uint32 l2Id, L2 storage l2, bytes memory record) internal returns (uint64 index) {
        index = l2.requests;
        uint64 deadline = uint64(block.timestamp + REQUEST_TIME);
        bytes32 chain;
        if (index != 0) {
            Request storage previous = _requests[l2Id][index - 1];
            chain = previous.chain;
            uint64 later = previous.deadline + uint64(TIME_PER_REQUEST);
            if (later > deadline) deadline = later;
        }
        _requests[l2Id][index] = Request({
            chain: sha256(abi.encodePacked(chain, record)), time: uint64(block.timestamp), deadline: deadline
        });
        l2.requests = index + 1;
    }

    /// @dev The queue's chain over its first `count` requests.
    function _queue(uint32 l2Id, uint64 count) internal view returns (bytes32) {
        return count == 0 ? bytes32(0) : _requests[l2Id][count - 1].chain;
    }

    /// @dev State, requests taken and time after a batch; batch 0 is the empty L2.
    function _after(uint32 l2Id, uint64 number) internal view returns (bytes32 state, uint64 requests, uint32 time) {
        if (number == 0) return (EMPTY_STATE, 0, 0);
        Batch storage b = _batches[l2Id][number];
        return (b.state, b.requests, b.time);
    }

    function _overdue(uint32 l2Id, L2 storage l2) internal view returns (bool) {
        (, uint64 taken,) = _after(l2Id, l2.finalized);
        return taken < l2.requests && _requests[l2Id][taken].deadline < block.timestamp;
    }

    /// @dev How every claim about an L2 starts: chain id (8), contract (20), L2 id (4).
    function _place(uint32 l2Id) internal view returns (bytes memory) {
        return abi.encodePacked(uint64(block.chainid), address(this), l2Id);
    }

    function _version(uint32 version) internal view returns (Version storage v) {
        v = _versions[version];
        if (version == 0 || version > versionCount) revert UnknownVersion();
    }

    function _l2(uint32 l2Id) internal view returns (L2 storage l2) {
        l2 = _l2s[l2Id];
        if (l2.admin == address(0)) revert UnknownL2();
    }

    /// @dev An L2 whose verifiers are not proven broken.
    function _working(uint32 l2Id) internal view returns (L2 storage l2) {
        l2 = _l2(l2Id);
        if (_versions[l2.version].broken) revert VerifierBroken();
    }

    function _election(uint32 l2Id, uint32 electionId) internal view returns (Election storage e) {
        e = _elections[l2Id][electionId];
        if (e.status == Status.None) revert UnknownElection();
    }

    function _beforeStart(uint32 l2Id, uint32 electionId) internal view returns (Election storage e) {
        e = _election(l2Id, electionId);
        if (msg.sender != e.clerk || !isClerk[l2Id][msg.sender]) revert NotClerk();
        if (e.status != Status.Open) revert WrongStatus(e.status);
        if (block.timestamp >= e.start) revert TooLate();
    }
}
