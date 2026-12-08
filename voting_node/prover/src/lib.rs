//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Plonky2 batch validity prover for the ZK-Voting rollup, in the Lighter pattern:
//! fixed-size chunk circuits prove ballot state transitions, and aggregation circuits fold
//! chunk proofs pairwise by recursion. All Goldilocks: Poseidon state trees and ecGFp5 ballots.
//! L1 verifies the last layer (`keccak_wrap.rs`) directly with FRI; nothing uses BN254, which
//! is insecure (docs/audit/2026-12-06-bn254-advisory.md).

pub mod circuit;
pub mod commitment;
pub mod ecgfp5;
pub mod ecgfp5_gadget;
pub mod forced;
pub mod gadgets;
pub mod keccak_wrap;
pub mod pipeline;
pub mod priority;
pub mod service;
pub mod sha256;
pub mod state;
pub mod voter;
