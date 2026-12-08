//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! cargo run --release --bin l1_probe [-- <out.json>]
//!
//! Measures what a direct (hash-only) L1 verifier would have to check. It proves a one-op batch
//! through the commitment circuit, as `wrap_fixture` does, then re-proves the commitment proof in
//! a last layer whose Merkle trees and transcript use Keccak-256 (the EVM's native hash) instead
//! of the BN254 Poseidon of `wrap.rs`. For each FRI setting it reports the proof size, the prover
//! time, and how much hashing and field arithmetic a verifier does, so the Solidity gas probes in
//! `smart-contracts/test/gas/` can turn those counts into gas. See
//! `docs/proposals/L1-PROOF-VERIFICATION.md`.

use std::time::Instant;

use num::bigint::BigUint;
use plonky2::field::extension::quadratic::QuadraticExtension;
use plonky2::field::goldilocks_field::GoldilocksField;
use plonky2::fri::reduction_strategies::FriReductionStrategy;
use plonky2::fri::FriConfig;
use plonky2::hash::keccak::KeccakHash;
use plonky2::hash::poseidon::PoseidonHash;
use plonky2::iop::witness::{PartialWitness, WitnessWrite};
use plonky2::plonk::circuit_data::{CircuitConfig, CircuitData};
use plonky2::plonk::config::{GenericConfig, KeccakGoldilocksConfig};
use plonky2::plonk::proof::ProofWithPublicInputs;
use serde_json::json;
use zk_voting_prover::circuit::{C, D};
use zk_voting_prover::commitment::{commitment_of, CommitmentCircuit};
use zk_voting_prover::ecgfp5::generator;
use zk_voting_prover::gadgets::Builder;
use zk_voting_prover::priority::PriorityCircuit;
use zk_voting_prover::state::{batch_commitment, domain_of, priority_op, State, F, OPS_START};

/// Full 32-byte Keccak-256 digests. Plonky2's own `KeccakGoldilocksConfig` truncates to 25 bytes
/// (200 bits), which leaves about 100 bits of classical collision resistance and less against a
/// quantum collision search; 32 bytes keeps 128.
#[derive(Debug, Copy, Clone, Default, Eq, PartialEq)]
pub struct Keccak32GoldilocksConfig;
impl GenericConfig<2> for Keccak32GoldilocksConfig {
    type F = GoldilocksField;
    type FE = QuadraticExtension<GoldilocksField>;
    type Hasher = KeccakHash<32>;
    type InnerHasher = PoseidonHash;
}

struct Setting {
    name: &'static str,
    rate_bits: usize,
    queries: usize,
    pow_bits: u32,
}

fn config(s: &Setting) -> CircuitConfig {
    let mut c = CircuitConfig::standard_recursion_config();
    c.security_bits = (s.rate_bits * s.queries + s.pow_bits as usize).min(128);
    c.fri_config = FriConfig {
        rate_bits: s.rate_bits,
        cap_height: 4,
        proof_of_work_bits: s.pow_bits,
        reduction_strategy: FriReductionStrategy::ConstantArityBits(4, 5),
        num_query_rounds: s.queries,
    };
    c
}

fn probe<O: GenericConfig<D, F = F>>(
    s: &Setting,
    digest_bytes: usize,
    inner: &CircuitData<F, C, D>,
    inner_proof: &ProofWithPublicInputs<F, C, D>,
) -> anyhow::Result<serde_json::Value> {
    let mut b = Builder::new(config(s));
    let pt = b.add_virtual_proof_with_pis(&inner.common);
    let vd = b.constant_verifier_data(&inner.verifier_only);
    b.verify_proof::<C>(&pt, &vd, &inner.common);
    b.register_public_inputs(&pt.public_inputs[..8]);
    let data = b.build::<O>();

    let t = Instant::now();
    let mut pw = PartialWitness::new();
    pw.set_proof_with_pis_target(&pt, inner_proof)?;
    let proof = data.prove(pw)?;
    let prove_ms = t.elapsed().as_millis();
    data.verify(proof.clone())?;

    let raw = proof.to_bytes();
    let bytes = raw.len();
    let nonzero = raw.iter().filter(|&&x| x != 0).count();
    let compressed = proof
        .clone()
        .compress(&data.verifier_only.circuit_digest, &data.common)?
        .to_bytes()
        .len();

    // What a verifier hashes and combines, per the uncompressed proof.
    let (mut leaf_hashes, mut leaf_bytes, mut compressions, mut opened, mut interp) = (0, 0, 0, 0, 0usize);
    for q in &proof.proof.opening_proof.query_round_proofs {
        for (leaf, path) in &q.initial_trees_proof.evals_proofs {
            leaf_hashes += 1;
            leaf_bytes += leaf.len() * 8;
            compressions += path.siblings.len();
            opened += leaf.len();
        }
        for step in &q.steps {
            leaf_hashes += 1;
            leaf_bytes += step.evals.len() * 16;
            compressions += step.merkle_proof.siblings.len();
            interp += step.evals.len() * step.evals.len();
        }
    }
    let p = &data.common.fri_params;
    let out = json!({
        "setting": s.name,
        "digest_bytes": digest_bytes,
        "rate_bits": s.rate_bits,
        "queries": s.queries,
        "pow_bits": s.pow_bits,
        "conjectured_bits": s.rate_bits * s.queries + s.pow_bits as usize,
        "johnson_bits": s.rate_bits * s.queries / 2 + s.pow_bits as usize,
        "degree_bits": data.common.degree_bits(),
        "reduction_arity_bits": p.reduction_arity_bits,
        "final_poly_len": proof.proof.opening_proof.final_poly.len(),
        "gates": data.common.gates.len(),
        "num_gate_constraints": data.common.num_gate_constraints,
        "proof_bytes": bytes,
        "proof_nonzero_bytes": nonzero,
        "compressed_proof_bytes": compressed,
        "prove_ms": prove_ms,
        "verifier": {
            "leaf_hashes": leaf_hashes,
            "leaf_bytes": leaf_bytes,
            "merkle_compressions": compressions,
            "opened_base_elements": opened,
            "interpolation_ext_ops": interp,
        },
    });
    println!("{out}");
    Ok(out)
}

fn main() -> anyhow::Result<()> {
    let (chain, rollup, ts, batch_number) = (11_155_111u32, [0xab; 20], 100u64, 7u64);
    let domain = domain_of(chain, &rollup);
    let mut s = State::new();
    let prev = s.root();
    let op = s.create(1, [9; 32], generator().mul(&BigUint::from(31_337u32)), 3, 50, 500)?;
    let priority = PriorityCircuit::build(1);
    let lane = priority.prove(domain, prev, OPS_START, ts, &[op.clone()])?;
    let fin = CommitmentCircuit::build(&priority.data);
    let fin_proof = fin.prove(&lane, batch_number, chain, &rollup)?;
    let expected = batch_commitment(prev, s.root(), batch_number, ts, chain, &rollup, priority_op(OPS_START, &op));
    assert_eq!(commitment_of(&fin_proof), expected);

    let settings = [
        // Plonky2's default recursion setting, 25-byte Keccak: about 100 conjectured bits.
        Setting { name: "default-100", rate_bits: 3, queries: 28, pow_bits: 16 },
        // 128 conjectured bits at three rates.
        Setting { name: "conj128-r3", rate_bits: 3, queries: 38, pow_bits: 16 },
        Setting { name: "conj128-r6", rate_bits: 6, queries: 19, pow_bits: 16 },
        Setting { name: "conj128-r8", rate_bits: 8, queries: 14, pow_bits: 16 },
        // About 128 bits under the Johnson bound (half a bit per rate bit per query).
        Setting { name: "johnson128-r8", rate_bits: 8, queries: 28, pow_bits: 16 },
    ];
    let mut rows = vec![probe::<KeccakGoldilocksConfig>(&settings[0], 25, &fin.data, &fin_proof)?];
    for st in &settings[1..] {
        rows.push(probe::<Keccak32GoldilocksConfig>(st, 32, &fin.data, &fin_proof)?);
    }
    if let Some(path) = std::env::args().nth(1) {
        std::fs::write(&path, serde_json::to_string_pretty(&rows)? + "\n")?;
        println!("wrote {path}");
    }
    Ok(())
}
