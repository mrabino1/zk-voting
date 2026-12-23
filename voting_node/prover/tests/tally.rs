//! NOT FOR PROFIT - civic public good, not a commercial product.
//! A result has a proof only if it is what the ballots say.

use num::BigUint;
use plonky2::field::types::PrimeField64;
use zk_voting_prover::ecgfp5::{scalar_from_bytes, Point};
use zk_voting_prover::guardian::*;
use zk_voting_prover::sample::{Numbers, Sample};
use zk_voting_prover::sha::words;
use zk_voting_prover::state::*;
use zk_voting_prover::tally::*;
use zk_voting_prover::voter::{chosen, encrypt, layout};

#[test]
fn only_the_true_result_has_a_proof() {
    let c = [3u8; 32];
    let mut n = Numbers::new(77);
    let mut r = move |out: &mut [u8]| out.iter_mut().for_each(|b| *b = n.element().to_canonical_u64() as u8);
    let scalar = |r: &mut dyn FnMut(&mut [u8])| {
        let mut b = [0u8; 48];
        r(&mut b);
        scalar_from_bytes(&b)
    };
    let receive: Vec<BigUint> = (0..5).map(|_| scalar(&mut r)).collect();
    let to: Vec<Point> = receive.iter().map(|s| Point::generator().mul(s)).collect();
    let dealings: Vec<Dealing> = (1..=5).map(|i| Dealing::new(&c, i, 3, &to, &mut r).unwrap()).collect();
    let keys = Keys::from_dealings(&c, 3, &dealings).unwrap();
    let secrets: Vec<BigUint> = (1..=5).map(|j| keys.my_share(&c, &dealings, j, &receive[j - 1]).unwrap()).collect();

    let d = domain(1, [2; 20], 3);
    let mut e = Sample::new(1, d, 3, 1, &[3, 2]);
    e.joint_key = keys.joint_key;
    let mut l2 = L2State::new(d);
    l2.request(1_500, e.create()).unwrap();
    l2.request(1_500, e.pages().remove(0)).unwrap();
    for (i, choice) in [[0, 1], [2, 1], [2, 0], [2, 1]].iter().enumerate() {
        let ballot = encrypt(e.joint_key, &chosen(&[3, 2], choice).unwrap(), &std::array::from_fn(|_| scalar(&mut r)));
        l2.request(1_500, e.forced(&Entry { nullifier: i as u64 + 1, ballot })).unwrap();
    }
    let (options, question_starts) = layout(&[3, 2]).unwrap();
    let closed = |l2: &L2State, least_ballots| Closed {
        id: 3,
        election: l2.election(3).unwrap().clone(),
        siblings: l2.siblings(3),
        joint_key: e.joint_key,
        options: options as u8,
        question_starts,
        least_ballots,
    };
    let t = std::time::Instant::now();
    let tally = TallyCircuit::build();
    println!("tally: {} rows, 2^{}, built in {:.1?}", tally.rows, tally.data.common.degree_bits(), t.elapsed());
    let sums = l2.election(3).unwrap().sums;
    let shares: Vec<DecryptionShare> = [2usize, 5, 1].iter().map(|&j| DecryptionShare::new(j, &secrets[j - 1], &sums, &mut r)).collect();
    let totals = open(&keys, &sums, 4, &shares).unwrap();
    assert_eq!(totals, [1, 0, 3, 1, 3, 0, 0, 0]);
    // Not while the election is open.
    assert!(tally.prove(&closed(&l2, 4), &shares, totals).is_err());
    l2.request(3_000, Request::Close { election: 3 }).unwrap();

    let what = closed(&l2, 4);
    let t = std::time::Instant::now();
    let (claim, proof) = tally.prove(&what, &shares, totals).unwrap();
    println!("proved in {:.1?}", t.elapsed());
    assert_eq!((claim.state, claim.ballots, claim.totals), (l2.run.state, 4, totals));
    let got: Vec<u32> = proof.public_inputs.iter().map(|v| v.to_canonical_u64() as u32).collect();
    assert_eq!(got, words(&claim.claim()));
    tally.data.verify(proof).unwrap();

    // Another total, two shares instead of three, a share that is not a guardian's.
    assert!(tally.prove(&what, &shares, [0, 1, 3, 1, 3, 0, 0, 0]).is_err());
    assert!(tally.prove(&what, &shares[..2], totals).is_err());
    let mut wrong = shares.clone();
    wrong[1] = DecryptionShare::new(5, &secrets[0], &sums, &mut r);
    assert!(tally.prove(&what, &wrong, totals).is_err());
    let mut wrong = shares.clone();
    wrong[1].parts[2] = wrong[1].parts[2].add(Point::generator());
    assert!(tally.prove(&what, &wrong, totals).is_err());

    // Fewer ballots than the election demands: a proof that shows no totals, without shares.
    let few = closed(&l2, 5);
    let (claim, proof) = tally.prove(&few, &[], [0; 8]).unwrap();
    assert_eq!((claim.ballots, claim.totals), (4, [0; 8]));
    let got: Vec<u32> = proof.public_inputs.iter().map(|v| v.to_canonical_u64() as u32).collect();
    assert_eq!(got, words(&claim.claim()));
    tally.data.verify(proof).unwrap();
}
