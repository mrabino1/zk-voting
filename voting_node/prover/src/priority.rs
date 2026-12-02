//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Priority circuit: applies up to `slots` L1 priority ops to the state root, in queue order.
//! Same public inputs as the ballot chunk (`circuit.rs`), so the two lanes join by recursion.
//!
//! Each slot is one of:
//! - CREATE_ELECTION: the election's slot in the state tree is empty; the new leaf has the
//!   given config, window and key (on the curve, 2..8 options), an empty roll, members and
//!   nullifier tree, an accumulator at (G, PK), no ballots, status open.
//! - REGISTER: a commitment not yet in the members tree is appended to the roll at index
//!   rollSize and marked [1, index]; a known or disqualified one changes nothing.
//! - DISQUALIFY: the commitment is marked [2]; if it was registered, its roll entry becomes 0.
//! - CLOSE: status := closed; the ops record carries the ballot count and the accumulator.
//! - FORCED_BALLOT rejected: the election is not open (state unchanged). An accepted forced
//!   ballot goes through the ballot lane with its voter proof.
//! Or inactive (no kind): nothing changes.

use anyhow::Result;
use plonky2::field::types::Field;
use plonky2::hash::hash_types::HashOutTarget;
use plonky2::iop::target::{BoolTarget, Target};
use plonky2::iop::witness::{PartialWitness, WitnessWrite};
use plonky2::plonk::circuit_data::{CircuitConfig, CircuitData};

use crate::circuit::{Proof, C, D};
use crate::ecgfp5_gadget::{self as ec, PointTarget};
use crate::gadgets::*;
use crate::state::{
    empty_roots, zero_digest, PriorityKind, PriorityWitness, Digest, F, ELECTION_DEPTH, NULLIFIER_DEPTH,
    NULLIFIER_LIMBS, OP_CLOSE, OP_CREATE, OP_DISQUALIFY, OP_FORCED, OP_REGISTER, ROLL_DEPTH, STATUS_CLOSED,
    STATUS_OPEN,
};
use crate::voter::MAX_OPTIONS;

const KINDS: [PriorityKind; 5] = [
    PriorityKind::Create,
    PriorityKind::Register,
    PriorityKind::Disqualify,
    PriorityKind::Close,
    PriorityKind::ForcedReject,
];

struct PrioritySlot {
    kind: [BoolTarget; 5],
    election_id: Target,
    leaf: LeafTargets,
    election_siblings: Vec<HashOutTarget>,
    config: HashOutTarget,
    joint_key: PointTarget,
    option_count: Target,
    options: Vec<BoolTarget>,
    start: Target,
    cutoff: Target,
    commitment: HashOutTarget,
    reason: Target,
    member_old: HashOutTarget,
    member_siblings: Vec<HashOutTarget>,
    roll_old: HashOutTarget,
    roll_siblings: Vec<HashOutTarget>,
    nullifier: Vec<Target>,
    accumulator: CiphertextTargets,
}

pub struct PriorityCircuit {
    pub data: CircuitData<F, C, D>,
    slots: Vec<PrioritySlot>,
    prev_root: HashOutTarget,
    ops_in: HashOutTarget,
    timestamp: Target,
    domain: HashOutTarget,
}

fn or(b: &mut Builder, x: BoolTarget, y: BoolTarget) -> BoolTarget {
    b.or(x, y)
}

impl PriorityCircuit {
    pub fn build(slots: usize) -> Self {
        let mut b = Builder::new(CircuitConfig::standard_recursion_config());
        let prev_root = b.add_virtual_hash();
        let ops_in = b.add_virtual_hash();
        let timestamp = b.add_virtual_target();
        b.range_check(timestamp, 32);
        let domain = b.add_virtual_hash();
        let (empty_roll, empty_members, empty_nullifiers) = empty_roots();
        let zero = b.zero();
        let one = b.one();
        let two = b.two();
        let zero_hash = constant_hash(&mut b, zero_digest());
        let g = ec::generator_target(&mut b);

        let mut root = prev_root;
        let mut ops = ops_in;
        let mut targets = Vec::with_capacity(slots);
        for _ in 0..slots {
            let kind: [BoolTarget; 5] = std::array::from_fn(|_| b.add_virtual_bool_target_safe());
            let [create, register, disqualify, close, forced_reject] = kind;
            let mut any = b.zero();
            for k in kind {
                any = b.add(any, k.target);
            }
            b.assert_bool(BoolTarget::new_unsafe(any));

            // The election leaf: present at its id, or (CREATE) the slot is empty.
            let election_id = b.add_virtual_target();
            let ebits = b.split_le(election_id, ELECTION_DEPTH);
            let election_siblings: Vec<_> = (0..ELECTION_DEPTH).map(|_| b.add_virtual_hash()).collect();
            let leaf = LeafTargets::new(&mut b);
            let leaf_hash = leaf.hash(&mut b);
            let present_root = root_from(&mut b, leaf_hash, &ebits, &election_siblings);
            let empty_root = root_from(&mut b, zero_hash, &ebits, &election_siblings);
            let is_present = hashes_equal(&mut b, present_root, root);
            let is_empty = hashes_equal(&mut b, empty_root, root);
            assert_eq_if(&mut b, create, is_empty.target, one);
            let needs_present = or(&mut b, register, disqualify);
            let needs_present = or(&mut b, needs_present, close);
            let needs_present = or(&mut b, needs_present, forced_reject);
            assert_eq_if(&mut b, needs_present, is_present.target, one);

            // CREATE
            let config = b.add_virtual_hash();
            let joint_key = ec::add_virtual_point(&mut b);
            ec::assert_on_curve(&mut b, joint_key);
            let option_count = b.add_virtual_target();
            let options = option_prefix(&mut b, option_count);
            assert_eq_if(&mut b, create, options[1].target, one);
            let start = b.add_virtual_target();
            let cutoff = b.add_virtual_target();
            b.range_check(start, 32);
            b.range_check(cutoff, 32);
            let ordered = less_than_32(&mut b, start, cutoff);
            assert_eq_if(&mut b, create, ordered.target, one);
            let key = election_key_of(&mut b, joint_key, option_count);
            let init: CiphertextTargets = (0..MAX_OPTIONS).map(|_| (g, joint_key)).collect();
            let init_acc = accumulator_of(&mut b, &init);
            let created = LeafTargets {
                config,
                election_key: key,
                eligible_root: constant_hash(&mut b, empty_roll),
                members_root: constant_hash(&mut b, empty_members),
                nullifier_root: constant_hash(&mut b, empty_nullifiers),
                accumulator: init_acc,
                roll_size: zero,
                ballot_count: zero,
                status: one,
                start_time: start,
                cutoff_time: cutoff,
            }
            .hash(&mut b);
            let create_root = root_from(&mut b, created, &ebits, &election_siblings);

            // REGISTER and DISQUALIFY: the commitment's entry in the members tree.
            let commitment = b.add_virtual_hash();
            let reason = b.add_virtual_target();
            b.range_check(reason, 16);
            let climbs = canonical_limbs(&mut b, commitment);
            let kbits = limb_bits(&mut b, &climbs);
            let member_old = b.add_virtual_hash();
            let member_siblings: Vec<_> = (0..NULLIFIER_DEPTH).map(|_| b.add_virtual_hash()).collect();
            let members_root_old = root_from(&mut b, member_old, &kbits, &member_siblings);
            let uses_members = or(&mut b, register, disqualify);
            assert_hash_eq_if(&mut b, uses_members, members_root_old, leaf.members_root);
            let commitment_zero = is_zero_hash(&mut b, commitment);
            assert_eq_if(&mut b, register, commitment_zero.target, zero);
            let fresh = is_zero_hash(&mut b, member_old);
            let reg_fresh = b.and(register, fresh);
            let was_registered = b.is_equal(member_old.elements[0], one);
            let dq_registered = b.and(disqualify, was_registered);

            // The roll entry: the next free index (REGISTER), or the registered index (DISQUALIFY).
            let dq_index = b.select(dq_registered, member_old.elements[1], zero);
            let index = b.select(reg_fresh, leaf.roll_size, dq_index);
            let ibits = b.split_le(index, ROLL_DEPTH);
            let roll_old = b.add_virtual_hash();
            let roll_siblings: Vec<_> = (0..ROLL_DEPTH).map(|_| b.add_virtual_hash()).collect();
            let roll_root_old = root_from(&mut b, roll_old, &ibits, &roll_siblings);
            let uses_roll = or(&mut b, reg_fresh, dq_registered);
            assert_hash_eq_if(&mut b, uses_roll, roll_root_old, leaf.eligible_root);
            assert_hash_eq_if(&mut b, reg_fresh, roll_old, zero_hash);
            assert_hash_eq_if(&mut b, dq_registered, roll_old, commitment);
            let roll_value = select_hash(&mut b, reg_fresh, commitment, zero_hash);
            let roll_root_new = root_from(&mut b, roll_value, &ibits, &roll_siblings);

            let registered_mark = HashOutTarget { elements: [one, index, zero, zero] };
            let disqualified_mark = HashOutTarget { elements: [two, zero, zero, zero] };
            let member_new = select_hash(&mut b, register, registered_mark, disqualified_mark);
            let members_root_new = root_from(&mut b, member_new, &kbits, &member_siblings);

            let size_plus = b.add(leaf.roll_size, one);
            let reg_leaf = LeafTargets {
                eligible_root: roll_root_new,
                members_root: members_root_new,
                roll_size: size_plus,
                ..leaf
            }
            .hash(&mut b);
            let reg_root = root_from(&mut b, reg_leaf, &ebits, &election_siblings);
            let reg_root = select_hash(&mut b, fresh, reg_root, root);

            let dq_eligible = select_hash(&mut b, was_registered, roll_root_new, leaf.eligible_root);
            let dq_leaf = LeafTargets { eligible_root: dq_eligible, members_root: members_root_new, ..leaf }.hash(&mut b);
            let dq_root = root_from(&mut b, dq_leaf, &ebits, &election_siblings);

            // CLOSE
            let accumulator = virtual_ciphertexts(&mut b);
            let acc_hash = accumulator_of(&mut b, &accumulator);
            assert_hash_eq_if(&mut b, close, acc_hash, leaf.accumulator);
            let closed = b.constant(F::from_canonical_u64(STATUS_CLOSED));
            let close_leaf = LeafTargets { status: closed, ..leaf }.hash(&mut b);
            let close_root = root_from(&mut b, close_leaf, &ebits, &election_siblings);

            // FORCED_BALLOT rejected: the election is not open.
            let open = b.constant(F::from_canonical_u64(STATUS_OPEN));
            let is_open = b.is_equal(leaf.status, open);
            assert_eq_if(&mut b, forced_reject, is_open.target, zero);
            let nullifier = b.add_virtual_targets(NULLIFIER_LIMBS);
            for &l in &nullifier {
                b.range_check(l, 32);
            }

            let mut next = root;
            next = select_hash(&mut b, create, create_root, next);
            next = select_hash(&mut b, register, reg_root, next);
            next = select_hash(&mut b, disqualify, dq_root, next);
            next = select_hash(&mut b, close, close_root, next);
            root = next;

            // Ops records (`state::priority_op`).
            let c = |b: &mut Builder, v: u64| b.constant(F::from_canonical_u64(v));
            let mut w_create = vec![c(&mut b, OP_CREATE), election_id];
            w_create.extend_from_slice(&config.elements);
            w_create.extend([start, cutoff, option_count]);
            w_create.extend_from_slice(&joint_key.limbs());
            let mut w_register = vec![c(&mut b, OP_REGISTER), election_id];
            w_register.extend_from_slice(&commitment.elements);
            let mut w_disqualify = vec![c(&mut b, OP_DISQUALIFY), election_id];
            w_disqualify.extend_from_slice(&commitment.elements);
            w_disqualify.push(reason);
            let mut w_close = vec![c(&mut b, OP_CLOSE), election_id, leaf.ballot_count];
            for (a1, a2) in &accumulator {
                w_close.extend_from_slice(&a1.limbs());
                w_close.extend_from_slice(&a2.limbs());
            }
            let mut w_forced = vec![c(&mut b, OP_FORCED), election_id];
            w_forced.extend_from_slice(&nullifier);
            w_forced.extend_from_slice(&commitment.elements);
            w_forced.push(zero);
            let mut next_ops = ops;
            for (flag, words) in [
                (create, w_create),
                (register, w_register),
                (disqualify, w_disqualify),
                (close, w_close),
                (forced_reject, w_forced),
            ] {
                let mut v = ops.elements.to_vec();
                v.extend(words);
                let h = hash_targets(&mut b, v);
                next_ops = select_hash(&mut b, flag, h, next_ops);
            }
            ops = next_ops;

            targets.push(PrioritySlot {
                kind,
                election_id,
                leaf,
                election_siblings,
                config,
                joint_key,
                option_count,
                options,
                start,
                cutoff,
                commitment,
                reason,
                member_old,
                member_siblings,
                roll_old,
                roll_siblings,
                nullifier,
                accumulator,
            });
        }

        b.register_public_inputs(&prev_root.elements);
        b.register_public_inputs(&root.elements);
        b.register_public_inputs(&ops_in.elements);
        b.register_public_inputs(&ops.elements);
        b.register_public_input(timestamp);
        b.register_public_inputs(&domain.elements);
        let data = b.build::<C>();
        Self { data, slots: targets, prev_root, ops_in, timestamp, domain }
    }

    pub fn slots(&self) -> usize {
        self.slots.len()
    }

    pub fn prove(
        &self,
        domain: Digest,
        prev_root: Digest,
        ops_in: Digest,
        timestamp: u64,
        ops: &[PriorityWitness],
    ) -> Result<Proof> {
        anyhow::ensure!(ops.len() <= self.slots.len(), "too many priority ops for this circuit");
        let mut pw = PartialWitness::new();
        pw.set_hash_target(self.domain, domain)?;
        pw.set_hash_target(self.prev_root, prev_root)?;
        pw.set_hash_target(self.ops_in, ops_in)?;
        pw.set_target(self.timestamp, F::from_canonical_u64(timestamp))?;
        let idle = PriorityWitness::filler(PriorityKind::Create);
        for (i, t) in self.slots.iter().enumerate() {
            let (w, active) = match ops.get(i) {
                Some(w) => (w, true),
                None => (&idle, false),
            };
            for (flag, k) in t.kind.iter().zip(KINDS) {
                pw.set_bool_target(*flag, active && w.kind == k)?;
            }
            pw.set_target(t.election_id, F::from_canonical_u32(w.election_id))?;
            t.leaf.set(&mut pw, &w.leaf)?;
            for (s, v) in t.election_siblings.iter().zip(&w.election_siblings) {
                pw.set_hash_target(*s, *v)?;
            }
            pw.set_hash_target(t.config, w.config)?;
            ec::set_point(&mut pw, &t.joint_key, w.joint_key)?;
            pw.set_target(t.option_count, F::from_canonical_usize(w.option_count))?;
            for (i, on) in t.options.iter().enumerate() {
                pw.set_bool_target(*on, i < w.option_count)?;
            }
            pw.set_target(t.start, F::from_canonical_u64(w.start))?;
            pw.set_target(t.cutoff, F::from_canonical_u64(w.cutoff))?;
            pw.set_hash_target(t.commitment, w.commitment)?;
            pw.set_target(t.reason, F::from_canonical_u64(w.reason))?;
            pw.set_hash_target(t.member_old, w.member_old)?;
            for (s, v) in t.member_siblings.iter().zip(&w.member_siblings) {
                pw.set_hash_target(*s, *v)?;
            }
            pw.set_hash_target(t.roll_old, w.roll_old)?;
            for (s, v) in t.roll_siblings.iter().zip(&w.roll_siblings) {
                pw.set_hash_target(*s, *v)?;
            }
            for (s, v) in t.nullifier.iter().zip(&w.nullifier) {
                pw.set_target(*s, F::from_canonical_u32(*v))?;
            }
            set_ciphertexts(&mut pw, &t.accumulator, &w.accumulator)?;
        }
        self.data.prove(pw)
    }
}
