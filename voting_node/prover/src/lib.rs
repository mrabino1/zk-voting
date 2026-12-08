//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Plonky2 batch validity prover for the ZK-Voting rollup, in the Lighter pattern:
//! fixed-size chunk circuits prove ballot state transitions, and aggregation circuits fold
//! chunk proofs pairwise by recursion. Hybrid state: Goldilocks Poseidon trees, while ballot
//! ciphertexts and tallies stay on Baby Jubjub (not handled in this circuit yet; see README).

pub mod bn254;
mod bn254_constants;
pub mod circuit;
pub mod commitment;
pub mod ecgfp5;
pub mod ecgfp5_gadget;
pub mod gadgets;
pub mod keccak_wrap;
pub mod pipeline;
pub mod priority;
pub mod service;
pub mod sha256;
pub mod state;
pub mod voter;
pub mod wrap;
