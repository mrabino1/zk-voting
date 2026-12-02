//! NOT FOR PROFIT - civic public good, not a commercial product.
//! End-to-end: native state -> chunk proofs -> aggregation -> claim matches the native state.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::OnceLock;

use plonky2::field::types::Field;
use zk_voting_prover::circuit::{AggregationCircuit, BatchClaim, ChunkCircuit, Proof};
use zk_voting_prover::state::{hash, ops_step, zero_digest, BallotWitness, Digest, State, F};

const SLOTS: usize = 2;
const TS: u64 = 1_000;

fn chunk() -> &'static ChunkCircuit {
    static C: OnceLock<ChunkCircuit> = OnceLock::new();
    C.get_or_init(|| ChunkCircuit::build(SLOTS))
}

fn commitment(tag: u64) -> Digest {
    hash(&[F::from_canonical_u64(0xba110 + tag)])
}

fn nullifier(tag: u32) -> [u32; 8] {
    [tag, tag.wrapping_mul(2_654_435_761), 7, 0, 0, 0, 0, 0x0fff_ffff]
}

fn state() -> State {
    let mut s = State::new();
    s.create_election(7, hash(&[F::ONE]), hash(&[F::TWO]), 500, 2_000);
    s.create_election(1_000_000, hash(&[F::from_canonical_u64(3)]), hash(&[F::from_canonical_u64(4)]), 0, 1_500);
    s
}

/// True only when the prover returns a proof that also verifies.
fn proves(prev: Digest, ballots: &[BallotWitness], ts: u64) -> bool {
    let c = chunk();
    match catch_unwind(AssertUnwindSafe(|| c.prove(prev, zero_digest(), ts, ballots))) {
        Ok(Ok(p)) => c.data.verify(p).is_ok(),
        _ => false,
    }
}

#[test]
fn a_batch_proves_aggregates_and_matches_the_native_state() {
    let mut s = state();
    let genesis = s.root();
    let mut witnesses = Vec::new();
    let mut ops = zero_digest();
    let ballots = [(7, nullifier(1), commitment(1)), (1_000_000, nullifier(2), commitment(2)),
        (7, nullifier(3), commitment(3)), (7, nullifier(1), commitment(4))]; // last one is a revote
    for (id, n, c) in ballots {
        witnesses.push(s.apply_ballot(id, n, c, TS).unwrap());
        ops = ops_step(ops, id, &n, c);
    }
    assert_eq!(s.leaves[&7].ballot_count, 2, "a revote does not add to the count");
    assert_eq!(s.leaves[&1_000_000].ballot_count, 1);

    let c = chunk();
    let mut roots = vec![genesis];
    let mut chunk_ops = vec![zero_digest()];
    let mut replay = state();
    for pair in ballots.chunks(SLOTS) {
        let mut o = *chunk_ops.last().unwrap();
        for (id, n, cm) in pair {
            replay.apply_ballot(*id, *n, *cm, TS).unwrap();
            o = ops_step(o, *id, n, *cm);
        }
        roots.push(replay.root());
        chunk_ops.push(o);
    }
    let left = c.prove(roots[0], chunk_ops[0], TS, &witnesses[0..2]).unwrap();
    let right = c.prove(roots[1], chunk_ops[1], TS, &witnesses[2..4]).unwrap();
    c.data.verify(left.clone()).unwrap();
    c.data.verify(right.clone()).unwrap();

    let agg = AggregationCircuit::build(&c.data);
    let root: Proof = agg.prove(&left, &right).unwrap();
    agg.data.verify(root.clone()).unwrap();
    let claim = BatchClaim::of(&root);
    assert_eq!(claim.prev_root, genesis);
    assert_eq!(claim.new_root, s.root());
    assert_eq!(claim.ops_in, zero_digest());
    assert_eq!(claim.ops_out, ops);
    assert_eq!(claim.timestamp, TS);
}

#[test]
fn aggregation_refuses_proofs_that_do_not_chain() {
    let mut s = state();
    let genesis = s.root();
    let w1 = s.apply_ballot(7, nullifier(1), commitment(1), TS).unwrap();
    let mid = s.root();
    let w2 = s.apply_ballot(7, nullifier(2), commitment(2), TS).unwrap();
    let c = chunk();
    let first = c.prove(genesis, zero_digest(), TS, &[w1]).unwrap();
    let ops1 = ops_step(zero_digest(), 7, &nullifier(1), commitment(1));
    let second = c.prove(mid, ops1, TS, &[w2]).unwrap();
    let agg = AggregationCircuit::build(&c.data);
    assert!(agg.prove(&first, &second).is_ok());
    // Swapped order: first.new != second.prev.
    let swapped = catch_unwind(AssertUnwindSafe(|| agg.prove(&second, &first)));
    assert!(!matches!(swapped, Ok(Ok(p)) if agg.data.verify(p.clone()).is_ok()));
}

#[test]
fn a_partly_filled_chunk_proves() {
    let mut s = state();
    let genesis = s.root();
    let w = s.apply_ballot(7, nullifier(9), commitment(9), TS).unwrap();
    let p = chunk().prove(genesis, zero_digest(), TS, &[w]).unwrap();
    assert_eq!(BatchClaim::of(&p).new_root, s.root());
}

#[test]
fn refuses_a_ballot_after_the_cutoff() {
    let s = state();
    let w = s.witness_for(7, nullifier(1), commitment(1));
    assert!(proves(s.root(), &[w.clone()], 1_999));
    assert!(!proves(s.root(), &[w.clone()], 2_000));
    assert!(!proves(s.root(), &[w], 499));
}

#[test]
fn refuses_a_ballot_for_a_closed_election() {
    let mut s = state();
    s.close_election(7);
    let w = s.witness_for(7, nullifier(1), commitment(1));
    assert!(!proves(s.root(), &[w], TS));
}

#[test]
fn refuses_a_revote_disguised_as_a_first_ballot() {
    let mut s = state();
    s.apply_ballot(7, nullifier(1), commitment(1), TS).unwrap();
    let mut w = s.witness_for(7, nullifier(1), commitment(2));
    assert_ne!(w.old_value, zero_digest());
    w.old_value = zero_digest(); // would add 1 to the count
    assert!(!proves(s.root(), &[w], TS));
}

#[test]
fn refuses_a_forged_election_leaf() {
    let s = state();
    let mut w = s.witness_for(7, nullifier(1), commitment(1));
    w.leaf.ballot_count = 1_000;
    assert!(!proves(s.root(), &[w], TS));
}

#[test]
fn refuses_a_zero_commitment() {
    let s = state();
    let w = s.witness_for(7, nullifier(1), zero_digest());
    assert!(!proves(s.root(), &[w], TS));
}

#[test]
fn refuses_the_wrong_prior_state_root() {
    let s = state();
    let w = s.witness_for(7, nullifier(1), commitment(1));
    assert!(!proves(hash(&[F::ONE]), &[w], TS));
}
