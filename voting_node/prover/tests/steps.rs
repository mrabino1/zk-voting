//! NOT FOR PROFIT - civic public good, not a commercial product.
//! Every step has a proof, and says only what happened.

use std::sync::OnceLock;

use plonky2::field::types::Field;
use zk_voting_prover::config::{Circuit, Proof, F};
use zk_voting_prover::ecgfp5::Point;
use zk_voting_prover::sample::{filler, Sample};
use zk_voting_prover::state::*;
use zk_voting_prover::steps::*;
use zk_voting_prover::voter::VoterCircuit;

const T: u32 = 1_500;

fn voter() -> &'static VoterCircuit {
    static V: OnceLock<VoterCircuit> = OnceLock::new();
    V.get_or_init(VoterCircuit::build)
}

fn fresh(voters: usize) -> (Sample, L2State) {
    let d = domain(31337, [0xab; 20], 7);
    (Sample::new(1, d, 3, voters, &[3, 2]), L2State::new(d))
}

/// The proof is right, and the step's claim is what it says.
fn accept(c: &Circuit, p: Proof, s: &Step) {
    assert!(proves(&p, s));
    c.verify(p).unwrap();
}

#[test]
fn an_election_is_created_and_closed() {
    let (e, mut l2) = fresh(1);
    let (create, close) = (CreateCircuit::build(), CloseCircuit::build());
    let step = l2.request(T, e.create()).unwrap();
    accept(&create.data, create.prove(&step).unwrap(), &step);

    // The same id again, or a leaf other than the requested one, has no proof.
    let mut twice = step.clone();
    twice.before.state = l2.run.state;
    twice.siblings = l2.elections().evidence(3).unwrap().siblings;
    assert!(create.prove(&twice).is_err());
    let Kind::Create { request: Request::Create { election, start, end, joint_key, options, .. } } = step.kind.clone() else { unreachable!() };
    let mut other = step.clone();
    other.kind = Kind::Create { request: Request::Create { election: election + 1, start, end, joint_key, options, question_starts: 9 } };
    assert!(create.prove(&other).is_err());

    let step = l2.request(T, Request::Close { election: 3 }).unwrap();
    accept(&close.data, close.prove(&step).unwrap(), &step);
    // A closed election is not closed again.
    let mut again = step.clone();
    again.was = l2.election(3).cloned();
    again.before = l2.run;
    assert!(close.prove(&again).is_err());
    assert!(l2.request(T, Request::Close { election: 3 }).is_err());
}

#[test]
fn a_page_of_the_roll_is_exactly_what_l1_received() {
    let (e, mut l2) = fresh(5);
    let page = PageCircuit::build();
    println!("a page of {PAGE}: {} rows, 2^{}", page.rows, page.data.common.degree_bits());
    l2.request(T, e.create()).unwrap();
    let step = l2.request(T, e.pages().remove(0)).unwrap();
    let proof = page.prove(&step).unwrap();
    accept(&page.data, proof, &step);
    // Another entry: the queue chain no longer matches, so this proof does not fit L1's queue.
    let mut other = step.clone();
    if let Kind::Page { request: Request::Page { entries, .. }, .. } = &mut other.kind {
        entries[1].elements[0] += F::ONE;
    }
    let proof = page.prove(&other).unwrap();
    assert!(!proves(&proof, &step));
    // A page can be replaced.
    let step = l2.request(T, Request::Page { election: 3, page: 0, entries: e.entries[1..].to_vec() }).unwrap();
    accept(&page.data, page.prove(&step).unwrap(), &step);
}

#[test]
fn ballots_are_counted_once_and_published() {
    let (mut e, mut l2) = fresh(4);
    let ballots = BallotsCircuit::build(voter(), 2);
    let publish = PublishCircuit::build(5);
    let fill = filler(voter()).unwrap();
    l2.request(T, e.create()).unwrap();
    l2.request(T, e.pages().remove(0)).unwrap();
    let (b0, p0) = e.ballot(voter(), 0, &[2, 0]).unwrap();
    let (b1, p1) = e.ballot(voter(), 1, &[0, 1]).unwrap();
    let (b2, p2) = e.ballot(voter(), 2, &[2, 1]).unwrap();
    let before = l2.clone();

    let step = l2.ballots(T, 3, vec![b0.clone(), b1.clone()], 2).unwrap();
    accept(&ballots.data, ballots.prove(&step, &[p0.clone(), p1.clone()], &fill).unwrap(), &step);
    // One ballot, and an empty slot.
    let single = l2.ballots(T, 3, vec![b2.clone()], 2).unwrap();
    accept(&ballots.data, ballots.prove(&single, &[p2.clone()], &fill).unwrap(), &single);
    // The sums open to the counts.
    let counted = l2.election(3).unwrap().clone();
    assert_eq!(counted.ballots, 3);
    let g = Point::generator();
    let m = |n: u64, k: u64| g.mul(&(num::BigUint::from(n) + (num::BigUint::from(k) << 32u32)));
    let open = |i: usize| counted.sums[i].1.sub(counted.sums[i].0.mul(&e.secret_key));
    assert_eq!([open(0), open(1), open(2), open(3)], [m(1, 0), m(2, 1), m(2, 0), m(0, 0)]);

    let step3 = l2.publish(T, 5).unwrap();
    accept(&publish.data, publish.prove(&step3).unwrap(), &step3);
    // Not with a nullifier left out, exchanged or added.
    let Kind::Publish { nullifiers, slots } = step3.kind.clone() else { unreachable!() };
    for change in [vec![nullifiers[0], nullifiers[1]], vec![nullifiers[1], nullifiers[0], nullifiers[2]], [nullifiers.clone(), vec![9]].concat()] {
        let mut wrong = step3.clone();
        wrong.kind = Kind::Publish { nullifiers: change, slots };
        assert!(publish.prove(&wrong).is_err());
    }

    // Nobody votes twice: neither natively nor with a made-up path.
    assert!(l2.ballots(T, 3, vec![b0.clone()], 2).is_err());
    assert!(before.check_ballots(T, 3, &[b0.clone(), b0.clone()]).is_err());
    let mut again = single.clone();
    if let Kind::Ballots { entries, places, .. } = &mut again.kind {
        *entries = vec![b0.clone()];
        places[0] = l2.used(3).unwrap().place(b0.nullifier);
    }
    again.was = l2.election(3).cloned();
    again.before = Run { phase: 4, ..l2.run };
    again.siblings = l2.elections().evidence(3).unwrap().siblings;
    assert!(ballots.prove(&again, &[p0.clone()], &fill).is_err());
    // Not before the start, not after the end.
    for t in [999, 2_000] {
        assert!(before.check_ballots(t, 3, &[b0.clone()]).is_err());
        let mut late = step.clone();
        late.time = t;
        assert!(ballots.prove(&late, &[p0.clone(), p1.clone()], &fill).is_err());
    }
    // Not with the sums of another election waiting, and no request after a ballot.
    let mut waiting = step.clone();
    waiting.before.phase = 9;
    assert!(ballots.prove(&waiting, &[p0.clone(), p1.clone()], &fill).is_err());
    assert!(l2.request(T, Request::Close { election: 3 }).is_err());

    // What L1 has of the batch gives the same state, without a single ballot.
    let mut again = L2State::new(l2.domain);
    let records = [count_record(3, l2.election(3).unwrap(), &nullifiers, 5)];
    again.replay(T, vec![e.create(), e.pages().remove(0)], &records).unwrap();
    assert_eq!(again.run, l2.run);
    assert_eq!(again.election(3), l2.election(3));
    assert!(again.clone().replay(T, vec![], &records).is_err());
    // Not with other choices than those that were proved.
    let mut swapped = step.clone();
    if let Kind::Ballots { entries, .. } = &mut swapped.kind {
        entries[0].ballot = b1.ballot;
    }
    assert!(ballots.prove(&swapped, &[p0.clone(), p1.clone()], &fill).is_err());
    // Not from another election's roll: the filler is a valid proof, but not for this one.
    let mut foreign = single.clone();
    let n = zk_voting_prover::voter::VoterClaim::of(&fill.proof.public_inputs).nullifier;
    if let Kind::Ballots { entries, places, .. } = &mut foreign.kind {
        *entries = vec![Entry { nullifier: n, ballot: fill.ballot }];
        places[0] = before.used(3).unwrap().place(n);
    }
    assert!(ballots.prove(&foreign, &[fill.proof.clone()], &fill).is_err());
}

/// Whatever a voter sends to L1 has a proof: it counts, or it changes nothing.
#[test]
fn every_forced_ballot_can_be_processed() {
    let (mut e, mut l2) = fresh(4);
    let forced = ForcedCircuit::build();
    l2.request(T, e.create()).unwrap();
    l2.request(T, e.pages().remove(0)).unwrap();
    // The two that used to stop the queue: randomness 1 and -1 (R-01), here one after another,
    // so that sums meet their own terms again.
    let one = num::BigUint::from(1u32);
    let minus = zk_voting_prover::ecgfp5::order() - 1u32;
    let chosen = |c: &[usize]| zk_voting_prover::voter::chosen(&[3, 2], c).unwrap();
    for (n, r) in [(10u64, &one), (11, &one), (12, &minus), (13, &minus), (1 << 30, &one)] {
        let ballot = zk_voting_prover::voter::encrypt(e.joint_key, &chosen(&[0, 0]), &std::array::from_fn(|_| r.clone()));
        let step = l2.request(T, e.forced(&Entry { nullifier: n, ballot })).unwrap();
        accept(&forced.data, forced.prove(&step).unwrap(), &step);
    }
    assert_eq!(l2.election(3).unwrap().ballots, 5);

    let what = e.vote(&[1, 1]);
    let ballot = zk_voting_prover::voter::encrypt(e.joint_key, &chosen(&[1, 1]), &what.randomness);
    let good = e.forced(&Entry { nullifier: 1 << 40, ballot });
    // Another roll, another key, a used nullifier, a place that is full, no nullifier at all:
    // nothing changes, and that has a proof.
    let state = l2.run.state;
    let mut others = vec![good.clone(), good.clone()];
    others.extend([10, 1 << 30, 14, 0].map(|nullifier| e.forced(&Entry { nullifier, ballot })));
    if let Request::Forced { roll, .. } = &mut others[0] {
        roll.elements[2] += F::ONE;
    }
    if let Request::Forced { key, .. } = &mut others[1] {
        key.elements[0] += F::ONE;
    }
    for r in others {
        let step = l2.request(T, r).unwrap();
        assert_eq!(l2.run.state, state);
        accept(&forced.data, forced.prove(&step).unwrap(), &step);
    }
    // A good one cannot be passed over: the step that ignores it has no proof.
    let before = l2.clone();
    let step = l2.request(T, good.clone()).unwrap();
    assert_ne!(l2.run.state, state);
    accept(&forced.data, forced.prove(&step).unwrap(), &step);
    let mut ignored = step.clone();
    if let Kind::Forced { place, .. } = &mut ignored.kind {
        place.bucket = [1 << 40, 0, 0, 0];
    }
    assert!(forced.prove(&ignored).is_err());
    assert_eq!(before.run.state, state);
    // After the end it changes nothing.
    l2.request(T, Request::Close { election: 3 }).unwrap();
    let state = l2.run.state;
    let step = l2.request(T, e.forced(&Entry { nullifier: 21, ballot })).unwrap();
    assert_eq!(l2.run.state, state);
    accept(&forced.data, forced.prove(&step).unwrap(), &step);
}
