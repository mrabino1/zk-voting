//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! The last Plonky2 layer, verified directly on L1 by `FriVerifier.sol` (`FriBatchVerifier` for
//! batches, `FriForcedBallotVerifier` for forced ballots, `forced.rs`;
//! docs/proposals/L1-PROOF-VERIFICATION.md, option A). It re-proves a final proof (the batch's
//! commitment proof, or a forced ballot's claim proof) with Keccak-256 Merkle trees and transcript, the EVM's native hash, so L1
//! checks FRI itself: hashes only, no trusted setup, no pairing curve (BN254 is insecure, see
//! docs/audit/2026-12-06-bn254-advisory.md).
//!
//! FRI setting `johnson128-r8`: rate 1/256, 28 queries, 16 bits of grinding, which is 128 bits
//! under the Johnson bound without FRI's proximity-gap conjecture. Its public inputs are the
//! inner proof's first eight (a 253-bit value as 32-bit words), unchanged.
//!
//! `encode` writes the proof in the flat layout `FriVerifier` reads; `solidity_constants` gives
//! the verifying keys the contracts are generated with (`bin/l1_fixture.rs`).

use anyhow::{ensure, Result};
use plonky2::field::extension::quadratic::QuadraticExtension;
use plonky2::field::extension::FieldExtension;
use plonky2::field::goldilocks_field::GoldilocksField;
use plonky2::field::types::Field;
use plonky2::field::types::PrimeField64;
use plonky2::fri::reduction_strategies::FriReductionStrategy;
use plonky2::fri::FriConfig;
use plonky2::hash::keccak::KeccakHash;
use plonky2::hash::poseidon::PoseidonHash;
use plonky2::hash::poseidon::ALL_ROUND_CONSTANTS;
use plonky2::iop::witness::{PartialWitness, WitnessWrite};
use plonky2::plonk::circuit_data::{CircuitConfig, CircuitData};
use plonky2::plonk::config::GenericConfig;
use plonky2::plonk::proof::{ProofWithPublicInputs, ProofWithPublicInputsTarget};
use plonky2::plonk::vars::EvaluationVars;
use serde_json::{json, Value};

use crate::circuit::{Proof, C, D};
use crate::gadgets::Builder;
use crate::state::F;

/// Full 32-byte Keccak-256 digests. Plonky2's own `KeccakGoldilocksConfig` truncates to 25 bytes
/// (200 bits), which leaves about 100 bits of classical collision resistance; 32 bytes keeps 128.
#[derive(Debug, Copy, Clone, Default, Eq, PartialEq)]
pub struct Keccak32GoldilocksConfig;
impl GenericConfig<2> for Keccak32GoldilocksConfig {
    type F = GoldilocksField;
    type FE = QuadraticExtension<GoldilocksField>;
    type Hasher = KeccakHash<32>;
    type InnerHasher = PoseidonHash;
}

pub type L1Config = Keccak32GoldilocksConfig;
pub type L1Proof = ProofWithPublicInputs<F, L1Config, D>;

type FE = QuadraticExtension<F>;

/// The last layer's size; `FriBatchVerifier`'s proof layout depends on it.
pub const DEGREE_BITS: usize = 13;
pub const RATE_BITS: usize = 8;
pub const QUERIES: usize = 28;
pub const POW_BITS: u32 = 16;
pub const CAP_HEIGHT: usize = 4;
/// The encoded proof's length; `FriBatchVerifier.PROOF_LENGTH` must match.
pub const PROOF_BYTES: usize = 159_528;

/// `johnson128-r8`: 8 · 28 / 2 + 16 = 128 bits under the Johnson bound.
pub fn l1_config() -> CircuitConfig {
    let mut c = CircuitConfig::standard_recursion_config();
    c.security_bits = 128;
    c.fri_config = FriConfig {
        rate_bits: RATE_BITS,
        cap_height: CAP_HEIGHT,
        proof_of_work_bits: POW_BITS,
        reduction_strategy: FriReductionStrategy::ConstantArityBits(4, 5),
        num_query_rounds: QUERIES,
    };
    c
}

pub struct KeccakWrapCircuit {
    pub data: CircuitData<F, L1Config, D>,
    inner: ProofWithPublicInputsTarget<D>,
}

impl KeccakWrapCircuit {
    pub fn build(inner: &CircuitData<F, C, D>) -> Self {
        let mut b = Builder::new(l1_config());
        let proof = b.add_virtual_proof_with_pis(&inner.common);
        let vd = b.constant_verifier_data(&inner.verifier_only);
        b.verify_proof::<C>(&proof, &vd, &inner.common);
        b.register_public_inputs(&proof.public_inputs[..8]);
        let data = b.build::<L1Config>();
        Self { data, inner: proof }
    }

    pub fn prove(&self, final_proof: &Proof) -> Result<L1Proof> {
        let mut pw = PartialWitness::new();
        pw.set_proof_with_pis_target(&self.inner, final_proof)?;
        self.data.prove(pw)
    }

    /// The proof in `FriBatchVerifier`'s layout: a sequence of little-endian `uint64` words, each
    /// field element one word, each Keccak digest its 32 bytes. Public inputs are not
    /// included: the contract derives them from the commitment.
    ///
    ///   wires_cap, zs_partial_products_cap, quotient_cap            (3 · 2^cap_height digests)
    ///   openings: constants, sigmas, wires, zs, partial_products,
    ///             quotient, zs_next                                  (extension elements, 2 words)
    ///   commit_phase_caps                                            (rounds · 2^cap_height digests)
    ///   per query: for each of the 4 initial trees, leaf then path;
    ///              for each FRI step, the coset's evals then path
    ///   final_poly coefficients, pow_witness
    pub fn encode(&self, proof: &L1Proof) -> Result<Vec<u8>> {
        let p = &proof.proof;
        let mut w = Words::default();
        for cap in [&p.wires_cap, &p.plonk_zs_partial_products_cap, &p.quotient_polys_cap] {
            for h in &cap.0 {
                w.digest(&h.0);
            }
        }
        let o = &p.openings;
        ensure!(o.lookup_zs.is_empty(), "lookups are not supported");
        for v in [
            &o.constants,
            &o.plonk_sigmas,
            &o.wires,
            &o.plonk_zs,
            &o.partial_products,
            &o.quotient_polys,
            &o.plonk_zs_next,
        ] {
            for e in v.iter() {
                w.ext(e);
            }
        }
        let fri = &p.opening_proof;
        for cap in &fri.commit_phase_merkle_caps {
            for h in &cap.0 {
                w.digest(&h.0);
            }
        }
        for q in &fri.query_round_proofs {
            for (leaf, path) in &q.initial_trees_proof.evals_proofs {
                for e in leaf {
                    w.base(e);
                }
                for h in &path.siblings {
                    w.digest(&h.0);
                }
            }
            for step in &q.steps {
                for e in &step.evals {
                    w.ext(e);
                }
                for h in &step.merkle_proof.siblings {
                    w.digest(&h.0);
                }
            }
        }
        for e in &fri.final_poly.coeffs {
            w.ext(e);
        }
        w.base(&fri.pow_witness);
        ensure!(
            w.0.len() == PROOF_BYTES,
            "encoded proof is {} bytes, FriBatchVerifier expects {PROOF_BYTES}",
            w.0.len()
        );
        Ok(w.0)
    }

    /// The verifier's intermediate values for `proof`, for debugging and for the contract's
    /// step-by-step tests: public-input hash, every Fiat-Shamir challenge, and the gate
    /// constraints summed at zeta.
    pub fn trace(&self, proof: &L1Proof) -> Result<Value> {
        let common = &self.data.common;
        let pi_hash = proof.get_public_inputs_hash();
        let ch = proof.get_challenges(pi_hash, &self.data.verifier_only.circuit_digest, common)?;
        let o = &proof.proof.openings;
        let vars = EvaluationVars {
            local_constants: &o.constants,
            local_wires: &o.wires,
            public_inputs_hash: &pi_hash,
        };
        let sel = serde_json::to_value(common)?["selectors_info"].clone();
        let mut constraints = vec![FE::ZERO; common.num_gate_constraints];
        for (i, gate) in common.gates.iter().enumerate() {
            let s = sel["selector_indices"][i].as_u64().unwrap() as usize;
            let g = &sel["groups"][s];
            let range = g["start"].as_u64().unwrap() as usize..g["end"].as_u64().unwrap() as usize;
            let n = sel["groups"].as_array().unwrap().len();
            for (j, c) in gate.0.eval_filtered(vars, i, s, range, n, 0).into_iter().enumerate() {
                constraints[j] += c;
            }
        }
        let f = |e: &F| json!(e.to_canonical_u64().to_string());
        let fe = |e: &FE| {
            json!(<FE as FieldExtension<2>>::to_basefield_array(e)
                .iter()
                .map(f)
                .collect::<Vec<_>>())
        };
        let fc = &ch.fri_challenges;
        Ok(json!({
            "public_inputs": proof.public_inputs.iter().map(f).collect::<Vec<_>>(),
            "public_inputs_hash": pi_hash.elements.iter().map(f).collect::<Vec<_>>(),
            "betas": ch.plonk_betas.iter().map(f).collect::<Vec<_>>(),
            "gammas": ch.plonk_gammas.iter().map(f).collect::<Vec<_>>(),
            "alphas": ch.plonk_alphas.iter().map(f).collect::<Vec<_>>(),
            "zeta": fe(&ch.plonk_zeta),
            "fri_alpha": fe(&fc.fri_alpha),
            "fri_betas": fc.fri_betas.iter().map(fe).collect::<Vec<_>>(),
            "fri_pow_response": f(&fc.fri_pow_response),
            "fri_query_indices": fc.fri_query_indices.iter().map(|i| i.to_string()).collect::<Vec<_>>(),
            "gate_constraints": constraints.iter().map(fe).collect::<Vec<_>>(),
        }))
    }

    /// Checks the last layer has the shape `FriBatchVerifier` is written for.
    pub fn check_shape(&self) -> Result<()> {
        let common = &self.data.common;
        ensure!(
            common.degree_bits() == DEGREE_BITS,
            "last layer is 2^{} rows, the contract expects 2^{DEGREE_BITS}",
            common.degree_bits()
        );
        ensure!(
            common.num_gate_constraints == 123 && common.gates.len() == 13,
            "gate set changed"
        );
        ensure!(common.k_is.len() == 80, "routed wire count changed");
        ensure!(common.num_public_inputs == 8, "public input count changed");
        Ok(())
    }

    /// Writes the encoded proof to `dir/proof.bin` (what `ZkVotingRollup.verifyBatch` takes).
    pub fn export(&self, proof: &L1Proof, dir: &std::path::Path) -> Result<Vec<u8>> {
        let bytes = self.encode(proof)?;
        std::fs::create_dir_all(dir)?;
        std::fs::write(dir.join("proof.bin"), &bytes)?;
        Ok(bytes)
    }
}

/// `FriBatchVerifierConstants.sol`: the verifying keys (circuit digest and constants/sigmas
/// Merkle cap) of the batch and forced-ballot last layers, and the field constants the
/// contracts need. The two layers must have the same shape: one Solidity verifier serves both.
pub fn solidity_constants(batch: &KeccakWrapCircuit, forced: &KeccakWrapCircuit) -> Result<String> {
    batch.check_shape()?;
    forced.check_shape()?;
    ensure!(
        batch.data.common == forced.data.common,
        "the batch and forced-ballot last layers differ in shape"
    );
    let common = &batch.data.common;
    let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
    let words = |v: &mut dyn Iterator<Item = u64>| v.map(|x| format!("{x:016x}")).collect::<String>();
    let mut out = String::new();
    out += "// SPDX-License-Identifier: AGPL-3.0-or-later\npragma solidity 0.8.24;\n\n";
    out += "// NOT FOR PROFIT — civic public good, not a commercial product.\n\n";
    out += "// GENERATED by `cargo run --release --bin l1_fixture` (voting_node/prover/src/keccak_wrap.rs).\n";
    out += "// Do not edit: regenerate when a last-layer circuit changes.\n\n";
    out += "/// @notice The Keccak last layers' verifying keys and the Plonky2 constants `FriVerifier` uses.\n";
    out += "library FriBatchVerifierConstants {\n";
    for (name, what, w) in [
        ("BATCH", "batch (`pipeline.rs`, default shape)", batch),
        ("FORCED", "forced-ballot (`forced.rs`)", forced),
    ] {
        let vo = &w.data.verifier_only;
        out += &format!("    /// @dev The {what} last layer's circuit digest.\n");
        // As `forge fmt` writes it: one line if it fits in 120 columns.
        let line = format!("    bytes32 internal constant {name}_CIRCUIT_DIGEST = 0x{};", hex(&vo.circuit_digest.0));
        out += &if line.len() <= 120 {
            line + "\n"
        } else {
            format!("    bytes32 internal constant {name}_CIRCUIT_DIGEST =\n        0x{};\n", hex(&vo.circuit_digest.0))
        };
        out += "    /// @dev Its constants/sigmas Merkle cap: 16 digests of 32 bytes.\n";
        out += &format!(
            "    bytes internal constant {name}_SIGMAS_CAP =\n        hex\"{}\";\n",
            vo.constants_sigmas_cap.0.iter().map(|h| hex(&h.0)).collect::<String>()
        );
    }
    out += "    /// @dev Plonky2's coset shifts k_i for the 80 routed wires, big-endian uint64 each.\n";
    out += &format!(
        "    bytes internal constant K_IS =\n        hex\"{}\";\n",
        words(&mut common.k_is.iter().map(|k| k.to_canonical_u64()))
    );
    out += "    /// @dev Goldilocks Poseidon round constants (30 rounds x 12), big-endian uint64 each.\n";
    out += &format!(
        "    bytes internal constant POSEIDON_RC =\n        hex\"{}\";\n",
        words(&mut ALL_ROUND_CONSTANTS.iter().copied())
    );
    out += "}\n";
    Ok(out)
}

#[derive(Default)]
struct Words(Vec<u8>);
impl Words {
    fn base(&mut self, e: &F) {
        self.0.extend_from_slice(&e.to_canonical_u64().to_le_bytes());
    }
    fn ext(&mut self, e: &QuadraticExtension<F>) {
        for c in <QuadraticExtension<F> as FieldExtension<2>>::to_basefield_array(e) {
            self.base(&c);
        }
    }
    fn digest(&mut self, d: &[u8; 32]) {
        self.0.extend_from_slice(d);
    }
}
