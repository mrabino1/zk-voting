//! NOT FOR PROFIT - civic public good, not a commercial product.
//! Any sequence of steps becomes one proof; a wrong order, or a gap, does not.

use plonky2::field::types::PrimeField64;
use zk_voting_prover::aggregate::*;
use zk_voting_prover::sample::Sample;
use zk_voting_prover::sha::words;
use zk_voting_prover::state::*;
use zk_voting_prover::steps::*;

#[test]
fn steps_become_one_proof_with_the_commitment_of_l1() {
    let place = (31337u64, [0xab; 20], 7u32);
    let d = domain(place.0, place.1, place.2);
    let e = Sample::new(1, d, 3, 5, &[3, 2]);
    let mut l2 = L2State::new(d);
    let (create, close) = (CreateCircuit::build(), CloseCircuit::build());
    let t = std::time::Instant::now();
    let tree = Aggregator::build(&[&create.data, &close.data]).unwrap();
    println!("tree built in {:.1?}: node and wraps need {:?} rows of 2^{}", t.elapsed(), tree.rows(), tree.common().degree_bits());
    let batch = BatchCircuit::build(&tree);
    println!("batch circuit: {} rows, 2^{}", batch.rows, batch.data.common.degree_bits());

    let start = l2.run;
    l2.begin();
    let mut parts = Vec::new();
    let mut creates = Vec::new();
    for id in 0..5 {
        let Request::Create { start, end, joint_key, options, question_starts, .. } = e.create() else { unreachable!() };
        let s = l2.request(9, Request::Create { election: id, start, end, joint_key, options, question_starts }).unwrap();
        creates.push(create.prove(&s).unwrap());
        if id == 1 {
            // Two steps in one wrap.
            parts.push(tree.wrap(0, &creates).unwrap());
            creates.clear();
            let s = l2.request(9, Request::Close { election: id }).unwrap();
            parts.push(tree.wrap(1, &[close.prove(&s).unwrap()]).unwrap());
        }
    }
    // Steps in another order, or one left out, or one twice.
    assert!(tree.wrap(0, &[creates[1].clone(), creates[0].clone()]).is_err());
    assert!(tree.wrap(0, &[creates[0].clone(), creates[2].clone()]).is_err());
    assert!(tree.wrap(0, &[creates[0].clone(), creates[0].clone()]).is_err());
    parts.push(tree.wrap(0, &creates[..1]).unwrap());
    parts.push(tree.wrap(0, &creates[1..]).unwrap());
    assert!(tree.join(&[parts[1].clone(), parts[0].clone()]).is_err());
    assert!(tree.join(&[parts[0].clone(), parts[2].clone()]).is_err());
    // A step at another time.
    let mut other = L2State::new(d);
    let s = other.request(10, e.create()).unwrap();
    let late = tree.wrap(0, &[create.prove(&s).unwrap()]).unwrap();
    assert!(tree.join(&[parts[0].clone(), late]).is_err());

    let t = std::time::Instant::now();
    let top = tree.join_all(parts.clone()).unwrap();
    println!("2 joins in {:.1?}", t.elapsed());
    tree.verify(&top).unwrap();
    let claim = BatchClaim {
        chain_id: place.0,
        rollup: place.1,
        l2_id: place.2,
        number: 1,
        time: 9,
        state: [start.state, l2.run.state],
        queue: [start.queue, l2.run.queue],
        data: l2.run.data,
    };
    let p = batch.prove(&tree, &top, &claim).unwrap();
    let got: Vec<u32> = p.public_inputs.iter().map(|v| v.to_canonical_u64() as u32).collect();
    assert_eq!(got, words(&claim.commitment()));
    batch.data.verify(p).unwrap();

    // Another L2, time or number of steps is another commitment, and has no proof.
    for wrong in [
        BatchClaim { l2_id: 8, ..claim },
        BatchClaim { chain_id: 1, ..claim },
        BatchClaim { time: 10, ..claim },
        BatchClaim { queue: [claim.queue[0]; 2], ..claim },
    ] {
        assert!(batch.prove(&tree, &top, &wrong).is_err());
    }
    // A batch of a single step.
    let mut one = L2State::new(d);
    let s = one.request(9, e.create()).unwrap();
    let part = tree.wrap(0, &[create.prove(&s).unwrap()]).unwrap();
    let claim = BatchClaim { state: [start.state, one.run.state], queue: [START, one.run.queue], ..claim };
    batch.data.verify(batch.prove(&tree, &part, &claim).unwrap()).unwrap();
}
