//! NOT FOR PROFIT - civic public good, not a commercial product.
//! Priority ops: an election's lifecycle proves and matches the native state; the priority
//! lane joins a ballot lane; invalid ops are refused.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::OnceLock;

use num::bigint::BigUint;
use plonky2::field::types::Field;
use zk_voting_prover::circuit::{AggregationCircuit, BatchClaim, ChunkCircuit};
use zk_voting_prover::commitment::{commitment_of, CommitmentCircuit};
use zk_voting_prover::ecgfp5::generator;
use zk_voting_prover::priority::PriorityCircuit;
use zk_voting_prover::state::*;
use zk_voting_prover::voter::*;

const SLOTS: usize = 4;
const TS: u64 = 100;

fn circuit() -> &'static PriorityCircuit {
    static C: OnceLock<PriorityCircuit> = OnceLock::new();
    C.get_or_init(|| {
        let c = PriorityCircuit::build(SLOTS);
        println!("priority circuit ({SLOTS} slots): 2^{} rows", c.data.common.degree_bits());
        c
    })
}

const CHAIN: u32 = 11_155_111;
const ROLLUP: [u8; 20] = [0xab; 20];

fn domain() -> Digest {
    domain_of(CHAIN, &ROLLUP)
}

fn person(k: u64) -> ([F; 4], [F; 4]) {
    (std::array::from_fn(|i| F::from_canonical_u64(k * 10 + i as u64 + 1)), [F::from_canonical_u64(k + 500); 4])
}

fn commitment(k: u64) -> Digest {
    let (t, s) = person(k);
    identity_commitment(t, s)
}

fn key() -> zk_voting_prover::ecgfp5::Point {
    generator().mul(&BigUint::from(31_337u32))
}

/// Prove `ops` from `prev`, check the claim against the native root and ops chain.
fn prove_ops(prev: Digest, after: Digest, ops: &[PriorityWitness]) -> zk_voting_prover::circuit::Proof {
    let c = circuit();
    let p = c.prove(domain(), prev, OPS_START, TS, ops).unwrap();
    c.data.verify(p.clone()).unwrap();
    let claim = BatchClaim::of(&p);
    assert_eq!(claim.prev_root, prev);
    assert_eq!(claim.new_root, after);
    let expected = ops.iter().fold(OPS_START, priority_op);
    assert_eq!(claim.ops_out, expected);
    p
}

fn proves(prev: Digest, ops: &[PriorityWitness]) -> bool {
    let c = circuit();
    match catch_unwind(AssertUnwindSafe(|| c.prove(domain(), prev, OPS_START, TS, ops))) {
        Ok(Ok(p)) => c.data.verify(p).is_ok(),
        _ => false,
    }
}

#[test]
fn an_election_lifecycle_proves_and_matches_the_native_state() {
    let mut s = State::new();
    let r0 = s.root();
    let ops = vec![
        s.create(7, [1u8; 32], key(), &[3], 50, 500).unwrap(),
        s.register(7, commitment(1)).unwrap(),
        s.register(7, commitment(2)).unwrap(),
        s.register(7, commitment(3)).unwrap(),
    ];
    prove_ops(r0, s.root(), &ops);

    let r1 = s.root();
    let ops = vec![
        s.disqualify(7, commitment(2), 17).unwrap(), // registered: roll entry cleared
        s.register(7, commitment(1)).unwrap(),       // duplicate: no-op
        s.register(7, commitment(2)).unwrap(),       // disqualified: no-op
        s.register(7, commitment(4)).unwrap(),       // new: index 3
    ];
    assert_eq!(s.root(), {
        let mut t = s.clone();
        t.register(7, commitment(1)).unwrap();
        t.root()
    });
    prove_ops(r1, s.root(), &ops);
    let expected_roll = roll_tree(&[commitment(1), zero_digest(), commitment(3), commitment(4)]);
    assert_eq!(s.leaves[&7].eligible_root, expected_roll.root());
    assert_eq!(s.leaves[&7].roll_size, 4);

    let r2 = s.root();
    let ops = vec![
        s.disqualify(7, commitment(9), 3).unwrap(), // never registered
        s.close(7).unwrap(),
        s.forced_reject(7, [5; 8], hash(&[F::TWO]), hash(&[F::ONE])).unwrap(),
    ];
    prove_ops(r2, s.root(), &ops);
    assert_eq!(s.leaves[&7].status, STATUS_CLOSED);
}

#[test]
#[ignore = "slow (builds the aggregation circuits): cargo test --release -- --include-ignored"]
fn the_priority_lane_joins_a_ballot_lane() {
    let voter = VoterCircuit::build();
    let chunk = ChunkCircuit::build(2, &voter);
    let mut s = State::new();
    let r0 = s.root();
    let ops = vec![
        s.create(7, [1u8; 32], key(), &[3], 50, 500).unwrap(),
        s.register(7, commitment(1)).unwrap(),
        s.register(7, commitment(2)).unwrap(),
    ];
    let lane_a = prove_ops(r0, s.root(), &ops);
    let ops_a = BatchClaim::of(&lane_a).ops_out;

    // Voter 2 votes in the same batch, against the roll the priority lane just built.
    let r1 = s.root();
    let (t, sec) = person(2);
    let tree = s.rolls[&7].clone();
    let ballot = voter
        .prove(
            &VoterSecret { trapdoor: t, secret: sec, roll_index: 1, roll_siblings: tree.siblings(&roll_bits(1)) },
            &VoterStatement {
                domain: domain(),
                election_id: 7,
                eligible_root: tree.root(),
                joint_key: key(),
                question_sizes: vec![3],
                choices: vec![2],
                randomness: vec![BigUint::from(1_111u32), BigUint::from(2_222u32), BigUint::from(3_333u32)],
            },
        )
        .unwrap();
    let w = s.apply_ballot(&ballot, TS).unwrap();
    let lane_b = chunk.prove(domain(), r1, ops_a, TS, &[w]).unwrap();

    let join = AggregationCircuit::build_pair(&circuit().data, &chunk.data);
    let batch = join.prove(&lane_a, &lane_b).unwrap();
    join.data.verify(batch.clone()).unwrap();
    let claim = BatchClaim::of(&batch);
    assert_eq!(claim.prev_root, r0);
    assert_eq!(claim.new_root, s.root());
    let expected = ops_step(ops.iter().fold(OPS_START, priority_op), 7, &ballot.nullifier, ballot.commitment);
    assert_eq!(claim.ops_out, expected);

    // The final circuit exposes exactly the commitment L1 computes from the batch.
    let fin = CommitmentCircuit::build(&join.data);
    let proof = fin.prove(&batch, 42, CHAIN, &ROLLUP).unwrap();
    fin.data.verify(proof.clone()).unwrap();
    println!("commitment circuit: 2^{} rows", fin.data.common.degree_bits());
    assert_eq!(commitment_of(&proof), batch_commitment(r0, s.root(), 42, TS, CHAIN, &ROLLUP, expected));
    assert_eq!(commitment_of(&proof)[0] >> 5, 0, "top three bits cleared");

    // The same batch cannot be settled for another deployment.
    let elsewhere = catch_unwind(AssertUnwindSafe(|| fin.prove(&batch, 42, 1, &ROLLUP)));
    assert!(!matches!(elsewhere, Ok(Ok(p)) if fin.data.verify(p.clone()).is_ok()));
}

fn open_election() -> State {
    let mut s = State::new();
    s.create(7, [1u8; 32], key(), &[3], 50, 500).unwrap();
    s.register(7, commitment(1)).unwrap();
    s
}

#[test]
fn refuses_creating_an_election_that_exists() {
    let s = open_election();
    let mut w = s.priority_witness(PriorityKind::Create, 7);
    w.joint_key = key();
    w.option_count = 3;
    w.start = 50;
    w.cutoff = 500;
    assert!(!proves(s.root(), &[w]));
}

#[test]
fn refuses_a_bad_election_config() {
    let s = State::new();
    let good = {
        let mut w = s.priority_witness(PriorityKind::Create, 8);
        w.joint_key = key();
        w.option_count = 3;
        w.start = 50;
        w.cutoff = 500;
        w
    };
    assert!(proves(s.root(), &[good.clone()]));
    let mut one_option = good.clone();
    one_option.option_count = 1;
    assert!(!proves(s.root(), &[one_option]));
    // Two questions (3 and 2 options): questions open at options 0 and 3.
    let mut two_questions = good.clone();
    two_questions.option_count = 5;
    two_questions.question_starts = 0b01001;
    assert!(proves(s.root(), &[two_questions.clone()]));
    // A one-option question (last, then first), no question at option 0, a question past the options.
    for starts in [0b10001u8, 0b00011, 0b01000, 0b100001] {
        let mut bad = two_questions.clone();
        bad.question_starts = starts;
        assert!(!proves(s.root(), &[bad]), "layout {starts:#b}");
    }
    let mut backwards = good.clone();
    backwards.start = 600;
    assert!(!proves(s.root(), &[backwards]));
    let mut off_curve = good;
    let (x, y) = key().xy();
    off_curve.joint_key = zk_voting_prover::ecgfp5::Point::Affine { x, y: y + zk_voting_prover::ecgfp5::Fq5::ONE };
    assert!(!proves(s.root(), &[off_curve]));
}

#[test]
fn refuses_registering_a_known_commitment_twice() {
    let mut s = open_election();
    let root = s.root();
    let mut w = s.register(7, commitment(1)).unwrap(); // a no-op natively
    assert_eq!(s.root(), root);
    w.member_old = zero_digest(); // pretend it is new, to add it again
    assert!(!proves(root, &[w]));
}

#[test]
fn refuses_hiding_a_registration_from_disqualify() {
    let mut s = open_election();
    let root = s.root();
    let mut w = s.disqualify(7, commitment(1), 1).unwrap();
    w.member_old = zero_digest(); // pretend it was never registered, keeping its roll entry
    assert!(!proves(root, &[w]));
}

#[test]
fn refuses_closing_with_a_forged_accumulator_digest() {
    let mut s = open_election();
    let root = s.root();
    let mut w = s.close(7).unwrap();
    w.leaf.accumulator = hash(&[F::ONE]); // the record would carry a digest the leaf does not hold
    assert!(!proves(root, &[w]));
}

#[test]
fn refuses_rejecting_a_forced_ballot_while_the_election_is_open() {
    let s = open_election();
    let mut w = s.priority_witness(PriorityKind::ForcedReject, 7);
    w.nullifier = [5; 8];
    w.commitment = hash(&[F::TWO]);
    w.claim_root = s.leaves[&7].eligible_root; // proved against the election's own roll
    assert!(!proves(s.root(), &[w]));
}

#[test]
fn rejects_a_forced_ballot_proved_against_another_roll() {
    let mut s = open_election();
    let root = s.root();
    let stale = hash(&[F::from_canonical_u64(77)]);
    let w = s.forced_reject(7, [5; 8], hash(&[F::TWO]), stale).unwrap();
    assert_eq!(s.root(), root);
    let p = prove_ops(root, root, &[w.clone()]);
    let record = zk_voting_prover::state::priority_record(&w);
    assert_eq!(record[0], 5);
    assert_eq!(
        &record[37..69],
        &zk_voting_prover::state::digest_bytes(zk_voting_prover::state::forced_binding(hash(&[F::TWO]), stale))
    );
    assert_eq!(zk_voting_prover::circuit::BatchClaim::of(&p).ops_out, zk_voting_prover::state::priority_op(OPS_START, &w));
    // The same reject with the binding of another root does not prove.
    let mut forged = w;
    forged.claim_root = s.leaves[&7].eligible_root;
    assert!(!proves(root, &[forged]));
}
