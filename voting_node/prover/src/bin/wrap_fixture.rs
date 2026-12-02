//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! cargo run --release --bin wrap_fixture -- <out dir>
//!
//! Proves a one-op batch (CREATE_ELECTION) through the commitment circuit and the BN254 wrap,
//! and writes the JSON the Go Groth16 wrapper reads, plus `commitment.txt` (decimal).

use std::path::PathBuf;
use std::time::Instant;

use num::bigint::BigUint;
use zk_voting_prover::commitment::{commitment_of, CommitmentCircuit};
use zk_voting_prover::ecgfp5::generator;
use zk_voting_prover::priority::PriorityCircuit;
use zk_voting_prover::state::{batch_commitment, domain_of, priority_op, State, OPS_START};
use zk_voting_prover::wrap::WrapCircuit;

fn main() -> anyhow::Result<()> {
    let out = PathBuf::from(std::env::args().nth(1).unwrap_or_else(|| "wrapper/testdata/batch".into()));
    let (chain, rollup, ts, batch_number) = (11_155_111u32, [0xab; 20], 100u64, 7u64);
    let domain = domain_of(chain, &rollup);

    let mut s = State::new();
    let prev = s.root();
    let op = s.create(1, [9; 32], generator().mul(&BigUint::from(31_337u32)), 3, 50, 500)?;
    let priority = PriorityCircuit::build(1);
    let lane = priority.prove(domain, prev, OPS_START, ts, &[op.clone()])?;

    let t = Instant::now();
    let fin = CommitmentCircuit::build(&priority.data);
    let fin_proof = fin.prove(&lane, batch_number, chain, &rollup)?;
    let expected = batch_commitment(prev, s.root(), batch_number, ts, chain, &rollup, priority_op(OPS_START, &op));
    assert_eq!(commitment_of(&fin_proof), expected);
    println!("commitment proof: 2^{} rows, {:.2?}", fin.data.common.degree_bits(), t.elapsed());

    let t = Instant::now();
    let wrap = WrapCircuit::build(&fin.data);
    let proof = wrap.prove(&fin_proof)?;
    wrap.data.verify(proof.clone())?;
    println!("BN254 wrap proof: 2^{} rows, {:.2?}", wrap.data.common.degree_bits(), t.elapsed());

    wrap.export(&proof, &out)?;
    let decimal = BigUint::from_bytes_be(&expected).to_string();
    std::fs::write(out.join("commitment.txt"), format!("{decimal}\n"))?;
    println!("wrote {} (commitment {decimal})", out.display());
    Ok(())
}
