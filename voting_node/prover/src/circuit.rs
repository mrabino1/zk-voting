//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Chunk circuit: applies up to `slots` BALLOT ops to the state root, in order. Each ballot
//! carries a voter proof (`voter.rs`), verified here by recursion and bound to the election.
//! An accepted forced ballot (from the L1 queue) was proved on L1 (`forced.rs`): its slot
//! verifies the dummy voter proof instead and takes the claim (nullifier, commitment,
//! eligible root) as witnesses. Its record carries Poseidon(commitment || eligible root) in
//! the commitment field, so L1 matches it to the request it verified; L1 also checked the
//! domain, the election key and the voting window, so the slot skips those checks.
//! Aggregation circuit: verifies two proofs of the level below and chains them.
//!
//! Public inputs of both (29 elements):
//!   [0..4)   prev state root      [4..8)   new state root
//!   [8..16)  ops chain in         [16..24) ops chain out   (SHA-256, eight 32-bit words)
//!   [24]     batch timestamp      [25..29) domain (chain id and rollup)
//! Chaining requires left.new == right.prev, left.opsOut == right.opsIn and equal timestamp
//! and domain, so a root proof covers one batch's ops, in order, from prev to new.

use anyhow::Result;
use plonky2::field::types::Field;
use plonky2::hash::hash_types::HashOutTarget;
use plonky2::iop::target::{BoolTarget, Target};
use plonky2::iop::witness::{PartialWitness, WitnessWrite};
use plonky2::plonk::circuit_data::{CircuitConfig, CircuitData};
use plonky2::plonk::config::PoseidonGoldilocksConfig;
use plonky2::plonk::proof::{ProofWithPublicInputs, ProofWithPublicInputsTarget};

use crate::ecgfp5_gadget::{self as ec, PointTarget};
use crate::state::{
    filler, zero_digest, BallotWitness, Digest, F, ELECTION_DEPTH, NULLIFIER_DEPTH, STATUS_OPEN,
};
use crate::voter::{VoterCircuit, MAX_OPTIONS};

pub const D: usize = 2;
pub type C = PoseidonGoldilocksConfig;
pub type Proof = ProofWithPublicInputs<F, C, D>;
pub const PUBLIC_INPUTS: usize = 29;

use crate::gadgets::*;
use crate::sha256::{self as sha, OpsWords};

struct SlotTargets {
    active: BoolTarget,
    forced: BoolTarget,
    election_id: Target,
    leaf: LeafTargets,
    election_siblings: Vec<HashOutTarget>,
    old_value: HashOutTarget,
    nullifier_siblings: Vec<HashOutTarget>,
    voter_proof: ProofWithPublicInputsTarget<D>,
    forced_nullifier: Vec<Target>,
    forced_commitment: HashOutTarget,
    claim_root: HashOutTarget,
    joint_key: PointTarget,
    option_count: Target,
    question_starts: Target,
    options: Vec<BoolTarget>,
    ciphertexts: CiphertextTargets,
    old_ciphertexts: CiphertextTargets,
    accumulator: CiphertextTargets,
}

pub struct ChunkCircuit {
    pub data: CircuitData<F, C, D>,
    slots: Vec<SlotTargets>,
    prev_root: HashOutTarget,
    ops_in: OpsWords,
    timestamp: Target,
    domain: HashOutTarget,
    /// A valid voter proof for an unrelated dummy election; fills inactive slots.
    dummy_voter_proof: Proof,
}

impl ChunkCircuit {
    pub fn build(slots: usize, voter: &VoterCircuit) -> Self {
        let mut b = Builder::new(CircuitConfig::standard_recursion_config());
        let prev_root = b.add_virtual_hash();
        let ops_in: OpsWords = std::array::from_fn(|_| b.add_virtual_target());
        let timestamp = b.add_virtual_target();
        let domain = b.add_virtual_hash();
        let voter_vd = b.constant_verifier_data(&voter.data.verifier_only);
        b.range_check(timestamp, 32);
        let one = b.one();
        let status_open = b.constant(F::from_canonical_u64(STATUS_OPEN));

        let mut root = prev_root;
        let mut ops = sha::words_from_values(&mut b, &ops_in);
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
            // A forced slot takes them from the L1 claim instead (bound by its record).
            let forced = b.add_virtual_bool_target_safe();
            let not_forced = b.not(forced);
            let l2 = b.and(active, not_forced);
            let voter_proof = b.add_virtual_proof_with_pis(&voter.data.common);
            b.verify_proof::<C>(&voter_proof, &voter_vd, &voter.data.common);
            let vpi = voter_proof.public_inputs.clone();
            assert_hash_eq_if(&mut b, l2, hash_slice(&vpi, 0), domain);
            assert_eq_if(&mut b, l2, vpi[4], election_id);
            assert_hash_eq_if(&mut b, l2, hash_slice(&vpi, 21), leaf.election_key);
            let forced_nullifier = b.add_virtual_targets(crate::state::NULLIFIER_LIMBS);
            let forced_commitment = b.add_virtual_hash();
            let claim_root = b.add_virtual_hash();
            let nullifier: Vec<Target> =
                (0..8).map(|i| b.select(forced, forced_nullifier[i], vpi[9 + i])).collect();
            let commitment = select_hash(&mut b, forced, forced_commitment, hash_slice(&vpi, 17));
            let roll = select_hash(&mut b, forced, claim_root, hash_slice(&vpi, 5));
            assert_hash_eq_if(&mut b, active, roll, leaf.eligible_root);

            // The election leaf is in the current state.
            let election_bits = b.split_le(election_id, ELECTION_DEPTH);
            let old_leaf = leaf.hash(&mut b);
            let computed = root_from(&mut b, old_leaf, &election_bits, &election_siblings);
            assert_hash_eq_if(&mut b, active, computed, root);

            // Open, and (L2 ballots) start <= timestamp < cutoff (all 32-bit).
            assert_eq_if(&mut b, active, leaf.status, status_open);
            let since_start = b.sub(timestamp, leaf.start_time);
            let since_start = b.mul(l2.target, since_start);
            b.range_check(since_start, 32);
            let to_cutoff = b.sub(leaf.cutoff_time, timestamp);
            let to_cutoff = b.sub(to_cutoff, one);
            let to_cutoff = b.mul(l2.target, to_cutoff);
            b.range_check(to_cutoff, 32);

            // The commitment is non-zero (zero means "unused" in the nullifier tree).
            let zero_commitment = is_zero_hash(&mut b, commitment);
            let zero = b.zero();
            assert_eq_if(&mut b, active, zero_commitment.target, zero);

            // The nullifier's current value is old_value; a zero value is a first ballot.
            let nullifier_bits = limb_bits(&mut b, &nullifier);
            let computed = root_from(&mut b, old_value, &nullifier_bits, &nullifier_siblings);
            assert_hash_eq_if(&mut b, active, computed, leaf.nullifier_root);
            let is_new = is_zero_hash(&mut b, old_value);

            // The election's key, option count and question layout, as the voter proof's
            // election key binds them. (The layout only enters the key here: the voter proof
            // checked the ballot against it, and the accumulator is per option.)
            let joint_key = ec::add_virtual_point(&mut b);
            let option_count = b.add_virtual_target();
            let question_starts = b.add_virtual_target();
            let options = option_prefix(&mut b, option_count);
            let key = election_key_of(&mut b, joint_key, option_count, question_starts);
            assert_hash_eq_if(&mut b, active, key, leaf.election_key);

            // The ciphertexts are the ones the voter committed to; on a revote, the old ones are
            // the ones stored under this nullifier.
            let ciphertexts = virtual_ciphertexts(&mut b);
            let old_ciphertexts = virtual_ciphertexts(&mut b);
            let new_commitment = commitment_of(&mut b, option_count, &options, &ciphertexts);
            assert_hash_eq_if(&mut b, active, new_commitment, commitment);
            let not_new = b.not(is_new);
            let revote = b.and(active, not_new);
            let old_commitment = commitment_of(&mut b, option_count, &options, &old_ciphertexts);
            assert_hash_eq_if(&mut b, revote, old_commitment, old_value);

            // Accumulator: A_i - old_i (on a revote) + new_i, for each used option.
            let accumulator = virtual_ciphertexts(&mut b);
            let acc_hash = accumulator_of(&mut b, &accumulator);
            assert_hash_eq_if(&mut b, active, acc_hash, leaf.accumulator);
            let mut next_acc = Vec::with_capacity(MAX_OPTIONS);
            for i in 0..MAX_OPTIONS {
                let mut pair = [accumulator[i].0, accumulator[i].1];
                let olds = [old_ciphertexts[i].0, old_ciphertexts[i].1];
                let news = [ciphertexts[i].0, ciphertexts[i].1];
                for k in 0..2 {
                    let neg_old = ec::point_neg(&mut b, olds[k]);
                    let minus = ec::point_add(&mut b, pair[k], neg_old);
                    let base = ec::point_select(&mut b, revote, minus, pair[k]);
                    let plus = ec::point_add(&mut b, base, news[k]);
                    pair[k] = ec::point_select(&mut b, options[i], plus, pair[k]);
                }
                next_acc.push((pair[0], pair[1]));
            }
            let new_acc_hash = accumulator_of(&mut b, &next_acc);

            // Store the commitment, count a first ballot, and write the leaf back.
            let new_nullifier_root = root_from(&mut b, commitment, &nullifier_bits, &nullifier_siblings);
            let new_count = b.add(leaf.ballot_count, is_new.target);
            let new_leaf = LeafTargets {
                nullifier_root: new_nullifier_root,
                accumulator: new_acc_hash,
                ballot_count: new_count,
                ..leaf
            }
            .hash(&mut b);
            let new_root = root_from(&mut b, new_leaf, &election_bits, &election_siblings);
            root = select_hash(&mut b, active, new_root, root);

            // Ops record (`state::ballot_record`, 70 bytes):
            // type(4 + forced) id(4) nullifier(32) commitment field(32) forced(1).
            let mut bound = commitment.elements.to_vec();
            bound.extend_from_slice(&roll.elements);
            let binding = hash_targets(&mut b, bound);
            let field = select_hash(&mut b, forced, binding, commitment);
            let mut record = sha::const_bytes(&mut b, &[0]);
            record.truncate(7);
            record[5] = b._true();
            record.push(forced);
            record.extend(sha::be_bits(&mut b, election_id, 32));
            for &limb in &nullifier {
                record.extend(sha::be_bits(&mut b, limb, 32));
            }
            for e in field.elements {
                record.extend(sha::element_bits(&mut b, e));
            }
            record.extend(sha::falses(&mut b, 7));
            record.push(forced);
            debug_assert_eq!(record.len(), 8 * crate::state::BALLOT_RECORD_BYTES);
            let next_ops = sha::append_record(&mut b, &ops, &record);
            ops = sha::select_words(&mut b, active, &next_ops, &ops);

            slot_targets.push(SlotTargets {
                active,
                forced,
                election_id,
                leaf,
                election_siblings,
                old_value,
                nullifier_siblings,
                voter_proof,
                forced_nullifier,
                forced_commitment,
                claim_root,
                joint_key,
                option_count,
                question_starts,
                options,
                ciphertexts,
                old_ciphertexts,
                accumulator,
            });
        }

        b.register_public_inputs(&prev_root.elements);
        b.register_public_inputs(&root.elements);
        b.register_public_inputs(&ops_in);
        let ops_out = sha::digest_words(&mut b, &ops);
        b.register_public_inputs(&ops_out);
        b.register_public_input(timestamp);
        b.register_public_inputs(&domain.elements);
        let data = b.build::<C>();
        let dummy_voter_proof = dummy_voter_proof(voter);
        Self { data, slots: slot_targets, prev_root, ops_in, timestamp, domain, dummy_voter_proof }
    }

    pub fn slots(&self) -> usize {
        self.slots.len()
    }

    /// The valid voter proof that fills inactive slots.
    pub fn dummy_voter_proof(&self) -> &Proof {
        &self.dummy_voter_proof
    }

    /// Prove `ballots` (at most `slots`) applied from `prev_root`; unused slots are inactive.
    pub fn prove(
        &self,
        domain: Digest,
        prev_root: Digest,
        ops_in: crate::state::OpsHash,
        timestamp: u64,
        ballots: &[BallotWitness],
    ) -> Result<Proof> {
        anyhow::ensure!(ballots.len() <= self.slots.len(), "too many ballots for this chunk");
        let mut pw = PartialWitness::new();
        pw.set_hash_target(self.domain, domain)?;
        pw.set_hash_target(self.prev_root, prev_root)?;
        for (t, v) in self.ops_in.iter().zip(sha::ops_from_bytes(&ops_in)) {
            pw.set_target(*t, v)?;
        }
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
        question_sizes: vec![2],
        choices: vec![0],
        randomness: vec![num::BigUint::from(0x5EED_0001_u64), num::BigUint::from(0x5EED_0002_u64)],
    };
    voter.prove(&who, &what).expect("dummy voter proof").proof
}

fn empty_witness(dummy: &Proof) -> BallotWitness {
    let z = zero_digest();
    BallotWitness {
        election_id: 0,
        leaf: crate::state::ElectionLeaf::zero(),
        election_siblings: vec![z; ELECTION_DEPTH],
        nullifier: [0; crate::state::NULLIFIER_LIMBS],
        old_value: z,
        nullifier_siblings: vec![z; NULLIFIER_DEPTH],
        commitment: z,
        forced: false,
        claim_root: z,
        voter_proof: dummy.clone(),
        joint_key: filler(900),
        option_count: 2,
        question_starts: 1,
        ciphertexts: (0..MAX_OPTIONS as u64).map(|i| (filler(300 + 2 * i), filler(301 + 2 * i))).collect(),
        old_ciphertexts: (0..MAX_OPTIONS as u64).map(|i| (filler(400 + 2 * i), filler(401 + 2 * i))).collect(),
        accumulator: (0..MAX_OPTIONS as u64).map(|i| (filler(500 + 2 * i), filler(501 + 2 * i))).collect(),
    }
}

fn set_slot(pw: &mut PartialWitness<F>, t: &SlotTargets, active: bool, w: &BallotWitness) -> Result<()> {
    pw.set_bool_target(t.active, active)?;
    pw.set_bool_target(t.forced, w.forced)?;
    pw.set_target(t.election_id, F::from_canonical_u32(w.election_id))?;
    t.leaf.set(pw, &w.leaf)?;
    for (s, v) in t.election_siblings.iter().zip(&w.election_siblings) {
        pw.set_hash_target(*s, *v)?;
    }
    pw.set_hash_target(t.old_value, w.old_value)?;
    for (s, v) in t.nullifier_siblings.iter().zip(&w.nullifier_siblings) {
        pw.set_hash_target(*s, *v)?;
    }
    pw.set_proof_with_pis_target(&t.voter_proof, &w.voter_proof)?;
    for (s, v) in t.forced_nullifier.iter().zip(&w.nullifier) {
        pw.set_target(*s, F::from_canonical_u32(*v))?;
    }
    pw.set_hash_target(t.forced_commitment, w.commitment)?;
    pw.set_hash_target(t.claim_root, w.claim_root)?;
    ec::set_point(pw, &t.joint_key, w.joint_key)?;
    pw.set_target(t.option_count, F::from_canonical_usize(w.option_count))?;
    pw.set_target(t.question_starts, F::from_canonical_u8(w.question_starts))?;
    for (i, on) in t.options.iter().enumerate() {
        pw.set_bool_target(*on, i < w.option_count)?;
    }
    set_ciphertexts(pw, &t.ciphertexts, &w.ciphertexts)?;
    set_ciphertexts(pw, &t.old_ciphertexts, &w.old_ciphertexts)?;
    set_ciphertexts(pw, &t.accumulator, &w.accumulator)?;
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
        Self::build_pair(inner, inner)
    }

    /// Verifies a proof of `left` then a proof of `right` and chains them: for example the
    /// priority lane of a batch followed by its ballot lane.
    pub fn build_pair(left_inner: &CircuitData<F, C, D>, right_inner: &CircuitData<F, C, D>) -> Self {
        let mut b = Builder::new(CircuitConfig::standard_recursion_config());
        let left = b.add_virtual_proof_with_pis(&left_inner.common);
        let right = b.add_virtual_proof_with_pis(&right_inner.common);
        let left_vd = b.constant_verifier_data(&left_inner.verifier_only);
        let right_vd = b.constant_verifier_data(&right_inner.verifier_only);
        b.verify_proof::<C>(&left, &left_vd, &left_inner.common);
        b.verify_proof::<C>(&right, &right_vd, &right_inner.common);
        let l = left.public_inputs.clone();
        let r = right.public_inputs.clone();
        for i in 0..4 {
            b.connect(l[4 + i], r[i]);
        }
        for i in 0..8 {
            b.connect(l[16 + i], r[8 + i]);
        }
        for i in 24..29 {
            b.connect(l[i], r[i]);
        }
        b.register_public_inputs(&l[0..4]);
        b.register_public_inputs(&r[4..8]);
        b.register_public_inputs(&l[8..16]);
        b.register_public_inputs(&r[16..24]);
        b.register_public_input(l[24]);
        b.register_public_inputs(&l[25..29]);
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
    pub ops_in: crate::state::OpsHash,
    pub ops_out: crate::state::OpsHash,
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
            ops_in: sha::ops_to_bytes(&pi[8..16]),
            ops_out: sha::ops_to_bytes(&pi[16..24]),
            timestamp: pi[24].to_canonical_u64(),
            domain: d(25),
        }
    }
}
