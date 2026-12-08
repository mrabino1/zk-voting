//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! The batch's final circuit. It verifies a batch proof (the priority lane joined to the ballot
//! lane) and exposes the one value `ZkVotingRollup` gives its verifier:
//!
//!   commitment = sha256(prevRoot(32) newRoot(32) batchNumber(8) timestamp(8) chainId(8)
//!                       rollup(20) ops(32)) with the top three bits cleared
//!
//! as eight 32-bit public inputs (big-endian word order). It also checks that the batch's ops
//! chain starts at zero and that its domain is Poseidon(chain id, rollup), so a proof for one
//! deployment cannot settle on another. `state::batch_commitment` computes the same bytes.

use anyhow::Result;
use plonky2::field::types::{Field, PrimeField64};
use plonky2::iop::target::Target;
use plonky2::iop::witness::{PartialWitness, WitnessWrite};
use plonky2::plonk::circuit_data::{CircuitConfig, CircuitData};
use plonky2::plonk::proof::ProofWithPublicInputsTarget;

use crate::circuit::{Proof, C, D};
use crate::gadgets::*;
use crate::sha256 as sha;
use crate::state::F;

pub struct CommitmentCircuit {
    pub data: CircuitData<F, C, D>,
    batch: ProofWithPublicInputsTarget<D>,
    batch_number: [Target; 2],
    chain_id: Target,
    rollup: [Target; 5],
}

impl CommitmentCircuit {
    pub fn build(inner: &CircuitData<F, C, D>) -> Self {
        let mut b = Builder::new(CircuitConfig::standard_recursion_config());
        let batch = b.add_virtual_proof_with_pis(&inner.common);
        let vd = b.constant_verifier_data(&inner.verifier_only);
        b.verify_proof::<C>(&batch, &vd, &inner.common);
        let pi = batch.public_inputs.clone();

        let batch_number: [Target; 2] = std::array::from_fn(|_| b.add_virtual_target());
        let chain_id = b.add_virtual_target();
        let rollup: [Target; 5] = std::array::from_fn(|_| b.add_virtual_target());

        // The ops chain starts at zero, and the domain is this deployment's.
        let zero = b.zero();
        for &w in &pi[8..16] {
            b.connect(w, zero);
        }
        let mut dwords = vec![chain_id];
        dwords.extend_from_slice(&rollup);
        let domain = hash_targets(&mut b, dwords);
        b.connect_hashes(domain, hash_slice(&pi, 25));

        let mut msg = Vec::with_capacity(140 * 8);
        for &e in &pi[0..8] {
            msg.extend(sha::element_bits(&mut b, e));
        }
        msg.extend(sha::be_bits(&mut b, batch_number[0], 32));
        msg.extend(sha::be_bits(&mut b, batch_number[1], 32));
        msg.extend(sha::falses(&mut b, 32));
        msg.extend(sha::be_bits(&mut b, pi[24], 32));
        msg.extend(sha::falses(&mut b, 32));
        msg.extend(sha::be_bits(&mut b, chain_id, 32));
        for &l in &rollup {
            msg.extend(sha::be_bits(&mut b, l, 32));
        }
        for &w in &pi[16..24] {
            msg.extend(sha::be_bits(&mut b, w, 32));
        }
        let digest = sha::sha256(&mut b, &msg);
        let mut words = sha::digest_words(&mut b, &digest);
        // Clear the top three bits: L1 takes a 253-bit commitment (`FriBatchVerifier`).
        words[0] = b.le_sum(digest[0][..29].iter());
        b.register_public_inputs(&words);
        let data = b.build::<C>();
        Self { data, batch, batch_number, chain_id, rollup }
    }

    pub fn prove(&self, batch: &Proof, batch_number: u64, chain_id: u32, rollup: &[u8; 20]) -> Result<Proof> {
        let mut pw = PartialWitness::new();
        pw.set_proof_with_pis_target(&self.batch, batch)?;
        pw.set_target(self.batch_number[0], F::from_canonical_u64(batch_number >> 32))?;
        pw.set_target(self.batch_number[1], F::from_canonical_u64(batch_number & 0xffff_ffff))?;
        pw.set_target(self.chain_id, F::from_canonical_u32(chain_id))?;
        for (i, t) in self.rollup.iter().enumerate() {
            let limb = u32::from_be_bytes(rollup[4 * i..4 * i + 4].try_into().unwrap());
            pw.set_target(*t, F::from_canonical_u32(limb))?;
        }
        self.data.prove(pw)
    }
}

/// The commitment a final proof exposes, as L1's 32 bytes.
pub fn commitment_of(proof: &Proof) -> [u8; 32] {
    let mut out = [0u8; 32];
    for (i, w) in proof.public_inputs.iter().take(8).enumerate() {
        out[4 * i..4 * i + 4].copy_from_slice(&(w.to_canonical_u64() as u32).to_be_bytes());
    }
    out
}
