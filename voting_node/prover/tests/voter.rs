//! NOT FOR PROFIT - civic public good, not a commercial product.
//! The voter proof: a valid ballot proves and matches the native computation; cheating does not.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::OnceLock;
use std::time::Instant;

use num::bigint::BigUint;
use plonky2::field::types::Field;
use zk_voting_prover::ecgfp5::{generator, order, Point};
use zk_voting_prover::state::{hash, Digest, F};
use zk_voting_prover::voter::*;

fn circuit() -> &'static VoterCircuit {
    static C: OnceLock<VoterCircuit> = OnceLock::new();
    C.get_or_init(|| {
        let t = Instant::now();
        let c = VoterCircuit::build();
        println!("voter circuit: 2^{} rows, built in {:.2?}", c.data.common.degree_bits(), t.elapsed());
        c
    })
}

fn felts(tag: u64) -> [F; 4] {
    std::array::from_fn(|i| F::from_canonical_u64(tag * 1_000 + i as u64 + 1))
}

struct Fixture {
    who: VoterSecret,
    what: VoterStatement,
}

fn fixture(option_count: usize, choice: usize) -> Fixture {
    let me = (felts(1), felts(2));
    let mut roll: Vec<Digest> = (10..15).map(|k| identity_commitment(felts(k), felts(k + 50))).collect();
    roll[3] = identity_commitment(me.0, me.1);
    let tree = roll_tree(&roll);
    let joint_key = generator().mul(&BigUint::from(0xC0FFEEu32));
    let randomness = (0..option_count).map(|i| (BigUint::from(7u32).pow(100 + i as u32)) % order()).collect();
    Fixture {
        who: VoterSecret { trapdoor: me.0, secret: me.1, roll_index: 3, roll_siblings: tree.siblings(&roll_bits(3)) },
        what: VoterStatement {
            domain: hash(&[F::from_canonical_u64(11_155_111)]),
            election_id: 7,
            eligible_root: tree.root(),
            joint_key,
            option_count,
            choice,
            randomness,
        },
    }
}

fn proves(f: &Fixture, chosen: &[bool]) -> bool {
    let c = circuit();
    match catch_unwind(AssertUnwindSafe(|| c.prove_with(&f.who, &f.what, chosen))) {
        Ok(Ok(b)) => c.data.verify(b.proof).is_ok(),
        _ => false,
    }
}

fn one_hot(i: usize) -> Vec<bool> {
    (0..MAX_OPTIONS).map(|k| k == i).collect()
}

#[test]
fn a_valid_ballot_proves_and_matches_the_native_values() {
    let f = fixture(3, 1);
    let c = circuit();
    let t = Instant::now();
    let ballot = c.prove(&f.who, &f.what).unwrap();
    println!("voter proof: {:.2?}", t.elapsed());
    c.data.verify(ballot.proof.clone()).unwrap();

    let claim = VoterClaim::of(&ballot.proof.public_inputs);
    assert_eq!(claim.domain, f.what.domain);
    assert_eq!(claim.election_id, 7);
    assert_eq!(claim.eligible_root, f.what.eligible_root);
    let n = nullifier_limbs(nullifier_digest(f.who.secret, 7, f.what.domain));
    assert_eq!(claim.nullifier, n);
    assert_eq!(claim.commitment, ballot_commitment(&ballot.ciphertexts));
    assert_eq!(claim.election_key, election_key(f.what.joint_key, 3));

    // The ciphertexts decrypt to the one-hot vote with the joint secret.
    let s = BigUint::from(0xC0FFEEu32);
    let plain: Vec<Point> = ballot.ciphertexts.iter().map(|(c1, c2)| c2.sub(c1.mul(&s))).collect();
    assert_eq!(plain, vec![Point::Infinity, generator(), Point::Infinity]);
}

#[test]
fn eight_options_last_choice_proves() {
    assert!(proves(&fixture(8, 7), &one_hot(7)));
}

#[test]
fn refuses_two_choices() {
    let mut two = one_hot(0);
    two[2] = true;
    assert!(!proves(&fixture(3, 0), &two));
}

#[test]
fn refuses_no_choice() {
    assert!(!proves(&fixture(3, 0), &[false; MAX_OPTIONS]));
}

#[test]
fn refuses_a_choice_past_the_options() {
    assert!(!proves(&fixture(3, 0), &one_hot(5)));
}

#[test]
fn refuses_a_voter_outside_the_roll() {
    let mut f = fixture(3, 0);
    f.who.trapdoor[0] += F::ONE;
    assert!(!proves(&f, &one_hot(0)));
}

#[test]
fn refuses_a_wrong_roll_index() {
    let mut f = fixture(3, 0);
    f.who.roll_index = 2;
    assert!(!proves(&f, &one_hot(0)));
}

#[test]
fn refuses_a_joint_key_off_the_curve() {
    let mut f = fixture(3, 0);
    let (x, y) = f.what.joint_key.xy();
    f.what.joint_key = Point::Affine { x, y: y + zk_voting_prover::ecgfp5::Fq5::ONE };
    assert!(!proves(&f, &one_hot(0)));
}
