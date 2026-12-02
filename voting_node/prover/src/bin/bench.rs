//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! cargo run --release --bin bench -- [slots per chunk, default 16] [chunks, power of two, default 8]
//!
//! Proves `chunks` chunk proofs of `slots` ballots each, then folds them pairwise to one root
//! proof, and reports sizes and timings on this machine.

use std::time::Instant;

use plonky2::field::types::Field;
use zk_voting_prover::circuit::{AggregationCircuit, BatchClaim, ChunkCircuit};
use zk_voting_prover::state::{hash, ops_step, zero_digest, State, F};

fn main() -> anyhow::Result<()> {
    let args: Vec<usize> = std::env::args().skip(1).map(|a| a.parse().expect("numbers")).collect();
    let slots = *args.first().unwrap_or(&16);
    let chunks = *args.get(1).unwrap_or(&8);
    assert!(chunks.is_power_of_two(), "chunks must be a power of two");
    let ballots = slots * chunks;
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
    println!("machine: {threads} threads; {ballots} ballots = {chunks} chunks x {slots} slots");

    let t = Instant::now();
    let chunk = ChunkCircuit::build(slots);
    println!("chunk circuit: 2^{} rows, built in {:.2?}", chunk.data.common.degree_bits(), t.elapsed());

    let mut state = State::new();
    state.create_election(1, hash(&[F::ONE]), hash(&[F::TWO]), 0, 10_000);
    let ts = 5_000;
    let mut proofs = Vec::new();
    let mut ops = zero_digest();
    let start = Instant::now();
    for c in 0..chunks {
        let prev = state.root();
        let ops_in = ops;
        let mut ws = Vec::new();
        for i in 0..slots {
            let k = (c * slots + i) as u32 + 1;
            let n = [k, k.wrapping_mul(0x9e37_79b9), k ^ 0x5555_5555, 1, 2, 3, 4, 0x0abc_def0];
            let cm = hash(&[F::from_canonical_u32(k), F::ONE]);
            ws.push(state.apply_ballot(1, n, cm, ts)?);
            ops = ops_step(ops, 1, &n, cm);
        }
        let t = Instant::now();
        proofs.push(chunk.prove(prev, ops_in, ts, &ws)?);
        if c == 0 {
            println!("chunk proof: {:.2?} ({:.1} ms/ballot)", t.elapsed(), t.elapsed().as_secs_f64() * 1e3 / slots as f64);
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
        "sequential on this machine: chunks {chunk_total:.2?} + aggregation {agg_total:.2?} = {total:.2?} -> {:.1} ballots/s",
        ballots as f64 / total.as_secs_f64()
    );
    Ok(())
}
