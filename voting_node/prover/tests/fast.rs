//! NOT FOR PROFIT - civic public good, not a commercial product.
//! The fast prover and builder give what Plonky2's own give.

use zk_voting_prover::config::{VoterConfig, F};
use zk_voting_prover::ecgfp5::Point;
use zk_voting_prover::fast::hash::{assemble, part};
use zk_voting_prover::sample::Sample;
use zk_voting_prover::state::{domain, L2State};
use zk_voting_prover::steps::CreateCircuit;
use zk_voting_prover::voter::*;

/// The ballot circuit is built in a quicker way. It is the same circuit to the last bit, and the
/// library's verifier takes the fast prover's proofs, with blinding and at a low rate.
#[test]
fn the_ballot_circuit_is_the_same() {
    let config = voter_config();
    let quick = VoterCircuit::build_with(config.clone());
    let plain = VoterCircuit::build_plain(config).build::<VoterConfig>();
    assert_eq!(quick.data.common, plain.common);
    assert_eq!(quick.data.verifier_only, plain.verifier_only);
    assert!(quick.data.prover_only.constants_sigmas_commitment == plain.prover_only.constants_sigmas_commitment);
    let mut s = Sample::new(1, domain(1, [1; 20], 1), 1, 2, &[2, 3]);
    let (e, proof) = s.ballot(&quick, 1, &[1, 2]).unwrap();
    plain.verify(proof.clone()).unwrap();
    assert_eq!(VoterClaim::of(&proof.public_inputs).nullifier, e.nullifier);
    // Two proofs of the same ballot have nothing in common: they are blinded.
    let what = Vote { joint_key: Point::generator(), ..s.vote(&[0, 0]) };
    let who = s.voter(0);
    let [a, b] = [(); 2].map(|_| quick.prove(&who, &what).unwrap().1);
    assert_eq!(a.public_inputs, b.public_inputs);
    assert_ne!(a.proof.wires_cap, b.proof.wires_cap);
    assert!(a.proof.openings.wires.iter().zip(&b.proof.openings.wires).all(|(x, y)| x != y));
}

/// The same in steps, with every table hashed in parts: what a browser's workers do.
#[test]
fn a_ballot_is_made_in_parts() {
    let hash = |leaves: Vec<Vec<F>>| {
        let width = leaves[0].len();
        let parts = leaves.chunks(leaves.len() >> 4).map(|l| part(&l.concat(), width)).collect();
        assemble(leaves, parts)
    };
    let c = VoterCircuit::start_build().finish(hash);
    let mut s = Sample::new(1, domain(1, [1; 20], 1), 1, 2, &[2, 3]);
    let (who, what) = (s.voter(1), s.vote(&[1, 2]));
    let (ballot, mut proving) = c.start(&who, &what).unwrap();
    assert!(proving.go_on(hash).unwrap().is_none());
    assert!(proving.go_on(hash).unwrap().is_none());
    let proof = proving.go_on(hash).unwrap().unwrap();
    VoterCircuit::build().data.verify(proof.clone()).unwrap();
    assert_eq!(VoterClaim::of(&proof.public_inputs).commitment, commitment(&ballot));
}

/// A wide circuit without blinding, with gates of every kind. The library's verifier takes the
/// proof, and a step that is not true has none.
#[test]
fn a_step_is_proved() {
    let c = CreateCircuit::build();
    let e = Sample::new(1, domain(1, [1; 20], 1), 3, 1, &[2, 3]);
    let mut step = L2State::new(e.domain).request(1_500, e.create()).unwrap();
    c.data.verify(c.prove(&step).unwrap()).unwrap();
    c.data.verify(c.data.prove(c.witness(&step).unwrap()).unwrap()).unwrap();
    step.before.state = step.after.state;
    assert!(c.prove(&step).is_err());
}
