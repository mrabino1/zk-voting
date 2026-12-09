//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! The whole batch pipeline with a fixed shape, so that one final circuit (and so one verifying
//! key on L1, `FriBatchVerifier`) covers every batch:
//!
//!   priority lane (one circuit of `priority_slots`)  ─┐
//!   ballot lane (`ballot_chunks` chunks of `ballot_slots`, folded pairwise) ─┴─ join
//!       → commitment circuit → Keccak last layer (`keccak_wrap.rs`, verified on L1)
//!
//! Unused slots and whole chunks are inactive and change nothing. `seal` applies the ops to
//! the native state (priority ops first, then ballots), proves every piece and returns the
//! last-layer proof with the commitment L1 will check. `forced` proves forced ballots for L1
//! (`forced.rs`) with a last layer of the same shape.

use std::time::Instant;

use anyhow::{ensure, Result};

use crate::circuit::{AggregationCircuit, ChunkCircuit, Proof};
use crate::commitment::{commitment_of, CommitmentCircuit};
use crate::priority::PriorityCircuit;
use crate::state::{
    ballot_op, batch_commitment, domain_of, priority_op, BallotWitness, Digest, OpsHash, PriorityWitness, OPS_START,
};
use crate::voter::VoterCircuit;
use crate::forced::ForcedBallotProver;
use crate::keccak_wrap::{KeccakWrapCircuit, L1Proof};

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Shape {
    pub priority_slots: usize,
    pub ballot_slots: usize,
    /// A power of two.
    pub ballot_chunks: usize,
}

impl Shape {
    pub const DEFAULT: Shape = Shape { priority_slots: 4, ballot_slots: 8, ballot_chunks: 4 };

    pub fn max_ballots(&self) -> usize {
        self.ballot_slots * self.ballot_chunks
    }
}

pub struct Pipeline {
    pub shape: Shape,
    pub voter: VoterCircuit,
    pub priority: PriorityCircuit,
    pub chunk: ChunkCircuit,
    /// One aggregation circuit per level of the ballot lane's tree.
    pub ballot_levels: Vec<AggregationCircuit>,
    pub join: AggregationCircuit,
    pub commitment: CommitmentCircuit,
    pub wrap: KeccakWrapCircuit,
    pub forced: ForcedBallotProver,
}

/// What a sealed batch proves, and the proof of it.
pub struct SealedBatch {
    pub prev_root: Digest,
    pub new_root: Digest,
    pub ops: OpsHash,
    pub commitment: [u8; 32],
    pub proof: L1Proof,
    pub seconds: f64,
}

impl Pipeline {
    pub fn build(shape: Shape, log: &dyn Fn(&str)) -> Self {
        assert!(shape.ballot_chunks.is_power_of_two());
        let t = Instant::now();
        let voter = VoterCircuit::build();
        let priority = PriorityCircuit::build(shape.priority_slots);
        let chunk = ChunkCircuit::build(shape.ballot_slots, &voter);
        let mut ballot_levels: Vec<AggregationCircuit> = Vec::new();
        let mut width = shape.ballot_chunks;
        while width > 1 {
            let inner = ballot_levels.last().map(|a| &a.data).unwrap_or(&chunk.data);
            ballot_levels.push(AggregationCircuit::build(inner));
            width /= 2;
        }
        let lane = ballot_levels.last().map(|a| &a.data).unwrap_or(&chunk.data);
        let join = AggregationCircuit::build_pair(&priority.data, lane);
        let commitment = CommitmentCircuit::build(&join.data);
        let wrap = KeccakWrapCircuit::build(&commitment.data);
        let forced = ForcedBallotProver::build(&voter);
        log(&format!("circuits built in {:.1?} (shape {shape:?})", t.elapsed()));
        Self { shape, voter, priority, chunk, ballot_levels, join, commitment, wrap, forced }
    }

    /// Prove a batch whose witnesses were produced, in order, by `State` from `prev_root`:
    /// `priority` first (at most `priority_slots`), then `ballots` (at most `max_ballots`).
    #[allow(clippy::too_many_arguments)]
    pub fn prove(
        &self,
        chain_id: u32,
        rollup: &[u8; 20],
        batch_number: u64,
        timestamp: u64,
        prev_root: Digest,
        new_root: Digest,
        priority: &[PriorityWitness],
        ballots: &[BallotWitness],
        log: &dyn Fn(&str),
    ) -> Result<SealedBatch> {
        ensure!(priority.len() <= self.shape.priority_slots, "too many priority ops for the batch shape");
        ensure!(ballots.len() <= self.shape.max_ballots(), "too many ballots for the batch shape");
        let t = Instant::now();
        let domain = domain_of(chain_id, rollup);

        // Priority lane.
        let lane_a = self.priority.prove(domain, prev_root, OPS_START, timestamp, priority)?;
        let mut root = crate::circuit::BatchClaim::of(&lane_a).new_root;
        let mut ops = priority.iter().fold(OPS_START, priority_op);
        ensure!(crate::circuit::BatchClaim::of(&lane_a).ops_out == ops, "priority ops chain mismatch");

        // Ballot lane: fixed number of chunks; empty ones change nothing.
        let mut proofs: Vec<Proof> = Vec::with_capacity(self.shape.ballot_chunks);
        for c in 0..self.shape.ballot_chunks {
            let start = (c * self.shape.ballot_slots).min(ballots.len());
            let end = ((c + 1) * self.shape.ballot_slots).min(ballots.len());
            let part = &ballots[start..end];
            let p = self.chunk.prove(domain, root, ops, timestamp, part)?;
            for w in part {
                ops = ballot_op(ops, w.election_id, &w.nullifier, crate::state::ballot_field(w), w.forced);
            }
            let claim = crate::circuit::BatchClaim::of(&p);
            ensure!(claim.ops_out == ops, "ballot ops chain mismatch in chunk {c}");
            root = claim.new_root;
            proofs.push(p);
        }
        ensure!(root == new_root, "the proven root differs from the native state");
        log(&format!("lanes proved in {:.1?} ({} priority ops, {} ballots)", t.elapsed(), priority.len(), ballots.len()));

        for level in &self.ballot_levels {
            proofs = proofs.chunks(2).map(|p| level.prove(&p[0], &p[1])).collect::<Result<_>>()?;
        }
        let lane_b = proofs.pop().expect("one ballot-lane proof");
        let joined = self.join.prove(&lane_a, &lane_b)?;
        let fin = self.commitment.prove(&joined, batch_number, chain_id, rollup)?;
        let commitment = commitment_of(&fin);
        ensure!(
            commitment == batch_commitment(prev_root, new_root, batch_number, timestamp, chain_id, rollup, ops),
            "commitment mismatch"
        );
        let proof = self.wrap.prove(&fin)?;
        let seconds = t.elapsed().as_secs_f64();
        log(&format!("batch {batch_number} proved in {seconds:.1} s"));
        Ok(SealedBatch { prev_root, new_root, ops, commitment, proof, seconds })
    }
}
