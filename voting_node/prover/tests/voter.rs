//! NOT FOR PROFIT - civic public good, not a commercial product.
//! The voter proof: a valid ballot proves and matches the native computation; cheating does not.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::OnceLock;
use std::time::Instant;

use num::bigint::BigUint;
use plonky2::field::types::{Field, PrimeField64};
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
    layout_fixture(&[option_count], &[choice])
}

/// A ballot for `question_sizes`, one choice per question.
fn layout_fixture(question_sizes: &[usize], choices: &[usize]) -> Fixture {
    let option_count: usize = question_sizes.iter().sum();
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
            question_sizes: question_sizes.to_vec(),
            choices: choices.to_vec(),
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
    assert_eq!(claim.election_key, election_key(f.what.joint_key, 3, 1));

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

// ------------------------------------------------------------ several questions

fn hot(ones: &[usize]) -> Vec<bool> {
    (0..MAX_OPTIONS).map(|k| ones.contains(&k)).collect()
}

#[test]
fn layout_matches_ballot_layout_sol() {
    assert_eq!(layout(&[3]).unwrap(), (3, 0x01));
    assert_eq!(layout(&[3, 2, 3]).unwrap(), (8, 0x29));
    assert_eq!(question_sizes(8, 0x29), vec![3, 2, 3]);
    assert_eq!(question_sizes(8, 0x55), vec![2, 2, 2, 2]);
    assert!(layout(&[]).is_err());
    assert!(layout(&[1]).is_err());
    assert!(layout(&[3, 1]).is_err());
    assert!(layout(&[5, 4]).is_err());
    assert!(layout(&[2, 2, 2, 2, 2]).is_err());
}

/// The election key binds the layout. The same value is pinned in
/// smart-contracts/test/v2/ForcedAndDesert.t.sol (`ELECTION_KEY_3_2`): Poseidon of the limbs
/// 1..10, the option count 5 and the question starts 0x09.
#[test]
fn election_key_binds_the_layout() {
    let limbs: Vec<F> = (1..=10u64).map(F::from_canonical_u64).collect();
    let mut v = limbs.clone();
    v.extend([F::from_canonical_u64(5), F::from_canonical_u64(0x09)]);
    let key = hash(&v);
    let hex: String = key.elements.iter().map(|e| format!("{:016x}", e.to_canonical_u64())).collect();
    println!("ELECTION_KEY_3_2 = 0x{hex}");
    assert_eq!(hex, ELECTION_KEY_3_2);
    let pk = generator().mul(&BigUint::from(0xC0FFEEu32));
    assert_ne!(election_key(pk, 5, 0x09), election_key(pk, 5, 0x05));
    assert_ne!(election_key(pk, 5, 0x09), election_key(pk, 5, 0x01));
}

const ELECTION_KEY_3_2: &str = "fdc4d599998f6e1fd3a09e10c73aac57913431724382b52b4182953258c5936e";

#[test]
fn one_choice_per_question_proves_and_decrypts() {
    // Questions of 3, 2 and 3 options: options 0..2, 3..4, 5..7.
    let f = layout_fixture(&[3, 2, 3], &[2, 0, 1]);
    let c = circuit();
    let ballot = c.prove(&f.who, &f.what).unwrap();
    c.data.verify(ballot.proof.clone()).unwrap();
    let claim = VoterClaim::of(&ballot.proof.public_inputs);
    assert_eq!(claim.election_key, election_key(f.what.joint_key, 8, 0x29));
    let s = BigUint::from(0xC0FFEEu32);
    let plain: Vec<bool> = ballot.ciphertexts.iter().map(|(c1, c2)| c2.sub(c1.mul(&s)) == generator()).collect();
    assert_eq!(plain, hot(&[2, 3, 6]));
}

#[test]
fn refuses_a_ballot_that_does_not_choose_once_per_question() {
    let f = layout_fixture(&[3, 2], &[0, 0]);
    assert!(proves(&f, &hot(&[1, 4])));
    // As many votes as questions, but two in the first and none in the second.
    assert!(!proves(&f, &hot(&[0, 1])));
    // None in the first.
    assert!(!proves(&f, &hot(&[3])));
    // Two in the second.
    assert!(!proves(&f, &hot(&[0, 3, 4])));
    // One vote for the whole ballot.
    assert!(!proves(&f, &hot(&[4])));
}

#[test]
fn refuses_a_layout_with_a_one_option_question() {
    // Questions of 2 and 1: the circuit refuses the layout itself.
    let mut f = layout_fixture(&[3], &[0]);
    f.what.question_sizes = vec![2, 1];
    assert!(!proves(&f, &hot(&[0, 2])));
}
