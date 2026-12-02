//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Chunk circuit: applies up to `slots` BALLOT ops to the state root, in order. Each ballot
//! carries a voter proof (`voter.rs`), verified here by recursion and bound to the election.
//! Aggregation circuit: verifies two proofs of the level below and chains them.
//!
//! Public inputs of both (21 elements):
//!   [0..4)   prev state root      [4..8)   new state root
//!   [8..12)  ops hash in          [12..16) ops hash out
//!   [16]     batch timestamp      [17..21) domain (chain id and rollup)
//! Chaining requires left.new == right.prev, left.opsOut == right.opsIn and equal timestamp
//! and domain, so a root proof covers one batch's ops, in order, from prev to new.

use anyhow::Result;
use plonky2::field::types::Field;
use plonky2::hash::hash_types::HashOutTarget;
use plonky2::hash::poseidon::PoseidonHash;
use plonky2::iop::target::{BoolTarget, Target};
use plonky2::iop::witness::{PartialWitness, WitnessWrite};
use plonky2::plonk::circuit_builder::CircuitBuilder;
use plonky2::plonk::circuit_data::{CircuitConfig, CircuitData};
use plonky2::plonk::config::PoseidonGoldilocksConfig;
use plonky2::plonk::proof::{ProofWithPublicInputs, ProofWithPublicInputsTarget};

use crate::state::{zero_digest, BallotWitness, Digest, F, ELECTION_DEPTH, NULLIFIER_DEPTH, STATUS_OPEN};
use crate::voter::VoterCircuit;

pub const D: usize = 2;
pub type C = PoseidonGoldilocksConfig;
pub type Proof = ProofWithPublicInputs<F, C, D>;
pub const PUBLIC_INPUTS: usize = 21;

type Builder = CircuitBuilder<F, D>;

fn hash_targets(b: &mut Builder, inputs: Vec<Target>) -> HashOutTarget {
    b.hash_n_to_hash_no_pad::<PoseidonHash>(inputs)
}

fn select_hash(b: &mut Builder, cond: BoolTarget, x: HashOutTarget, y: HashOutTarget) -> HashOutTarget {
    let elements = std::array::from_fn(|i| b.select(cond, x.elements[i], y.elements[i]));
    HashOutTarget { elements }
}

/// x == y whenever cond is set.
fn assert_eq_if(b: &mut Builder, cond: BoolTarget, x: Target, y: Target) {
    let d = b.sub(x, y);
    let m = b.mul(cond.target, d);
    b.assert_zero(m);
}

fn assert_hash_eq_if(b: &mut Builder, cond: BoolTarget, x: HashOutTarget, y: HashOutTarget) {
    for i in 0..4 {
        assert_eq_if(b, cond, x.elements[i], y.elements[i]);
    }
}

fn is_zero_hash(b: &mut Builder, h: HashOutTarget) -> BoolTarget {
    let zero = b.zero();
    let mut all = b._true();
    for e in h.elements {
        let z = b.is_equal(e, zero);
        all = b.and(all, z);
    }
    all
}

/// Root of a sparse tree from a leaf: bit i picks the side at level i, from the leaves.
fn root_from(b: &mut Builder, leaf: HashOutTarget, bits: &[BoolTarget], siblings: &[HashOutTarget]) -> HashOutTarget {
    let mut h = leaf;
    for (bit, sib) in bits.iter().zip(siblings) {
        let mut v: Vec<Target> = (0..4).map(|i| b.select(*bit, sib.elements[i], h.elements[i])).collect();
        v.extend((0..4).map(|i| b.select(*bit, h.elements[i], sib.elements[i])));
        h = hash_targets(b, v);
    }
    h
}

struct LeafTargets {
    config: HashOutTarget,
    election_key: HashOutTarget,
    eligible_root: HashOutTarget,
    nullifier_root: HashOutTarget,
    accumulator: HashOutTarget,
    ballot_count: Target,
    status: Target,
    start_time: Target,
    cutoff_time: Target,
}

impl LeafTargets {
    fn new(b: &mut Builder) -> Self {
        Self {
            config: b.add_virtual_hash(),
            election_key: b.add_virtual_hash(),
            eligible_root: b.add_virtual_hash(),
            nullifier_root: b.add_virtual_hash(),
            accumulator: b.add_virtual_hash(),
            ballot_count: b.add_virtual_target(),
            status: b.add_virtual_target(),
            start_time: b.add_virtual_target(),
            cutoff_time: b.add_virtual_target(),
        }
    }

    fn hash_with(&self, b: &mut Builder, nullifier_root: HashOutTarget, ballot_count: Target) -> HashOutTarget {
        let mut v = Vec::with_capacity(24);
        for d in [self.config, self.election_key, self.eligible_root, nullifier_root, self.accumulator] {
            v.extend_from_slice(&d.elements);
        }
        v.extend([ballot_count, self.status, self.start_time, self.cutoff_time]);
        hash_targets(b, v)
    }
}

struct SlotTargets {
    active: BoolTarget,
    election_id: Target,
    leaf: LeafTargets,
    election_siblings: Vec<HashOutTarget>,
    old_value: HashOutTarget,
    nullifier_siblings: Vec<HashOutTarget>,
    voter_proof: ProofWithPublicInputsTarget<D>,
}

pub struct ChunkCircuit {
    pub data: CircuitData<F, C, D>,
    slots: Vec<SlotTargets>,
    prev_root: HashOutTarget,
    ops_in: HashOutTarget,
    timestamp: Target,
    domain: HashOutTarget,
    /// A valid voter proof for an unrelated dummy election; fills inactive slots.
    dummy_voter_proof: Proof,
}

fn hash_slice(pi: &[Target], at: usize) -> HashOutTarget {
    HashOutTarget { elements: [pi[at], pi[at + 1], pi[at + 2], pi[at + 3]] }
}

impl ChunkCircuit {
    pub fn build(slots: usize, voter: &VoterCircuit) -> Self {
        let mut b = Builder::new(CircuitConfig::standard_recursion_config());
        let prev_root = b.add_virtual_hash();
        let ops_in = b.add_virtual_hash();
        let timestamp = b.add_virtual_target();
        let domain = b.add_virtual_hash();
        let voter_vd = b.constant_verifier_data(&voter.data.verifier_only);
        b.range_check(timestamp, 32);
        let one = b.one();
        let status_open = b.constant(F::from_canonical_u64(STATUS_OPEN));

        let mut root = prev_root;
        let mut ops = ops_in;
        let mut slot_targets = Vec::with_capacity(slots);
        for _ in 0..slots {
            let active = b.add_virtual_bool_target_safe();
            let election_id = b.add_virtual_target();
            let leaf = LeafTargets::new(&mut b);
            let election_siblings: Vec<_> = (0..ELECTION_DEPTH).map(|_| b.add_virtual_hash()).collect();
            let old_value = b.add_virtual_hash();
            let nullifier_siblings: Vec<_> = (0..NULLIFIER_DEPTH).map(|_| b.add_virtual_hash()).collect();

            // The voter proof is valid, and (when active) is for this deployment, this election,
            // its roll and its key. Its nullifier and commitment are the ones applied below.
            let voter_proof = b.add_virtual_proof_with_pis(&voter.data.common);
            b.verify_proof::<C>(&voter_proof, &voter_vd, &voter.data.common);
            let vpi = voter_proof.public_inputs.clone();
            assert_hash_eq_if(&mut b, active, hash_slice(&vpi, 0), domain);
            assert_eq_if(&mut b, active, vpi[4], election_id);
            assert_hash_eq_if(&mut b, active, hash_slice(&vpi, 5), leaf.eligible_root);
            assert_hash_eq_if(&mut b, active, hash_slice(&vpi, 21), leaf.election_key);
            let nullifier: Vec<Target> = vpi[9..17].to_vec();
            let commitment = hash_slice(&vpi, 17);

            // The election leaf is in the current state.
            let election_bits = b.split_le(election_id, ELECTION_DEPTH);
            let old_leaf = leaf.hash_with(&mut b, leaf.nullifier_root, leaf.ballot_count);
            let computed = root_from(&mut b, old_leaf, &election_bits, &election_siblings);
            assert_hash_eq_if(&mut b, active, computed, root);

            // Open, and start <= timestamp < cutoff (all 32-bit).
            assert_eq_if(&mut b, active, leaf.status, status_open);
            let since_start = b.sub(timestamp, leaf.start_time);
            let since_start = b.mul(active.target, since_start);
            b.range_check(since_start, 32);
            let to_cutoff = b.sub(leaf.cutoff_time, timestamp);
            let to_cutoff = b.sub(to_cutoff, one);
            let to_cutoff = b.mul(active.target, to_cutoff);
            b.range_check(to_cutoff, 32);

            // The commitment is non-zero (zero means "unused" in the nullifier tree).
            let zero_commitment = is_zero_hash(&mut b, commitment);
            let zero = b.zero();
            assert_eq_if(&mut b, active, zero_commitment.target, zero);

            // The nullifier's current value is old_value; a zero value is a first ballot.
            let nullifier_bits: Vec<BoolTarget> =
                nullifier.iter().flat_map(|&limb| b.split_le(limb, 32)).collect();
            let computed = root_from(&mut b, old_value, &nullifier_bits, &nullifier_siblings);
            assert_hash_eq_if(&mut b, active, computed, leaf.nullifier_root);
            let is_new = is_zero_hash(&mut b, old_value);

            // Store the commitment, count a first ballot, and write the leaf back.
            let new_nullifier_root = root_from(&mut b, commitment, &nullifier_bits, &nullifier_siblings);
            let new_count = b.add(leaf.ballot_count, is_new.target);
            let new_leaf = leaf.hash_with(&mut b, new_nullifier_root, new_count);
            let new_root = root_from(&mut b, new_leaf, &election_bits, &election_siblings);
            root = select_hash(&mut b, active, new_root, root);

            let mut words = ops.elements.to_vec();
            words.push(election_id);
            words.extend_from_slice(&nullifier);
            words.extend_from_slice(&commitment.elements);
            let next_ops = hash_targets(&mut b, words);
            ops = select_hash(&mut b, active, next_ops, ops);

            slot_targets.push(SlotTargets {
                active,
                election_id,
                leaf,
                election_siblings,
                old_value,
                nullifier_siblings,
                voter_proof,
            });
        }

        b.register_public_inputs(&prev_root.elements);
        b.register_public_inputs(&root.elements);
        b.register_public_inputs(&ops_in.elements);
        b.register_public_inputs(&ops.elements);
        b.register_public_input(timestamp);
        b.register_public_inputs(&domain.elements);
        let data = b.build::<C>();
        let dummy_voter_proof = dummy_voter_proof(voter);
        Self { data, slots: slot_targets, prev_root, ops_in, timestamp, domain, dummy_voter_proof }
    }

    pub fn slots(&self) -> usize {
        self.slots.len()
    }

    /// Prove `ballots` (at most `slots`) applied from `prev_root`; unused slots are inactive.
    pub fn prove(
        &self,
        domain: Digest,
        prev_root: Digest,
        ops_in: Digest,
        timestamp: u64,
        ballots: &[BallotWitness],
    ) -> Result<Proof> {
        anyhow::ensure!(ballots.len() <= self.slots.len(), "too many ballots for this chunk");
        let mut pw = PartialWitness::new();
        pw.set_hash_target(self.domain, domain)?;
        pw.set_hash_target(self.prev_root, prev_root)?;
        pw.set_hash_target(self.ops_in, ops_in)?;
        pw.set_target(self.timestamp, F::from_canonical_u64(timestamp))?;
        for (i, t) in self.slots.iter().enumerate() {
            match ballots.get(i) {
                Some(w) => set_slot(&mut pw, t, true, w)?,
                None => set_slot(&mut pw, t, false, &empty_witness(&self.dummy_voter_proof))?,
            }
        }
        self.data.prove(pw)
    }
}

/// A valid voter proof for a one-voter dummy election (id 0, domain zero).
fn dummy_voter_proof(voter: &VoterCircuit) -> Proof {
    use crate::ecgfp5::generator;
    use crate::voter::{identity_commitment, roll_bits, roll_tree, VoterSecret, VoterStatement};
    let one = [F::ONE; 4];
    let tree = roll_tree(&[identity_commitment(one, one)]);
    let who = VoterSecret { trapdoor: one, secret: one, roll_index: 0, roll_siblings: tree.siblings(&roll_bits(0)) };
    let what = VoterStatement {
        domain: zero_digest(),
        election_id: 0,
        eligible_root: tree.root(),
        // Small multiples of G would hit the exceptional cases of affine addition.
        joint_key: generator().mul(&num::BigUint::from(0xD0_11A2_u64)),
        option_count: 2,
        choice: 0,
        randomness: vec![num::BigUint::from(0x5EED_0001_u64), num::BigUint::from(0x5EED_0002_u64)],
    };
    voter.prove(&who, &what).expect("dummy voter proof").proof
}

fn empty_witness(dummy: &Proof) -> BallotWitness {
    let z = zero_digest();
    BallotWitness {
        election_id: 0,
        leaf: crate::state::ElectionLeaf {
            config: z,
            election_key: z,
            eligible_root: z,
            nullifier_root: z,
            accumulator: z,
            ballot_count: 0,
            status: 0,
            start_time: 0,
            cutoff_time: 0,
        },
        election_siblings: vec![z; ELECTION_DEPTH],
        nullifier: [0; crate::state::NULLIFIER_LIMBS],
        old_value: z,
        nullifier_siblings: vec![z; NULLIFIER_DEPTH],
        commitment: z,
        voter_proof: dummy.clone(),
    }
}

fn set_slot(pw: &mut PartialWitness<F>, t: &SlotTargets, active: bool, w: &BallotWitness) -> Result<()> {
    pw.set_bool_target(t.active, active)?;
    pw.set_target(t.election_id, F::from_canonical_u32(w.election_id))?;
    let l = &w.leaf;
    pw.set_hash_target(t.leaf.config, l.config)?;
    pw.set_hash_target(t.leaf.election_key, l.election_key)?;
    pw.set_hash_target(t.leaf.eligible_root, l.eligible_root)?;
    pw.set_hash_target(t.leaf.nullifier_root, l.nullifier_root)?;
    pw.set_hash_target(t.leaf.accumulator, l.accumulator)?;
    pw.set_target(t.leaf.ballot_count, F::from_canonical_u64(l.ballot_count))?;
    pw.set_target(t.leaf.status, F::from_canonical_u64(l.status))?;
    pw.set_target(t.leaf.start_time, F::from_canonical_u64(l.start_time))?;
    pw.set_target(t.leaf.cutoff_time, F::from_canonical_u64(l.cutoff_time))?;
    for (s, v) in t.election_siblings.iter().zip(&w.election_siblings) {
        pw.set_hash_target(*s, *v)?;
    }
    pw.set_hash_target(t.old_value, w.old_value)?;
    for (s, v) in t.nullifier_siblings.iter().zip(&w.nullifier_siblings) {
        pw.set_hash_target(*s, *v)?;
    }
    pw.set_proof_with_pis_target(&t.voter_proof, &w.voter_proof)?;
    Ok(())
}

pub struct AggregationCircuit {
    pub data: CircuitData<F, C, D>,
    left: ProofWithPublicInputsTarget<D>,
    right: ProofWithPublicInputsTarget<D>,
}

impl AggregationCircuit {
    /// Verifies two proofs of `inner` (a chunk circuit or an aggregation level) and chains them.
    pub fn build(inner: &CircuitData<F, C, D>) -> Self {
        let mut b = Builder::new(CircuitConfig::standard_recursion_config());
        let left = b.add_virtual_proof_with_pis(&inner.common);
        let right = b.add_virtual_proof_with_pis(&inner.common);
        let vd = b.constant_verifier_data(&inner.verifier_only);
        b.verify_proof::<C>(&left, &vd, &inner.common);
        b.verify_proof::<C>(&right, &vd, &inner.common);
        let l = left.public_inputs.clone();
        let r = right.public_inputs.clone();
        for i in 0..4 {
            b.connect(l[4 + i], r[i]);
            b.connect(l[12 + i], r[8 + i]);
        }
        b.connect(l[16], r[16]);
        for i in 17..21 {
            b.connect(l[i], r[i]);
        }
        b.register_public_inputs(&l[0..4]);
        b.register_public_inputs(&r[4..8]);
        b.register_public_inputs(&l[8..12]);
        b.register_public_inputs(&r[12..16]);
        b.register_public_input(l[16]);
        b.register_public_inputs(&l[17..21]);
        let data = b.build::<C>();
        Self { data, left, right }
    }

    pub fn prove(&self, left: &Proof, right: &Proof) -> Result<Proof> {
        let mut pw = PartialWitness::new();
        pw.set_proof_with_pis_target(&self.left, left)?;
        pw.set_proof_with_pis_target(&self.right, right)?;
        self.data.prove(pw)
    }
}

/// Public inputs of a chunk or aggregation proof.
pub struct BatchClaim {
    pub prev_root: Digest,
    pub new_root: Digest,
    pub ops_in: Digest,
    pub ops_out: Digest,
    pub timestamp: u64,
    pub domain: Digest,
}

impl BatchClaim {
    pub fn of(proof: &Proof) -> Self {
        use plonky2::field::types::PrimeField64;
        let pi = &proof.public_inputs;
        let d = |i: usize| Digest { elements: [pi[i], pi[i + 1], pi[i + 2], pi[i + 3]] };
        Self {
            prev_root: d(0),
            new_root: d(4),
            ops_in: d(8),
            ops_out: d(12),
            timestamp: pi[16].to_canonical_u64(),
            domain: d(17),
        }
    }
}
