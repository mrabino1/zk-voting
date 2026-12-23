//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! The proof system's types and its security settings, for every layer in one place.
//!
//! Three things can fail in a Plonky2 proof (docs/proposals/ROLLUP-V2.md, "How secure"):
//!
//! - **The queries of FRI.** One query catches a false proof with a chance that depends on the
//!   rate: `rate_bits` bits against every attack known, half of that proven (Johnson bound).
//!   Grinding adds `POW_BITS`.
//! - **The permutation argument** (that connected wires are equal): one challenge gives
//!   64 - log2(rows x routed wires) bits. Plonky2's default of two gives about 81 bits for our
//!   largest circuits; every layer here uses three (`CHALLENGES`), which gives over 115.
//! - **The hashes**: 256-bit outputs, 128 bits against collisions.

use plonky2::field::goldilocks_field::GoldilocksField;
use plonky2::fri::reduction_strategies::FriReductionStrategy;
use plonky2::fri::FriConfig;
use plonky2::hash::hash_types::HashOut;
use plonky2::plonk::circuit_builder::CircuitBuilder;
use plonky2::plonk::circuit_data::{CircuitConfig, CircuitData};
use plonky2::plonk::config::PoseidonGoldilocksConfig;
use plonky2::plonk::proof::ProofWithPublicInputs;

use crate::gates::poseidon::{NarrowConfig, NarrowPoseidon};

pub const D: usize = 2;
pub type F = GoldilocksField;
pub type C = PoseidonGoldilocksConfig;
/// Poseidon; narrow circuits compute it in two rows.
pub type H = NarrowPoseidon;
pub type Digest = HashOut<F>;
pub type Builder = CircuitBuilder<F, D>;
pub type Circuit = CircuitData<F, C, D>;
pub type Proof = ProofWithPublicInputs<F, C, D>;
/// Ballot proofs come from a narrow circuit.
pub type VoterConfig = NarrowConfig;
pub type VoterProof = ProofWithPublicInputs<F, VoterConfig, D>;

pub const CHALLENGES: usize = 3;
pub const POW_BITS: u32 = 16;

/// FRI at rate 2^-rate_bits with `queries` queries.
pub fn config(rate_bits: usize, queries: usize, arity: FriReductionStrategy) -> CircuitConfig {
    CircuitConfig {
        num_challenges: CHALLENGES,
        fri_config: FriConfig {
            rate_bits,
            cap_height: 4,
            proof_of_work_bits: POW_BITS,
            reduction_strategy: arity,
            num_query_rounds: queries,
        },
        ..CircuitConfig::standard_recursion_config()
    }
}
