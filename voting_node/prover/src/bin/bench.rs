//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! cargo run --release --bin bench -- [slots per chunk, default 8] [chunks, power of two, default 4]
//!
//! Times the voter proof, then proves `chunks` chunk proofs of `slots` ballots each and folds
//! them pairwise to one root proof. Four voters vote and then revote in turn, which costs the
//! batch circuit exactly what distinct voters would.

use std::time::Instant;

use num::bigint::BigUint;
use plonky2::field::types::Field;
use zk_voting_prover::circuit::{AggregationCircuit, BatchClaim, ChunkCircuit};
use zk_voting_prover::ecgfp5::generator;
use zk_voting_prover::state::{hash, ops_step, State, F, OPS_START};
use zk_voting_prover::voter::*;

fn main() -> anyhow::Result<()> {
    let args: Vec<usize> = std::env::args().skip(1).map(|a| a.parse().expect("numbers")).collect();
    let slots = *args.first().unwrap_or(&8);
    let chunks = *args.get(1).unwrap_or(&4);
    assert!(chunks.is_power_of_two(), "chunks must be a power of two");
    let ballots = slots * chunks;
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
    println!("machine: {threads} threads; {ballots} ballots = {chunks} chunks x {slots} slots");

    let t = Instant::now();
    let voter = VoterCircuit::build();
    println!("voter circuit: 2^{} rows, built in {:.2?}", voter.data.common.degree_bits(), t.elapsed());

    let domain = hash(&[F::from_canonical_u64(11_155_111)]);
    let people: Vec<([F; 4], [F; 4])> = (0..4u64)
        .map(|k| (std::array::from_fn(|i| F::from_canonical_u64(k * 10 + i as u64 + 1)), [F::from_canonical_u64(k + 99); 4]))
        .collect();
    let roll: Vec<_> = people.iter().map(|(t, s)| identity_commitment(*t, *s)).collect();
    let tree = roll_tree(&roll);
    let key = generator().mul(&BigUint::from(4242u32));
    let mut signed = Vec::new();
    for (k, (t, s)) in people.iter().enumerate() {
        let who = VoterSecret { trapdoor: *t, secret: *s, roll_index: k as u32, roll_siblings: tree.siblings(&roll_bits(k as u32)) };
        let what = VoterStatement {
            domain,
            election_id: 1,
            eligible_root: tree.root(),
            joint_key: key,
            question_sizes: vec![4],
            choices: vec![k % 4],
            randomness: (0..4).map(|i| BigUint::from(77u32 + 3 * k as u32 + i)).collect(),
        };
        let t = Instant::now();
        signed.push(voter.prove(&who, &what)?);
        if k == 0 {
            println!("voter proof (4 options, zero-knowledge): {:.2?}", t.elapsed());
        }
    }

    let t = Instant::now();
    let chunk = ChunkCircuit::build(slots, &voter);
    println!("chunk circuit: 2^{} rows, built in {:.2?}", chunk.data.common.degree_bits(), t.elapsed());

    let mut state = State::new();
    state.create_election(1, [1u8; 32], key, &[4], &roll, 0, 10_000);
    let ts = 5_000;
    let mut proofs = Vec::new();
    let mut ops = OPS_START;
    let start = Instant::now();
    for c in 0..chunks {
        let prev = state.root();
        let ops_in = ops;
        let mut ws = Vec::new();
        for i in 0..slots {
            let b = &signed[(c * slots + i) % signed.len()];
            ws.push(state.apply_ballot(b, ts)?);
            ops = ops_step(ops, b.election_id, &b.nullifier, b.commitment);
        }
        let t = Instant::now();
        proofs.push(chunk.prove(domain, prev, ops_in, ts, &ws)?);
        if c == 0 {
            println!("chunk proof: {:.2?} ({:.0} ms/ballot)", t.elapsed(), t.elapsed().as_secs_f64() * 1e3 / slots as f64);
        }
    }
    let chunk_total = start.elapsed();

    let mut inner = &chunk.data;
    let mut levels = Vec::new();
    let mut level = 0;
    let agg_start = Instant::now();
    while proofs.len() > 1 {
        let t = Instant::now();
        let agg = AggregationCircuit::build(inner);
        let built = t.elapsed();
        let t = Instant::now();
        let next: Vec<_> = proofs.chunks(2).map(|p| agg.prove(&p[0], &p[1])).collect::<Result<_, _>>()?;
        let each = t.elapsed() / next.len() as u32;
        level += 1;
        println!(
            "aggregation level {level}: 2^{} rows, built in {built:.2?}, {each:.2?} per proof ({} proofs)",
            agg.data.common.degree_bits(),
            next.len()
        );
        proofs = next;
        levels.push(agg);
        inner = &levels.last().unwrap().data;
    }
    let agg_total = agg_start.elapsed();
    let root = proofs.pop().unwrap();
    inner.verify(root.clone())?;
    let claim = BatchClaim::of(&root);
    assert_eq!(claim.new_root, state.root());
    assert_eq!(claim.ops_out, ops);

    let total = chunk_total + agg_total;
    println!("root proof verified; new root matches the native state");
    println!(
        "operator, sequential on this machine: chunks {chunk_total:.2?} + aggregation {agg_total:.2?} = {total:.2?} -> {:.1} ballots/s",
        ballots as f64 / total.as_secs_f64()
    );
    Ok(())
}
