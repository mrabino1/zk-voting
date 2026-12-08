//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! cargo run --release --bin l1_fixture [-- <out dir>]
//!
//! Proves two one-op batches (CREATE_ELECTION) through the commitment circuit and the Keccak
//! last layer (`keccak_wrap.rs`), and writes what `FriBatchVerifier`'s tests read:
//! `proof<n>.bin`, `commitment<n>.txt` (decimal) and `trace<n>.json` (the verifier's
//! intermediate values) for n = 1, 2. It also regenerates
//! `smart-contracts/src/verifiers/fri/FriBatchVerifierConstants.sol`, the circuit's verifying key.

use std::path::PathBuf;
use std::time::Instant;

use num::bigint::BigUint;
use zk_voting_prover::commitment::{commitment_of, CommitmentCircuit};
use zk_voting_prover::ecgfp5::generator;
use zk_voting_prover::keccak_wrap::KeccakWrapCircuit;
use zk_voting_prover::priority::PriorityCircuit;
use zk_voting_prover::state::{batch_commitment, domain_of, priority_op, State, OPS_START};

fn main() -> anyhow::Result<()> {
    let out = PathBuf::from(
        std::env::args()
            .nth(1)
            .unwrap_or_else(|| "../../smart-contracts/test/fixtures/l1".into()),
    );
    let (chain, rollup) = (11_155_111u32, [0xab; 20]);
    let domain = domain_of(chain, &rollup);
    let priority = PriorityCircuit::build(1);
    let fin = CommitmentCircuit::build(&priority.data);
    let wrap = KeccakWrapCircuit::build(&fin.data);
    std::fs::create_dir_all(&out)?;

    // (election id, timestamp, batch number, election key scalar)
    for (i, (election, ts, batch_number, key)) in [(1u32, 100u64, 7u64, 31_337u32), (2, 250, 8, 4_242)]
        .into_iter()
        .enumerate()
    {
        let mut s = State::new();
        let prev = s.root();
        let op = s.create(election, [9; 32], generator().mul(&BigUint::from(key)), 3, 50, 500)?;
        let lane = priority.prove(domain, prev, OPS_START, ts, &[op.clone()])?;
        let fin_proof = fin.prove(&lane, batch_number, chain, &rollup)?;
        let expected = batch_commitment(
            prev,
            s.root(),
            batch_number,
            ts,
            chain,
            &rollup,
            priority_op(OPS_START, &op),
        );
        assert_eq!(commitment_of(&fin_proof), expected);

        let t = Instant::now();
        let proof = wrap.prove(&fin_proof)?;
        wrap.data.verify(proof.clone())?;
        println!(
            "Keccak last layer: 2^{} rows, proved in {:.2?}",
            wrap.data.common.degree_bits(),
            t.elapsed()
        );

        let bytes = wrap.encode(&proof)?;
        let n = i + 1;
        std::fs::write(out.join(format!("proof{n}.bin")), &bytes)?;
        std::fs::write(
            out.join(format!("commitment{n}.txt")),
            format!("{}\n", BigUint::from_bytes_be(&expected)),
        )?;
        std::fs::write(
            out.join(format!("trace{n}.json")),
            serde_json::to_string_pretty(&wrap.trace(&proof)?)? + "\n",
        )?;
        println!("wrote proof{n}.bin ({} bytes)", bytes.len());
    }
    let sol = PathBuf::from("../../smart-contracts/src/verifiers/fri/FriBatchVerifierConstants.sol");
    std::fs::write(&sol, wrap.solidity_constants()?)?;
    println!("wrote {} and {}", out.display(), sol.display());
    Ok(())
}
