//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! The last Plonky2 layer: re-proves a final commitment proof with BN254 Poseidon Merkle trees
//! (`bn254.rs`) so the Groth16 wrapper (`wrapper/`, Go) can verify it in about 5.6M
//! constraints. Its public inputs are the commitment's eight 32-bit words, unchanged.
//! `export` writes the three JSON files the Go verifier reads.

use std::path::Path;

use anyhow::Result;
use plonky2::field::types::PrimeField64;
use plonky2::iop::witness::{PartialWitness, WitnessWrite};
use plonky2::plonk::circuit_data::{CircuitConfig, CircuitData};
use plonky2::plonk::proof::{ProofWithPublicInputs, ProofWithPublicInputsTarget};
use serde_json::{json, Value};

use crate::bn254::PoseidonBn254GoldilocksConfig;
use crate::circuit::{Proof, C, D};
use crate::gadgets::Builder;
use crate::state::F;

pub type WrapConfig = PoseidonBn254GoldilocksConfig;
pub type WrapProof = ProofWithPublicInputs<F, WrapConfig, D>;

pub struct WrapCircuit {
    pub data: CircuitData<F, WrapConfig, D>,
    inner: ProofWithPublicInputsTarget<D>,
}

impl WrapCircuit {
    pub fn build(inner: &CircuitData<F, C, D>) -> Self {
        let mut b = Builder::new(CircuitConfig::standard_recursion_config());
        let proof = b.add_virtual_proof_with_pis(&inner.common);
        let vd = b.constant_verifier_data(&inner.verifier_only);
        b.verify_proof::<C>(&proof, &vd, &inner.common);
        b.register_public_inputs(&proof.public_inputs[..8]);
        let data = b.build::<WrapConfig>();
        Self { data, inner: proof }
    }

    pub fn prove(&self, final_proof: &Proof) -> Result<WrapProof> {
        let mut pw = PartialWitness::new();
        pw.set_proof_with_pis_target(&self.inner, final_proof)?;
        self.data.prove(pw)
    }

    /// The field elements Plonky2 1.1's challenger absorbs first (`FriParams::observe`); the
    /// vendored Go verifier absorbs this list before the circuit digest.
    pub fn fri_params_transcript(&self) -> Vec<u64> {
        let p = &self.data.common.fri_params;
        let c = &p.config;
        let mut v = vec![c.rate_bits as u64, c.cap_height as u64, c.proof_of_work_bits as u64];
        v.extend(c.reduction_strategy.serialize::<F>().iter().map(|e| e.to_canonical_u64()));
        v.push(c.num_query_rounds as u64);
        v.push(p.hiding as u64);
        v.push(p.degree_bits as u64);
        v.extend(p.reduction_arity_bits.iter().map(|&x| x as u64));
        v
    }

    /// Write common_circuit_data.json, verifier_only_circuit_data.json and
    /// proof_with_public_inputs.json for the Go wrapper.
    pub fn export(&self, proof: &WrapProof, dir: &Path) -> Result<()> {
        std::fs::create_dir_all(dir)?;
        let mut common: Value = serde_json::to_value(&self.data.common)?;
        common["fri_params_transcript"] = json!(self.fri_params_transcript());
        std::fs::write(dir.join("common_circuit_data.json"), serde_json::to_string_pretty(&common)?)?;
        let vo = json!({
            "constants_sigmas_cap": self.data.verifier_only.constants_sigmas_cap.0.iter().map(|h| h.decimal()).collect::<Vec<_>>(),
            "circuit_digest": self.data.verifier_only.circuit_digest.decimal(),
        });
        std::fs::write(dir.join("verifier_only_circuit_data.json"), serde_json::to_string_pretty(&vo)?)?;
        std::fs::write(dir.join("proof_with_public_inputs.json"), serde_json::to_string(proof)?)?;
        Ok(())
    }
}
