//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! The same proofs as Plonky2's, made faster.
//!
//! Two thirds of a proof's time is Poseidon, in the hash trees over the committed values, and
//! most of the rest evaluates constraints. Plonky2 does both one input at a time; this does as
//! many as the processor's vectors hold (eight with AVX-512, two in a browser).
//!
//! Nothing here is trusted: a mistake gives a proof that Plonky2's own verifier refuses, and
//! every proof is checked by it, or by another circuit, before it is used.

pub mod hash;
pub mod prove;
