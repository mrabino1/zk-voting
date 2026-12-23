//! NOT FOR PROFIT - civic public good, not a commercial product.
//! End-to-end: voter proofs -> native state -> chunk proofs -> aggregation -> claim matches.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::OnceLock;

use num::bigint::BigUint;
use plonky2::field::types::Field;
use zk_voting_prover::circuit::{AggregationCircuit, BatchClaim, ChunkCircuit, Proof};
use zk_voting_prover::ecgfp5::{generator, Point};
use zk_voting_prover::state::{hash, ops_step, zero_digest, BallotWitness, Digest, State, F, OPS_START};
use zk_voting_prover::voter::*;

const SLOTS: usize = 2;
const TS: u64 = 1_000;
const OPTIONS: usize = 3;

struct World {
    chunk: ChunkCircuit,
    domain: Digest,
    roll: Vec<Digest>,
    key: Point,
    /// voter 0, voter 1, voter 2, then voter 0 again (a revote), all for election 7.
    ballots: Vec<SignedBallot>,
    /// voter 1 for election 9, proved against election 7's roll (stale roll).
    stale_roll: SignedBallot,
}

fn felts(tag: u64) -> [F; 4] {
    std::array::from_fn(|i| F::from_canonical_u64(tag * 1_000 + i as u64 + 1))
}

fn world() -> &'static World {
    static W: OnceLock<World> = OnceLock::new();
    W.get_or_init(|| {
        let voter = VoterCircuit::build();
        let chunk = ChunkCircuit::build(SLOTS, &voter);
        let domain = hash(&[F::from_canonical_u64(11_155_111), F::from_canonical_u64(0xaa)]);
        let people: Vec<([F; 4], [F; 4])> = (0..4).map(|k| (felts(k), felts(k + 100))).collect();
        let roll: Vec<Digest> = people.iter().map(|(t, s)| identity_commitment(*t, *s)).collect();
        let tree = roll_tree(&roll);
        let key = generator().mul(&BigUint::from(4242u32));
        let ballot = |who: usize, election_id: u32, choice: usize, root: Digest, t: &zk_voting_prover::state::SparseTree| {
            let secret = VoterSecret {
                trapdoor: people[who].0,
                secret: people[who].1,
                roll_index: who as u32,
                roll_siblings: t.siblings(&roll_bits(who as u32)),
            };
            let statement = VoterStatement {
                domain,
                election_id,
                eligible_root: root,
                joint_key: key,
                question_sizes: vec![OPTIONS],
                choices: vec![choice],
                randomness: (0..OPTIONS).map(|i| BigUint::from(1_000 + 10 * who + i + choice)).collect(),
            };
            voter.prove(&secret, &statement).unwrap()
        };
        let ballots = vec![
            ballot(0, 7, 0, tree.root(), &tree),
            ballot(1, 7, 1, tree.root(), &tree),
            ballot(2, 7, 2, tree.root(), &tree),
            ballot(0, 7, 2, tree.root(), &tree),
        ];
        let stale_roll = ballot(1, 9, 1, tree.root(), &tree);
        World { chunk, domain, roll, key, ballots, stale_roll }
    })
}

fn state() -> State {
    let w = world();
    let mut s = State::new();
    s.create_election(7, [1u8; 32], w.key, &[OPTIONS], &w.roll, 500, 2_000);
    s.create_election(8, [2u8; 32], w.key, &[OPTIONS], &w.roll, 500, 2_000);
    s.create_election(9, [1u8; 32], w.key, &[OPTIONS], &w.roll[..3], 500, 2_000);
    s
}

/// True only when the prover returns a proof that also verifies.
fn proves_in(domain: Digest, prev: Digest, ballots: &[BallotWitness], ts: u64) -> bool {
    let c = &world().chunk;
    match catch_unwind(AssertUnwindSafe(|| c.prove(domain, prev, OPS_START, ts, ballots))) {
        Ok(Ok(p)) => c.data.verify(p).is_ok(),
        _ => false,
    }
}

fn proves(prev: Digest, ballots: &[BallotWitness], ts: u64) -> bool {
    proves_in(world().domain, prev, ballots, ts)
}

#[test]
#[ignore = "slow (builds the aggregation circuits): cargo test --release -- --include-ignored"]
fn a_batch_proves_aggregates_and_matches_the_native_state() {
    let w = world();
    let mut s = state();
    let genesis = s.root();
    // Apply the ballots, recording the state root and ops hash at each chunk boundary.
    let mut roots = vec![genesis];
    let mut o = OPS_START;
    let mut chunk_ops = vec![o];
    let mut witnesses = Vec::new();
    for (i, b) in w.ballots.iter().enumerate() {
        witnesses.push(s.apply_ballot(b, TS).unwrap());
        o = ops_step(o, b.election_id, &b.nullifier, b.commitment);
        if i % SLOTS == SLOTS - 1 {
            roots.push(s.root());
            chunk_ops.push(o);
        }
    }
    assert_eq!(s.leaves[&7].ballot_count, 3, "the revote does not add to the count");

    let c = &w.chunk;
    let left = c.prove(w.domain, roots[0], chunk_ops[0], TS, &witnesses[0..2]).unwrap();
    let right = c.prove(w.domain, roots[1], chunk_ops[1], TS, &witnesses[2..4]).unwrap();
    c.data.verify(left.clone()).unwrap();
    c.data.verify(right.clone()).unwrap();

    let agg = AggregationCircuit::build(&c.data);
    let root: Proof = agg.prove(&left, &right).unwrap();
    agg.data.verify(root.clone()).unwrap();
    let claim = BatchClaim::of(&root);
    assert_eq!(claim.prev_root, genesis);
    assert_eq!(claim.new_root, s.root());
    assert_eq!(claim.ops_in, OPS_START);
    assert_eq!(claim.ops_out, chunk_ops[2]);
    assert_eq!(claim.timestamp, TS);
    assert_eq!(claim.domain, w.domain);

    // The proven root commits to the accumulator; it decrypts to the final votes
    // (voter 0 revoted from option 0 to option 2).
    let secret = BigUint::from(4242u32);
    let acc = &s.accumulators[&7];
    let counts: Vec<Point> = acc[..OPTIONS].iter().map(|(a1, a2)| a2.sub(a1.mul(&secret))).collect();
    let g = generator();
    assert_eq!(counts, vec![Point::Infinity, g, g.double()]);
}

#[test]
fn refuses_ciphertexts_other_than_the_committed_ones() {
    let s = state();
    let mut w = s.witness_for(&world().ballots[0]);
    w.ciphertexts.swap(0, 1);
    assert!(!proves(s.root(), &[w], TS));
}

#[test]
fn refuses_a_revote_that_subtracts_the_wrong_old_ballot() {
    let mut s = state();
    s.apply_ballot(&world().ballots[0], TS).unwrap();
    let mut w = s.witness_for(&world().ballots[3]);
    // Pretend the old ballot was voter 1's.
    let other = &world().ballots[1].ciphertexts;
    w.old_ciphertexts[..OPTIONS].copy_from_slice(other);
    assert!(!proves(s.root(), &[w], TS));
}

#[test]
fn refuses_a_forged_accumulator() {
    let s = state();
    let mut w = s.witness_for(&world().ballots[0]);
    w.accumulator[0].1 = w.accumulator[0].1.add(generator());
    assert!(!proves(s.root(), &[w], TS));
}

#[test]
fn a_partly_filled_chunk_proves() {
    let mut s = state();
    let genesis = s.root();
    let w = s.apply_ballot(&world().ballots[1], TS).unwrap();
    let p = world().chunk.prove(world().domain, genesis, OPS_START, TS, &[w]).unwrap();
    assert_eq!(BatchClaim::of(&p).new_root, s.root());
}

#[test]
fn refuses_a_ballot_outside_the_window() {
    let s = state();
    let w = s.witness_for(&world().ballots[0]);
    assert!(proves(s.root(), &[w.clone()], 1_999));
    assert!(!proves(s.root(), &[w.clone()], 2_000));
    assert!(!proves(s.root(), &[w], 499));
}

#[test]
fn refuses_a_ballot_for_a_closed_election() {
    let mut s = state();
    s.close_election(7);
    let w = s.witness_for(&world().ballots[0]);
    assert!(!proves(s.root(), &[w], TS));
}

#[test]
fn refuses_a_revote_disguised_as_a_first_ballot() {
    let mut s = state();
    s.apply_ballot(&world().ballots[0], TS).unwrap();
    let mut w = s.witness_for(&world().ballots[3]);
    assert_ne!(w.old_value, zero_digest());
    w.old_value = zero_digest(); // would add 1 to the count
    assert!(!proves(s.root(), &[w], TS));
}

#[test]
fn refuses_a_forged_election_leaf() {
    let s = state();
    let mut w = s.witness_for(&world().ballots[0]);
    w.leaf.ballot_count = 1_000;
    assert!(!proves(s.root(), &[w], TS));
}

#[test]
fn refuses_the_wrong_prior_state_root() {
    let s = state();
    let w = s.witness_for(&world().ballots[0]);
    assert!(!proves(hash(&[F::ONE]), &[w], TS));
}

#[test]
fn refuses_a_ballot_proved_for_another_election() {
    // Election 8 has the same roll and key, but the voter proof names election 7.
    let s = state();
    let w = s.witness_at(8, &world().ballots[0]);
    assert!(!proves(s.root(), &[w], TS));
}

#[test]
fn refuses_a_ballot_proved_against_another_roll() {
    let s = state();
    let w = s.witness_for(&world().stale_roll);
    assert!(!proves(s.root(), &[w], TS));
}

#[test]
fn refuses_a_ballot_from_another_deployment() {
    let s = state();
    let w = s.witness_for(&world().ballots[0]);
    assert!(!proves_in(hash(&[F::from_canonical_u64(1)]), s.root(), &[w], TS));
}

#[test]
#[ignore = "slow (builds the aggregation circuits): cargo test --release -- --include-ignored"]
fn aggregation_refuses_proofs_that_do_not_chain() {
    let w = world();
    let mut s = state();
    let genesis = s.root();
    let w1 = s.apply_ballot(&w.ballots[0], TS).unwrap();
    let mid = s.root();
    let w2 = s.apply_ballot(&w.ballots[1], TS).unwrap();
    let c = &w.chunk;
    let first = c.prove(w.domain, genesis, OPS_START, TS, &[w1]).unwrap();
    let ops1 = ops_step(OPS_START, 7, &w.ballots[0].nullifier, w.ballots[0].commitment);
    let second = c.prove(w.domain, mid, ops1, TS, &[w2]).unwrap();
    let agg = AggregationCircuit::build(&c.data);
    assert!(agg.prove(&first, &second).is_ok());
    let swapped = catch_unwind(AssertUnwindSafe(|| agg.prove(&second, &first)));
    assert!(!matches!(swapped, Ok(Ok(p)) if agg.data.verify(p.clone()).is_ok()));
}

/// A forced ballot as the operator applies it: L1 checked its voter proof, so the slot takes
/// the dummy proof and the claim.
fn forced(b: &SignedBallot) -> SignedBallot {
    SignedBallot { proof: world().chunk.dummy_voter_proof().clone(), ..b.clone() }
}

#[test]
fn an_accepted_forced_ballot_is_recorded_as_forced() {
    let w = world();
    let mut s = state();
    let genesis = s.root();
    let roll = s.leaves[&7].eligible_root;
    let wit = s.apply_forced(&forced(&w.ballots[1]), roll).unwrap();
    let p = w.chunk.prove(w.domain, genesis, OPS_START, TS, &[wit]).unwrap();
    let claim = BatchClaim::of(&p);
    assert_eq!(claim.new_root, s.root());
    let b = &w.ballots[1];
    let binding = zk_voting_prover::state::forced_binding(b.commitment, roll);
    assert_eq!(claim.ops_out, zk_voting_prover::state::ballot_op(OPS_START, 7, &b.nullifier, binding, true));
    assert_ne!(claim.ops_out, ops_step(OPS_START, 7, &b.nullifier, b.commitment));
}

#[test]
fn a_forced_ballot_needs_no_voting_window() {
    // L1 queued it inside the window; the batch may come after the cutoff.
    let w = world();
    let mut s = state();
    let genesis = s.root();
    let roll = s.leaves[&7].eligible_root;
    let wit = s.apply_forced(&forced(&w.ballots[1]), roll).unwrap();
    assert!(proves(genesis, &[wit], 5_000));
}

#[test]
fn refuses_a_forced_ballot_proved_against_another_roll() {
    let w = world();
    let mut s = state();
    let genesis = s.root();
    let roll = s.leaves[&7].eligible_root;
    assert!(s.apply_forced(&forced(&w.ballots[1]), hash(&[F::ONE])).is_err());
    let mut wit = s.apply_forced(&forced(&w.ballots[1]), roll).unwrap();
    wit.claim_root = hash(&[F::ONE]);
    assert!(!proves(genesis, &[wit], TS));
}

#[test]
fn refuses_an_l2_ballot_with_the_dummy_proof() {
    // Without the forced flag the slot checks the voter proof's claim.
    let w = world();
    let mut s = state();
    let genesis = s.root();
    let wit = s.apply_ballot(&forced(&w.ballots[1]), TS).unwrap();
    assert!(!proves(genesis, &[wit], TS));
}

/// A ballot for election 7 with randomness the "voter" picked. The proof is another voter's:
/// these tests are about the sum, which the state checks before any proof is made.
fn chosen(nullifier: u32, randomness: [BigUint; OPTIONS]) -> SignedBallot {
    let w = world();
    let ciphertexts: Vec<Ciphertext> = randomness
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let vote = if i == 0 { generator() } else { Point::Infinity };
            (generator().mul(r), vote.add(w.key.mul(r)))
        })
        .collect();
    SignedBallot {
        election_id: 7,
        nullifier: [nullifier; 8],
        commitment: ballot_commitment(&ciphertexts),
        ciphertexts,
        proof: w.ballots[0].proof.clone(),
    }
}

/// The running sum of an empty election is (G, PK). A voter who picks r = 1 or r = -1 makes
/// c1 = G or -G, and affine addition has no answer. Such a ballot must be refused on its own:
/// inside a batch it would make the whole batch unprovable, and r = -1 used to end the process.
#[test]
fn a_ballot_that_cannot_be_added_is_refused_and_changes_nothing() {
    let order = zk_voting_prover::ecgfp5::order();
    let far = |k: u32| BigUint::from(1_000_003u32) * k + 77u32;
    for r in [BigUint::from(1u32), order - 1u32] {
        let mut s = state();
        let (root, leaf) = (s.root(), s.leaves[&7]);
        let refused = s.apply_ballot(&chosen(9, [r.clone(), far(1), far(2)]), TS).unwrap_err().to_string();
        assert!(refused.contains("fresh randomness"), "{refused}");
        assert_eq!((s.root(), s.leaves[&7]), (root, leaf));
        assert!(s.ballots.is_empty());
        // Once the sum has moved on, the same ballot is an ordinary one.
        s.apply_ballot(&world().ballots[1], TS).unwrap();
        s.apply_ballot(&chosen(9, [r, far(1), far(2)]), TS).unwrap();
    }
}

/// The circuit also computes sums it then discards, with stand-in points whose discrete logs
/// are public. A voter who steers the running sum onto one of them must not make the next
/// ballots unprovable.
#[test]
fn a_sum_steered_onto_a_stand_in_point_does_not_block_the_next_ballot() {
    let far = |k: u32| BigUint::from(1_000_003u32) * k + 77u32;
    let mut s = state();
    // The empty sum is G, so this r puts option 0 on the stand-in for "no old ballot".
    let r = BigUint::from(0xF111_0000_0000u64 + 100 - 1);
    s.apply_ballot(&chosen(9, [r, far(1), far(2)]), TS).unwrap();
    assert_eq!(s.accumulators[&7][0].0, zk_voting_prover::state::filler(100));
    let prev = s.root();
    let next = s.apply_ballot(&world().ballots[1], TS).unwrap();
    assert!(next.sums_can_be_proved());
    assert!(proves(prev, &[next], TS), "the next voter's ballot still proves");
}
