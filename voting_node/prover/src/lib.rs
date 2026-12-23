//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! The proofs of the v2 rollup (docs/proposals/ROLLUP-V2.md).

#![feature(portable_simd)]

pub mod aggregate;
pub mod config;
pub mod curve;
pub mod ecgfp5;
pub mod fast;
pub mod forced;
pub mod gadgets;
pub mod gates;
pub mod guardian;
pub mod last;
#[cfg(not(target_arch = "wasm32"))]
pub mod pipeline;
pub mod sample;
#[cfg(not(target_arch = "wasm32"))]
pub mod service;
pub mod sha;
pub mod state;
pub mod steps;
pub mod tally;
pub mod voter;
pub mod wire;
