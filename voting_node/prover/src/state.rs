//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Native (out-of-circuit) model of the hybrid L2 state and the witness each ballot needs.
//! Every rule here is a rule `circuit.rs` proves.
//!
//! - State tree: sparse Merkle tree of depth 32 keyed by election id (bit i picks the side at
//!   level i, from the leaves). Empty leaf is the zero digest.
//! - Election leaf: Poseidon(config(4), electionKey(4), eligibleRoot(4), membersRoot(4),
//!   nullifierRoot(4), accumulator(4), rollSize, ballotCount, status, startTime, cutoffTime),
//!   29 Goldilocks elements.
//! - Roll: depth-20 tree of identity commitments by registration index (eligibleRoot); a
//!   disqualified entry is 0. Members: depth-256 tree keyed by commitment (canonical 32-bit
//!   limbs), value [1, index, 0, 0] when registered, [2, 0, 0, 0] when disqualified, so
//!   REGISTER can prove a commitment is new and DISQUALIFY can find its roll entry.
//!   electionKey = Poseidon(joint key, option count, question starts), as the voter proof
//!   exposes it (the ballot layout: bit i of question starts set when option i opens a
//!   question).
//! - Accumulator: per option i < 8, the ElGamal sum (A1_i, A2_i) on ecGFp5, starting at
//!   (G, PK), an encryption of 0, so no sum is ever the identity. Its digest is Poseidon of the
//!   16 points' limbs. Decryption: A2 - s A1 = (sum of votes) G.
//! - Nullifier tree per election: depth 256, keyed by the 254-bit nullifier as eight 32-bit
//!   limbs (little-endian). The value is the ballot commitment (zero means unused).
//! - Node hash: Poseidon(left(4) || right(4)), plonky2 `hash_no_pad`.

use std::collections::HashMap;

use crate::ecgfp5::{generator, Point};
use crate::voter::{election_key, layout, Ciphertext, MAX_OPTIONS};

use anyhow::{bail, Result};
use plonky2::field::goldilocks_field::GoldilocksField;
use plonky2::field::types::{Field, PrimeField64};
use plonky2::hash::hash_types::HashOut;
use plonky2::hash::poseidon::PoseidonHash;
use plonky2::plonk::config::Hasher;

pub type F = GoldilocksField;
pub type Digest = HashOut<F>;

pub const ELECTION_DEPTH: usize = 32;
pub const NULLIFIER_LIMBS: usize = 8;
pub const NULLIFIER_DEPTH: usize = 32 * NULLIFIER_LIMBS;
pub const STATUS_OPEN: u64 = 1;
pub const STATUS_CLOSED: u64 = 2;

pub fn zero_digest() -> Digest {
    HashOut { elements: [F::ZERO; 4] }
}

pub fn hash(inputs: &[F]) -> Digest {
    PoseidonHash::hash_no_pad(inputs)
}

pub fn node(left: Digest, right: Digest) -> Digest {
    let mut v = left.elements.to_vec();
    v.extend_from_slice(&right.elements);
    hash(&v)
}

pub fn election_bits(id: u32) -> Vec<bool> {
    (0..ELECTION_DEPTH).map(|i| (id >> i) & 1 == 1).collect()
}

pub fn nullifier_bits(limbs: &[u32; NULLIFIER_LIMBS]) -> Vec<bool> {
    limbs.iter().flat_map(|l| (0..32).map(move |i| (l >> i) & 1 == 1)).collect()
}

/// Sparse Merkle tree storing only non-empty nodes, keyed by (level, key bits above it).
#[derive(Clone)]
pub struct SparseTree {
    depth: usize,
    zeros: Vec<Digest>,
    nodes: HashMap<(usize, Vec<bool>), Digest>,
}

impl SparseTree {
    pub fn new(depth: usize) -> Self {
        let mut zeros = vec![zero_digest()];
        for h in 0..depth {
            zeros.push(node(zeros[h], zeros[h]));
        }
        Self { depth, zeros, nodes: HashMap::new() }
    }

    fn at(&self, level: usize, bits: &[bool]) -> Digest {
        self.nodes.get(&(level, bits[level..].to_vec())).copied().unwrap_or(self.zeros[level])
    }

    pub fn root(&self) -> Digest {
        self.nodes.get(&(self.depth, Vec::new())).copied().unwrap_or(self.zeros[self.depth])
    }

    pub fn get(&self, bits: &[bool]) -> Digest {
        self.at(0, bits)
    }

    /// Siblings from the leaf level up.
    pub fn siblings(&self, bits: &[bool]) -> Vec<Digest> {
        (0..self.depth)
            .map(|level| {
                let mut key = bits[level..].to_vec();
                key[0] = !key[0];
                self.nodes.get(&(level, key)).copied().unwrap_or(self.zeros[level])
            })
            .collect()
    }

    pub fn set(&mut self, bits: &[bool], value: Digest) {
        assert_eq!(bits.len(), self.depth);
        let sibs = self.siblings(bits);
        let mut h = value;
        self.nodes.insert((0, bits.to_vec()), h);
        for level in 0..self.depth {
            h = if bits[level] { node(sibs[level], h) } else { node(h, sibs[level]) };
            self.nodes.insert((level + 1, bits[level + 1..].to_vec()), h);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ElectionLeaf {
    pub config: Digest,
    pub election_key: Digest,
    pub eligible_root: Digest,
    pub members_root: Digest,
    pub nullifier_root: Digest,
    pub accumulator: Digest,
    pub roll_size: u64,
    pub ballot_count: u64,
    pub status: u64,
    pub start_time: u64,
    pub cutoff_time: u64,
}

impl ElectionLeaf {
    pub fn fields(&self) -> Vec<F> {
        let mut v = Vec::with_capacity(29);
        for d in [self.config, self.election_key, self.eligible_root, self.members_root, self.nullifier_root, self.accumulator] {
            v.extend_from_slice(&d.elements);
        }
        for x in [self.roll_size, self.ballot_count, self.status, self.start_time, self.cutoff_time] {
            v.push(F::from_canonical_u64(x));
        }
        v
    }

    pub fn hash(&self) -> Digest {
        hash(&self.fields())
    }
}

pub type Accumulator = Vec<Ciphertext>;

pub fn empty_accumulator(joint_key: Point) -> Accumulator {
    vec![(generator(), joint_key); MAX_OPTIONS]
}

pub fn accumulator_hash(acc: &[Ciphertext]) -> Digest {
    let mut v = Vec::with_capacity(20 * MAX_OPTIONS);
    for (a1, a2) in acc {
        v.extend_from_slice(&a1.limbs());
        v.extend_from_slice(&a2.limbs());
    }
    hash(&v)
}

/// Fixed stand-in points for witness slots that the circuit computes but discards (unused
/// options, the old ballot of a first vote, inactive slots). Distinct, far from small
/// multiples of G. Their discrete logs are public, so a voter can steer a running sum onto
/// one of them; `witness_at` then takes the next.
pub fn filler(tag: u64) -> Point {
    generator().mul(&num::BigUint::from(0xF111_0000_0000u64 + tag))
}

/// The circuit adds affine points, which has no answer when both have the same x coordinate
/// (a point plus itself or its negative). That holds for the sums it discards, too.
fn addable(p: Point, q: Point) -> bool {
    match (p, q) {
        (Point::Affine { x: a, .. }, Point::Affine { x: b, .. }) => a != b,
        _ => false,
    }
}

/// `real`, or the first filler for this slot that can be added to `base`. (At infinity there is
/// none; `sums_can_be_proved` then says no.)
fn stand_in(real: Option<Point>, base: Point, tag: u64) -> Point {
    real.unwrap_or_else(|| (0..4u64).map(|k| filler(tag + 1_000 * k)).find(|f| addable(base, *f)).unwrap_or(filler(tag)))
}

pub const ROLL_DEPTH: usize = crate::voter::ROLL_DEPTH;

pub fn roll_index_bits(index: u64) -> Vec<bool> {
    (0..ROLL_DEPTH).map(|i| (index >> i) & 1 == 1).collect()
}

/// Members-tree key of a commitment: its canonical 32-bit limbs, as a nullifier's.
pub fn member_bits(commitment: Digest) -> Vec<bool> {
    nullifier_bits(&crate::voter::nullifier_limbs(commitment))
}

pub fn member_registered(index: u64) -> Digest {
    HashOut { elements: [F::ONE, F::from_canonical_u64(index), F::ZERO, F::ZERO] }
}

pub fn member_disqualified() -> Digest {
    HashOut { elements: [F::TWO, F::ZERO, F::ZERO, F::ZERO] }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PriorityKind {
    Create,
    Register,
    Disqualify,
    Close,
    ForcedReject,
}

/// Witness for one priority op. Fields a kind does not use hold fillers.
#[derive(Clone, Debug)]
pub struct PriorityWitness {
    pub kind: PriorityKind,
    pub election_id: u32,
    /// The election leaf before the op (all zero for CREATE, whose slot is empty).
    pub leaf: ElectionLeaf,
    pub election_siblings: Vec<Digest>,
    // CREATE
    pub config: [u32; 8],
    pub joint_key: Point,
    pub option_count: usize,
    /// Bit i set when option i opens a question.
    pub question_starts: u8,
    pub start: u64,
    pub cutoff: u64,
    // REGISTER, DISQUALIFY (commitment); FORCED_BALLOT (commitment, nullifier)
    pub commitment: Digest,
    pub reason: u64,
    pub member_old: Digest,
    pub member_siblings: Vec<Digest>,
    pub roll_index: u64,
    pub roll_old: Digest,
    pub roll_siblings: Vec<Digest>,
    pub nullifier: [u32; NULLIFIER_LIMBS],
    /// FORCED_BALLOT: the eligible root the voter proved against (L1's claim).
    pub claim_root: Digest,
    // CLOSE
    pub accumulator: Accumulator,
}

impl ElectionLeaf {
    pub fn zero() -> Self {
        let z = zero_digest();
        Self {
            config: z,
            election_key: z,
            eligible_root: z,
            members_root: z,
            nullifier_root: z,
            accumulator: z,
            roll_size: 0,
            ballot_count: 0,
            status: 0,
            start_time: 0,
            cutoff_time: 0,
        }
    }
}

impl PriorityWitness {
    pub fn filler(kind: PriorityKind) -> Self {
        let z = zero_digest();
        Self {
            kind,
            election_id: 0,
            leaf: ElectionLeaf::zero(),
            election_siblings: vec![z; ELECTION_DEPTH],
            config: [0; 8],
            joint_key: filler(700),
            option_count: 2,
            question_starts: 1,
            start: 0,
            cutoff: 1,
            commitment: z,
            reason: 0,
            member_old: z,
            member_siblings: vec![z; NULLIFIER_DEPTH],
            roll_index: 0,
            roll_old: z,
            roll_siblings: vec![z; ROLL_DEPTH],
            nullifier: [0; NULLIFIER_LIMBS],
            claim_root: z,
            accumulator: (0..MAX_OPTIONS as u64).map(|i| (filler(600 + 2 * i), filler(601 + 2 * i))).collect(),
        }
    }
}

/// Everything the chunk circuit needs to apply one BALLOT op, taken from the pre-state.
/// The nullifier and commitment come from the voter proof's public inputs.
#[derive(Clone, Debug)]
pub struct BallotWitness {
    pub election_id: u32,
    pub leaf: ElectionLeaf,
    pub election_siblings: Vec<Digest>,
    pub nullifier: [u32; NULLIFIER_LIMBS],
    pub old_value: Digest,
    pub nullifier_siblings: Vec<Digest>,
    pub commitment: Digest,
    /// An accepted FORCED_BALLOT from the L1 queue rather than an L2 ballot. Its voter proof
    /// was checked on L1, so the slot takes a dummy proof and these claim values instead.
    pub forced: bool,
    /// The eligible root the ballot was proved against (the leaf's, for an L2 ballot).
    pub claim_root: Digest,
    pub voter_proof: crate::circuit::Proof,
    pub joint_key: Point,
    pub option_count: usize,
    pub question_starts: u8,
    /// The ballot's ciphertexts, padded to `MAX_OPTIONS` with fillers.
    pub ciphertexts: Vec<Ciphertext>,
    /// The ciphertexts this nullifier stored before (a revote), or fillers.
    pub old_ciphertexts: Vec<Ciphertext>,
    pub accumulator: Accumulator,
}

pub const OP_CREATE: u8 = 1;
pub const OP_REGISTER: u8 = 2;
pub const OP_DISQUALIFY: u8 = 3;
pub const OP_BALLOT: u8 = 4;
pub const OP_FORCED: u8 = 5;
pub const OP_CLOSE: u8 = 6;

/// Running SHA-256 chain over op records: ops' = sha256(ops || record), starting at zero.
/// L1 recomputes it from pubdata with the sha256 precompile.
pub type OpsHash = [u8; 32];
pub const OPS_START: OpsHash = [0; 32];
pub const BALLOT_RECORD_BYTES: usize = 70;
pub const PRIORITY_RECORD_BYTES: usize = 134;

pub fn sha256(bytes: &[u8]) -> [u8; 32] {
    use sha2::Digest as _;
    sha2::Sha256::digest(bytes).into()
}

pub fn ops_append(ops: OpsHash, record: &[u8]) -> OpsHash {
    let mut v = ops.to_vec();
    v.extend_from_slice(record);
    sha256(&v)
}

/// A canonical Goldilocks element as 8 big-endian bytes.
pub fn element_bytes(e: F) -> [u8; 8] {
    e.to_canonical_u64().to_be_bytes()
}

pub fn digest_bytes(d: Digest) -> [u8; 32] {
    let mut out = [0u8; 32];
    for (i, e) in d.elements.iter().enumerate() {
        out[8 * i..8 * i + 8].copy_from_slice(&element_bytes(*e));
    }
    out
}

pub fn limb_bytes(limbs: &[u32]) -> Vec<u8> {
    limbs.iter().flat_map(|l| l.to_be_bytes()).collect()
}

/// L1's 32-byte config hash as eight big-endian 32-bit limbs, and its leaf digest.
pub fn config_limbs(config: &[u8; 32]) -> [u32; 8] {
    std::array::from_fn(|i| u32::from_be_bytes(config[4 * i..4 * i + 4].try_into().unwrap()))
}

pub fn config_digest(config: &[u8; 32]) -> Digest {
    hash(&config_limbs(config).map(F::from_canonical_u32))
}

/// BALLOT / accepted FORCED_BALLOT record (70 bytes):
/// type(4 + forced) id(4) nullifier(32) commitment(32) forced(1). For a forced ballot the
/// commitment field holds `forced_binding(commitment, eligibleRoot)` (see `ballot_field`).
pub fn ballot_record(election_id: u32, nullifier: &[u32; NULLIFIER_LIMBS], commitment: Digest, forced: bool) -> Vec<u8> {
    let mut v = vec![OP_BALLOT + forced as u8];
    v.extend_from_slice(&election_id.to_be_bytes());
    v.extend(limb_bytes(nullifier));
    v.extend_from_slice(&digest_bytes(commitment));
    v.push(forced as u8);
    debug_assert_eq!(v.len(), BALLOT_RECORD_BYTES);
    v
}

/// What binds a forced ballot to its L1 request: Poseidon(commitment || eligibleRoot), which
/// L1 computes in `forceBallot`. The commitment fixes the ciphertexts; the eligible root is
/// the roll the voter proved against, which the circuits compare with the election leaf.
pub fn forced_binding(commitment: Digest, eligible_root: Digest) -> Digest {
    let mut v = commitment.elements.to_vec();
    v.extend_from_slice(&eligible_root.elements);
    hash(&v)
}

/// The ballot record's commitment field for a ballot witness.
pub fn ballot_field(w: &BallotWitness) -> Digest {
    if w.forced {
        forced_binding(w.commitment, w.claim_root)
    } else {
        w.commitment
    }
}

pub fn ballot_op(ops: OpsHash, election_id: u32, nullifier: &[u32; NULLIFIER_LIMBS], commitment: Digest, forced: bool) -> OpsHash {
    ops_append(ops, &ballot_record(election_id, nullifier, commitment, forced))
}

/// Priority record (134 bytes): type(1) id(4) body(129), the body zero-padded.
/// CREATE: config(32) start(4) cutoff(4) options(1) questionStarts(1) jointKey(80).
/// REGISTER: commitment(32). DISQUALIFY: commitment(32) reason(2).
/// CLOSE: ballotCount(4) accumulatorDigest(32).
/// FORCED_BALLOT rejected: nullifier(32) forced_binding(32) accepted(1) = 0.
pub fn priority_record(w: &PriorityWitness) -> Vec<u8> {
    let mut v = Vec::with_capacity(PRIORITY_RECORD_BYTES);
    match w.kind {
        PriorityKind::Create => {
            v.push(OP_CREATE);
            v.extend_from_slice(&w.election_id.to_be_bytes());
            v.extend(limb_bytes(&w.config));
            v.extend_from_slice(&(w.start as u32).to_be_bytes());
            v.extend_from_slice(&(w.cutoff as u32).to_be_bytes());
            v.push(w.option_count as u8);
            v.push(w.question_starts);
            for e in w.joint_key.limbs() {
                v.extend_from_slice(&element_bytes(e));
            }
        }
        PriorityKind::Register => {
            v.push(OP_REGISTER);
            v.extend_from_slice(&w.election_id.to_be_bytes());
            v.extend_from_slice(&digest_bytes(w.commitment));
        }
        PriorityKind::Disqualify => {
            v.push(OP_DISQUALIFY);
            v.extend_from_slice(&w.election_id.to_be_bytes());
            v.extend_from_slice(&digest_bytes(w.commitment));
            v.extend_from_slice(&(w.reason as u16).to_be_bytes());
        }
        PriorityKind::Close => {
            v.push(OP_CLOSE);
            v.extend_from_slice(&w.election_id.to_be_bytes());
            v.extend_from_slice(&(w.leaf.ballot_count as u32).to_be_bytes());
            v.extend_from_slice(&digest_bytes(w.leaf.accumulator));
        }
        PriorityKind::ForcedReject => {
            v.push(OP_FORCED);
            v.extend_from_slice(&w.election_id.to_be_bytes());
            v.extend(limb_bytes(&w.nullifier));
            v.extend_from_slice(&digest_bytes(forced_binding(w.commitment, w.claim_root)));
            v.push(0);
        }
    }
    v.resize(PRIORITY_RECORD_BYTES, 0);
    v
}

pub fn priority_op(ops: OpsHash, w: &PriorityWitness) -> OpsHash {
    ops_append(ops, &priority_record(w))
}

/// The deployment domain: Poseidon(chain id, rollup address as five big-endian 32-bit limbs).
pub fn domain_of(chain_id: u32, rollup: &[u8; 20]) -> Digest {
    let mut v = vec![F::from_canonical_u32(chain_id)];
    v.extend((0..5).map(|i| F::from_canonical_u32(u32::from_be_bytes(rollup[4 * i..4 * i + 4].try_into().unwrap()))));
    hash(&v)
}

/// The value `ZkVotingRollup` passes to the batch verifier:
/// sha256(prevRoot(32) newRoot(32) batchNumber(8) timestamp(8) chainId(8) rollup(20) ops(32))
/// with the top three bits cleared (a 253-bit value, as `FriBatchVerifier` takes it).
pub fn batch_commitment(
    prev: Digest,
    new: Digest,
    batch_number: u64,
    timestamp: u64,
    chain_id: u32,
    rollup: &[u8; 20],
    ops: OpsHash,
) -> [u8; 32] {
    let mut v = Vec::with_capacity(140);
    v.extend_from_slice(&digest_bytes(prev));
    v.extend_from_slice(&digest_bytes(new));
    v.extend_from_slice(&batch_number.to_be_bytes());
    v.extend_from_slice(&timestamp.to_be_bytes());
    v.extend_from_slice(&(chain_id as u64).to_be_bytes());
    v.extend_from_slice(rollup);
    v.extend_from_slice(&ops);
    let mut c = sha256(&v);
    c[0] &= 0x1f;
    c
}

/// Roots of an empty roll (depth 20) and an empty members / nullifier tree (depth 256).
pub fn empty_roots() -> (Digest, Digest, Digest) {
    let deep = SparseTree::new(NULLIFIER_DEPTH).root();
    (SparseTree::new(ROLL_DEPTH).root(), deep, deep)
}

/// An L2 BALLOT op appended to the running ops hash, exactly as the circuit does.
pub fn ops_step(ops: OpsHash, election_id: u32, nullifier: &[u32; NULLIFIER_LIMBS], commitment: Digest) -> OpsHash {
    ballot_op(ops, election_id, nullifier, commitment, false)
}

#[derive(Clone)]
pub struct State {
    pub elections: SparseTree,
    pub leaves: HashMap<u32, ElectionLeaf>,
    pub nullifiers: HashMap<u32, SparseTree>,
    /// (joint key, option count, question starts) per election.
    pub keys: HashMap<u32, (Point, usize, u8)>,
    pub accumulators: HashMap<u32, Accumulator>,
    pub rolls: HashMap<u32, SparseTree>,
    pub members: HashMap<u32, SparseTree>,
    /// The operator's private copy of each stored ballot, for revotes.
    pub ballots: HashMap<(u32, [u32; NULLIFIER_LIMBS]), Vec<Ciphertext>>,
}

impl Default for State {
    fn default() -> Self {
        Self::new()
    }
}

impl State {
    pub fn new() -> Self {
        Self {
            elections: SparseTree::new(ELECTION_DEPTH),
            leaves: HashMap::new(),
            nullifiers: HashMap::new(),
            keys: HashMap::new(),
            accumulators: HashMap::new(),
            rolls: HashMap::new(),
            members: HashMap::new(),
            ballots: HashMap::new(),
        }
    }

    pub fn root(&self) -> Digest {
        self.elections.root()
    }

    fn put(&mut self, id: u32, leaf: ElectionLeaf) {
        self.elections.set(&election_bits(id), leaf.hash());
        self.leaves.insert(id, leaf);
    }

    /// CREATE_ELECTION with its ballot layout (`question_sizes`: options per question). The
    /// roll and members start empty; the accumulator at (G, PK).
    #[allow(clippy::too_many_arguments)]
    pub fn create(
        &mut self,
        id: u32,
        config: [u8; 32],
        joint_key: Point,
        question_sizes: &[usize],
        start: u64,
        cutoff: u64,
    ) -> Result<PriorityWitness> {
        if self.leaves.contains_key(&id) {
            bail!("election {id} exists");
        }
        let Ok((option_count, question_starts)) = layout(question_sizes) else { bail!("bad ballot layout") };
        if start >= cutoff || cutoff >= 1 << 32 {
            bail!("bad election config");
        }
        let mut w = self.priority_witness(PriorityKind::Create, id);
        w.config = config_limbs(&config);
        w.joint_key = joint_key;
        w.option_count = option_count;
        w.question_starts = question_starts;
        w.start = start;
        w.cutoff = cutoff;
        let nullifiers = SparseTree::new(NULLIFIER_DEPTH);
        let roll = SparseTree::new(ROLL_DEPTH);
        let members = SparseTree::new(NULLIFIER_DEPTH);
        let acc = empty_accumulator(joint_key);
        let leaf = ElectionLeaf {
            config: config_digest(&config),
            election_key: election_key(joint_key, option_count, question_starts),
            eligible_root: roll.root(),
            members_root: members.root(),
            nullifier_root: nullifiers.root(),
            accumulator: accumulator_hash(&acc),
            roll_size: 0,
            ballot_count: 0,
            status: STATUS_OPEN,
            start_time: start,
            cutoff_time: cutoff,
        };
        self.nullifiers.insert(id, nullifiers);
        self.rolls.insert(id, roll);
        self.members.insert(id, members);
        self.keys.insert(id, (joint_key, option_count, question_starts));
        self.accumulators.insert(id, acc);
        self.put(id, leaf);
        Ok(w)
    }

    /// Test and benchmark shorthand: create an election and register a roll.
    #[allow(clippy::too_many_arguments)]
    pub fn create_election(
        &mut self,
        id: u32,
        config: [u8; 32],
        joint_key: Point,
        question_sizes: &[usize],
        roll: &[Digest],
        start: u64,
        cutoff: u64,
    ) {
        self.create(id, config, joint_key, question_sizes, start, cutoff).unwrap();
        for c in roll {
            self.register(id, *c).unwrap();
        }
    }

    /// REGISTER one commitment: appended to the roll, unless already registered or
    /// disqualified (then a no-op, as the operator does).
    pub fn register(&mut self, id: u32, commitment: Digest) -> Result<PriorityWitness> {
        if commitment == zero_digest() {
            bail!("zero commitment");
        }
        let mut w = self.member_witness(PriorityKind::Register, id, commitment)?;
        let mut leaf = self.leaves[&id];
        if w.member_old == zero_digest() {
            let index = leaf.roll_size;
            let roll = self.rolls.get_mut(&id).unwrap();
            let bits = roll_index_bits(index);
            w.roll_index = index;
            w.roll_old = roll.get(&bits);
            w.roll_siblings = roll.siblings(&bits);
            roll.set(&bits, commitment);
            let members = self.members.get_mut(&id).unwrap();
            members.set(&member_bits(commitment), member_registered(index));
            leaf.eligible_root = roll.root();
            leaf.members_root = members.root();
            leaf.roll_size += 1;
            self.put(id, leaf);
        }
        Ok(w)
    }

    /// DISQUALIFY: mark the commitment; if it was registered, clear its roll entry.
    pub fn disqualify(&mut self, id: u32, commitment: Digest, reason: u16) -> Result<PriorityWitness> {
        let mut w = self.member_witness(PriorityKind::Disqualify, id, commitment)?;
        w.reason = reason as u64;
        let mut leaf = self.leaves[&id];
        let old = w.member_old;
        if old.elements[0] == F::ONE {
            let index = old.elements[1].to_canonical_u64();
            let roll = self.rolls.get_mut(&id).unwrap();
            let bits = roll_index_bits(index);
            w.roll_index = index;
            w.roll_old = roll.get(&bits);
            w.roll_siblings = roll.siblings(&bits);
            roll.set(&bits, zero_digest());
            leaf.eligible_root = roll.root();
        }
        let members = self.members.get_mut(&id).unwrap();
        members.set(&member_bits(commitment), member_disqualified());
        leaf.members_root = members.root();
        self.put(id, leaf);
        Ok(w)
    }

    /// CLOSE: status := closed. The response is the ballot count and the accumulator.
    pub fn close(&mut self, id: u32) -> Result<PriorityWitness> {
        let Some(&leaf) = self.leaves.get(&id) else { bail!("unknown election") };
        let mut w = self.priority_witness(PriorityKind::Close, id);
        w.accumulator = self.accumulators[&id].clone();
        let mut next = leaf;
        next.status = STATUS_CLOSED;
        self.put(id, next);
        Ok(w)
    }

    pub fn close_election(&mut self, id: u32) {
        self.close(id).unwrap();
    }

    /// True when an L1 forced ballot must be applied: the election is open and the voter
    /// proved against its roll. (L1 checked the proof, the key and the voting window.)
    pub fn forced_applies(&self, id: u32, claim_root: Digest) -> bool {
        self.leaves.get(&id).is_some_and(|l| l.status == STATUS_OPEN && l.eligible_root == claim_root)
    }

    /// A FORCED_BALLOT rejected (state unchanged): the election is not open, or the ballot was
    /// proved against another roll.
    pub fn forced_reject(
        &mut self,
        id: u32,
        nullifier: [u32; NULLIFIER_LIMBS],
        commitment: Digest,
        claim_root: Digest,
    ) -> Result<PriorityWitness> {
        if !self.leaves.contains_key(&id) {
            bail!("unknown election");
        }
        if self.forced_applies(id, claim_root) {
            bail!("an open election must take a forced ballot proved against its roll");
        }
        let mut w = self.priority_witness(PriorityKind::ForcedReject, id);
        w.nullifier = nullifier;
        w.commitment = commitment;
        w.claim_root = claim_root;
        Ok(w)
    }

    /// Apply an accepted FORCED_BALLOT. `ballot.proof` is any valid voter proof (the chunk
    /// circuit's dummy): the real one was checked on L1. No window check: L1 queued it inside
    /// the window.
    pub fn apply_forced(&mut self, ballot: &crate::voter::SignedBallot, claim_root: Digest) -> Result<BallotWitness> {
        if !self.forced_applies(ballot.election_id, claim_root) {
            bail!("the forced ballot must be rejected");
        }
        let mut w = self.apply(ballot, None)?;
        w.forced = true;
        w.claim_root = claim_root;
        Ok(w)
    }

    /// The witness skeleton for a priority op on `id` (tests use it to build invalid ops).
    pub fn priority_witness(&self, kind: PriorityKind, id: u32) -> PriorityWitness {
        let mut w = PriorityWitness::filler(kind);
        w.election_id = id;
        if let Some(leaf) = self.leaves.get(&id) {
            w.leaf = *leaf;
        }
        w.election_siblings = self.elections.siblings(&election_bits(id));
        w
    }

    fn member_witness(&self, kind: PriorityKind, id: u32, commitment: Digest) -> Result<PriorityWitness> {
        if !self.leaves.contains_key(&id) {
            bail!("unknown election");
        }
        let mut w = self.priority_witness(kind, id);
        let members = &self.members[&id];
        let bits = member_bits(commitment);
        w.commitment = commitment;
        w.member_old = members.get(&bits);
        w.member_siblings = members.siblings(&bits);
        Ok(w)
    }

    /// Apply a voter's BALLOT op at batch time `timestamp`, returning the circuit witness.
    /// A revote (nullifier already used) replaces the commitment and leaves the count.
    /// The voter proof is checked by the circuit, not here.
    pub fn apply_ballot(&mut self, ballot: &crate::voter::SignedBallot, timestamp: u64) -> Result<BallotWitness> {
        self.apply(ballot, Some(timestamp))
    }

    fn apply(&mut self, ballot: &crate::voter::SignedBallot, timestamp: Option<u64>) -> Result<BallotWitness> {
        let (election_id, nullifier, commitment) = (ballot.election_id, ballot.nullifier, ballot.commitment);
        let Some(&leaf) = self.leaves.get(&election_id) else { bail!("unknown election") };
        if leaf.status != STATUS_OPEN {
            bail!("election not open");
        }
        if timestamp.is_some_and(|t| t < leaf.start_time || t >= leaf.cutoff_time) {
            bail!("outside the voting window");
        }
        if commitment == zero_digest() {
            bail!("zero commitment");
        }
        let (_, option_count, _) = self.keys[&election_id];
        if ballot.ciphertexts.len() != option_count {
            bail!("wrong number of options");
        }
        let witness = self.witness_for(ballot);
        if !witness.sums_can_be_proved() {
            bail!("this ballot cannot be added to the running sum; encrypt it again with fresh randomness");
        }
        let tree = self.nullifiers.get_mut(&election_id).unwrap();
        let bits = nullifier_bits(&nullifier);
        let is_new = tree.get(&bits) == zero_digest();
        tree.set(&bits, commitment);
        let acc = self.accumulators.get_mut(&election_id).unwrap();
        let old = self.ballots.insert((election_id, nullifier), ballot.ciphertexts.clone());
        for (i, (c1, c2)) in ballot.ciphertexts.iter().enumerate() {
            let (o1, o2) = old.as_ref().map(|o| o[i]).unwrap_or((Point::Infinity, Point::Infinity));
            acc[i] = (acc[i].0.sub(o1).add(*c1), acc[i].1.sub(o2).add(*c2));
        }
        let mut next = leaf;
        next.nullifier_root = tree.root();
        next.ballot_count += u64::from(is_new);
        next.accumulator = accumulator_hash(acc);
        self.put(election_id, next);
        Ok(witness)
    }

    /// The witness for a ballot against the current state, without checking or applying it.
    /// Tests use it to build ballots the circuit must refuse.
    pub fn witness_for(&self, ballot: &crate::voter::SignedBallot) -> BallotWitness {
        self.witness_at(ballot.election_id, ballot)
    }

    /// As `witness_for`, but against another election's leaf (tests: a misdirected ballot).
    pub fn witness_at(&self, election_id: u32, ballot: &crate::voter::SignedBallot) -> BallotWitness {
        let (nullifier, commitment) = (ballot.nullifier, ballot.commitment);
        let leaf = self.leaves[&election_id];
        let (joint_key, option_count, question_starts) = self.keys[&election_id];
        let old = self.ballots.get(&(election_id, nullifier)).cloned().unwrap_or_default();
        let tree = &self.nullifiers[&election_id];
        let bits = nullifier_bits(&nullifier);
        let old_value = tree.get(&bits);
        let accumulator = self.accumulators[&election_id].clone();
        let mut ciphertexts = Vec::with_capacity(MAX_OPTIONS);
        let mut old_ciphertexts = Vec::with_capacity(MAX_OPTIONS);
        for (i, sum) in accumulator.iter().enumerate() {
            let (new, prev, t) = (ballot.ciphertexts.get(i), old.get(i), 2 * i as u64);
            let o = (stand_in(prev.map(|c| c.0), sum.0, 100 + t), stand_in(prev.map(|c| c.1), sum.1, 101 + t));
            // What the new ballot is added to: the sum without the old one, on a revote.
            let base = if old_value == zero_digest() { *sum } else { (sum.0.sub(o.0), sum.1.sub(o.1)) };
            ciphertexts.push((stand_in(new.map(|c| c.0), base.0, t), stand_in(new.map(|c| c.1), base.1, 1 + t)));
            old_ciphertexts.push(o);
        }
        BallotWitness {
            election_id,
            leaf,
            election_siblings: self.elections.siblings(&election_bits(election_id)),
            nullifier,
            old_value,
            nullifier_siblings: tree.siblings(&bits),
            commitment,
            forced: false,
            claim_root: leaf.eligible_root,
            voter_proof: ballot.proof.clone(),
            joint_key,
            option_count,
            question_starts,
            ciphertexts,
            old_ciphertexts,
            accumulator,
        }
    }
}

impl BallotWitness {
    /// True when the circuit has an answer for every point addition of this ballot, in its
    /// order: sum - old (kept on a revote only), then + new. A voter who picks their own
    /// randomness can hit the exception (c1 = G in the first ballot, for one); it must be
    /// refused here, because a batch that contains it can never be proved.
    pub fn sums_can_be_proved(&self) -> bool {
        let revote = self.old_value != zero_digest();
        let one = |sum: Point, old: Point, new: Point| {
            if !addable(sum, old) {
                return false;
            }
            addable(if revote { sum.sub(old) } else { sum }, new)
        };
        (0..MAX_OPTIONS).all(|i| {
            let (sum, old, new) = (self.accumulator[i], self.old_ciphertexts[i], self.ciphertexts[i]);
            one(sum.0, old.0, new.0) && one(sum.1, old.1, new.1)
        })
    }
}
