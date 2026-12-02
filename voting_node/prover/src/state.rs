//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Native (out-of-circuit) model of the hybrid L2 state and the witness each ballot needs.
//! Every rule here is a rule `circuit.rs` proves.
//!
//! - State tree: sparse Merkle tree of depth 32 keyed by election id (bit i picks the side at
//!   level i, from the leaves). Empty leaf is the zero digest.
//! - Election leaf: Poseidon(config(4), electionKey(4), eligibleRoot(4), nullifierRoot(4),
//!   accumulator(4), ballotCount, status, startTime, cutoffTime), 24 Goldilocks elements.
//!   electionKey = Poseidon(joint key, option count), as the voter proof exposes it.
//! - Accumulator: per option i < 8, the ElGamal sum (A1_i, A2_i) on ecGFp5, starting at
//!   (G, PK), an encryption of 0, so no sum is ever the identity. Its digest is Poseidon of the
//!   16 points' limbs. Decryption: A2 - s A1 = (sum of votes) G.
//! - Nullifier tree per election: depth 256, keyed by the 254-bit nullifier as eight 32-bit
//!   limbs (little-endian). The value is the ballot commitment (zero means unused).
//! - Node hash: Poseidon(left(4) || right(4)), plonky2 `hash_no_pad`.

use std::collections::HashMap;

use crate::ecgfp5::{generator, Point};
use crate::voter::{election_key, Ciphertext, MAX_OPTIONS};

use anyhow::{bail, Result};
use plonky2::field::goldilocks_field::GoldilocksField;
use plonky2::field::types::Field;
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
    pub nullifier_root: Digest,
    pub accumulator: Digest,
    pub ballot_count: u64,
    pub status: u64,
    pub start_time: u64,
    pub cutoff_time: u64,
}

impl ElectionLeaf {
    pub fn fields(&self) -> Vec<F> {
        let mut v = Vec::with_capacity(24);
        for d in [self.config, self.election_key, self.eligible_root, self.nullifier_root, self.accumulator] {
            v.extend_from_slice(&d.elements);
        }
        for x in [self.ballot_count, self.status, self.start_time, self.cutoff_time] {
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
/// multiples of G, so no discarded addition hits an exceptional case.
pub fn filler(tag: u64) -> Point {
    generator().mul(&num::BigUint::from(0xF111_0000_0000u64 + tag))
}

fn padded(cts: &[Ciphertext], tag: u64) -> Vec<Ciphertext> {
    (0..MAX_OPTIONS).map(|i| cts.get(i).copied().unwrap_or((filler(tag + 2 * i as u64), filler(tag + 2 * i as u64 + 1)))).collect()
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
    pub voter_proof: crate::circuit::Proof,
    pub joint_key: Point,
    pub option_count: usize,
    /// The ballot's ciphertexts, padded to `MAX_OPTIONS` with fillers.
    pub ciphertexts: Vec<Ciphertext>,
    /// The ciphertexts this nullifier stored before (a revote), or fillers.
    pub old_ciphertexts: Vec<Ciphertext>,
    pub accumulator: Accumulator,
}

/// One BALLOT op appended to the running ops hash, exactly as the circuit does.
pub fn ops_step(ops: Digest, election_id: u32, nullifier: &[u32; NULLIFIER_LIMBS], commitment: Digest) -> Digest {
    let mut v = ops.elements.to_vec();
    v.push(F::from_canonical_u32(election_id));
    v.extend(nullifier.iter().map(|&l| F::from_canonical_u32(l)));
    v.extend_from_slice(&commitment.elements);
    hash(&v)
}

#[derive(Clone)]
pub struct State {
    pub elections: SparseTree,
    pub leaves: HashMap<u32, ElectionLeaf>,
    pub nullifiers: HashMap<u32, SparseTree>,
    /// (joint key, option count) per election.
    pub keys: HashMap<u32, (Point, usize)>,
    pub accumulators: HashMap<u32, Accumulator>,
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

    /// CREATE_ELECTION (a priority op; proven by a later circuit, applied natively here).
    #[allow(clippy::too_many_arguments)]
    pub fn create_election(
        &mut self,
        id: u32,
        config: Digest,
        joint_key: Point,
        option_count: usize,
        eligible_root: Digest,
        start: u64,
        cutoff: u64,
    ) {
        let tree = SparseTree::new(NULLIFIER_DEPTH);
        let acc = empty_accumulator(joint_key);
        let leaf = ElectionLeaf {
            config,
            election_key: election_key(joint_key, option_count),
            eligible_root,
            nullifier_root: tree.root(),
            accumulator: accumulator_hash(&acc),
            ballot_count: 0,
            status: STATUS_OPEN,
            start_time: start,
            cutoff_time: cutoff,
        };
        self.nullifiers.insert(id, tree);
        self.keys.insert(id, (joint_key, option_count));
        self.accumulators.insert(id, acc);
        self.put(id, leaf);
    }

    /// CLOSE: status := closed.
    pub fn close_election(&mut self, id: u32) {
        let mut leaf = self.leaves[&id];
        leaf.status = STATUS_CLOSED;
        self.put(id, leaf);
    }

    /// Apply a voter's BALLOT op at batch time `timestamp`, returning the circuit witness.
    /// A revote (nullifier already used) replaces the commitment and leaves the count.
    /// The voter proof is checked by the circuit, not here.
    pub fn apply_ballot(&mut self, ballot: &crate::voter::SignedBallot, timestamp: u64) -> Result<BallotWitness> {
        let (election_id, nullifier, commitment) = (ballot.election_id, ballot.nullifier, ballot.commitment);
        let Some(&leaf) = self.leaves.get(&election_id) else { bail!("unknown election") };
        if leaf.status != STATUS_OPEN {
            bail!("election not open");
        }
        if timestamp < leaf.start_time || timestamp >= leaf.cutoff_time {
            bail!("outside the voting window");
        }
        if commitment == zero_digest() {
            bail!("zero commitment");
        }
        let (_, option_count) = self.keys[&election_id];
        if ballot.ciphertexts.len() != option_count {
            bail!("wrong number of options");
        }
        let witness = self.witness_for(ballot);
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
        let (joint_key, option_count) = self.keys[&election_id];
        let old = self.ballots.get(&(election_id, nullifier)).cloned().unwrap_or_default();
        let tree = &self.nullifiers[&election_id];
        let bits = nullifier_bits(&nullifier);
        BallotWitness {
            election_id,
            leaf,
            election_siblings: self.elections.siblings(&election_bits(election_id)),
            nullifier,
            old_value: tree.get(&bits),
            nullifier_siblings: tree.siblings(&bits),
            commitment,
            voter_proof: ballot.proof.clone(),
            joint_key,
            option_count,
            ciphertexts: padded(&ballot.ciphertexts, 0),
            old_ciphertexts: padded(&old, 100),
            accumulator: self.accumulators[&election_id].clone(),
        }
    }
}
