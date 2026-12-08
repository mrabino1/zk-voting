//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Forced ballots (docs/proposals/ROLLUP-V2.md §5, L1-PROOF-VERIFICATION.md §4): a voter whose
//! ballot the operator ignores submits it to L1 with a proof that L1 checks before queueing it,
//! so only valid ballots reach the queue. The proof is the voter proof, re-proved by
//! `ForcedBallotCircuit` to expose one value of the same form as the batch commitment:
//!
//!   claim = sha256(chainId(8) rollup(20) electionId(4) eligibleRoot(32) nullifier(32)
//!                  commitment(32) electionKey(32)) with the top three bits cleared
//!
//! as eight 32-bit public inputs, then wrapped in the same Keccak last layer as a batch
//! (`keccak_wrap.rs`). The two last layers have the same shape, so `FriForcedBallotVerifier`
//! is `FriBatchVerifier`'s code with another verifying key. The circuit checks that the voter
//! proof's domain is Poseidon(chain id, rollup), so L1 rebuilds the claim from
//! `block.chainid` and its own address and needs no Goldilocks Poseidon. `forced_claim`
//! computes the same bytes natively.

use anyhow::Result;
use plonky2::field::types::{Field, PrimeField64};
use plonky2::iop::target::Target;
use plonky2::iop::witness::{PartialWitness, WitnessWrite};
use plonky2::plonk::circuit_data::{CircuitConfig, CircuitData};
use plonky2::plonk::proof::ProofWithPublicInputsTarget;

use crate::circuit::{Proof, C, D};
use crate::gadgets::*;
use crate::keccak_wrap::{KeccakWrapCircuit, L1Proof};
use crate::sha256 as sha;
use crate::state::{digest_bytes, sha256, F};
use crate::voter::{VoterCircuit, VoterClaim};

pub struct ForcedBallotCircuit {
    pub data: CircuitData<F, C, D>,
    voter: ProofWithPublicInputsTarget<D>,
    chain_id: Target,
    rollup: [Target; 5],
}

impl ForcedBallotCircuit {
    pub fn build(voter: &CircuitData<F, C, D>) -> Self {
        let mut b = Builder::new(CircuitConfig::standard_recursion_config());
        let proof = b.add_virtual_proof_with_pis(&voter.common);
        let vd = b.constant_verifier_data(&voter.verifier_only);
        b.verify_proof::<C>(&proof, &vd, &voter.common);
        let pi = proof.public_inputs.clone();

        let chain_id = b.add_virtual_target();
        let rollup: [Target; 5] = std::array::from_fn(|_| b.add_virtual_target());
        let mut dwords = vec![chain_id];
        dwords.extend_from_slice(&rollup);
        let domain = hash_targets(&mut b, dwords);
        b.connect_hashes(domain, hash_slice(&pi, 0));

        // VoterClaim layout: domain 0..4, election 4, eligible root 5..9, nullifier 9..17,
        // commitment 17..21, election key 21..25.
        let mut msg = Vec::with_capacity(160 * 8);
        msg.extend(sha::falses(&mut b, 32));
        msg.extend(sha::be_bits(&mut b, chain_id, 32));
        for &l in &rollup {
            msg.extend(sha::be_bits(&mut b, l, 32));
        }
        msg.extend(sha::be_bits(&mut b, pi[4], 32));
        for &e in &pi[5..9] {
            msg.extend(sha::element_bits(&mut b, e));
        }
        for &l in &pi[9..17] {
            msg.extend(sha::be_bits(&mut b, l, 32));
        }
        for &e in &pi[17..25] {
            msg.extend(sha::element_bits(&mut b, e));
        }
        let digest = sha::sha256(&mut b, &msg);
        let mut words = sha::digest_words(&mut b, &digest);
        words[0] = b.le_sum(digest[0][..29].iter());
        b.register_public_inputs(&words);
        let data = b.build::<C>();
        Self {
            data,
            voter: proof,
            chain_id,
            rollup,
        }
    }

    pub fn prove(&self, voter_proof: &Proof, chain_id: u32, rollup: &[u8; 20]) -> Result<Proof> {
        let mut pw = PartialWitness::new();
        pw.set_proof_with_pis_target(&self.voter, voter_proof)?;
        pw.set_target(self.chain_id, F::from_canonical_u32(chain_id))?;
        for (i, t) in self.rollup.iter().enumerate() {
            let limb = u32::from_be_bytes(rollup[4 * i..4 * i + 4].try_into().unwrap());
            pw.set_target(*t, F::from_canonical_u32(limb))?;
        }
        self.data.prove(pw)
    }
}

/// The bytes L1 hashes for a forced ballot (`ForcedBallotClaim.sol` builds the same).
pub fn forced_claim_message(chain_id: u32, rollup: &[u8; 20], claim: &VoterClaim) -> Vec<u8> {
    let mut m = Vec::with_capacity(160);
    m.extend_from_slice(&u64::from(chain_id).to_be_bytes());
    m.extend_from_slice(rollup);
    m.extend_from_slice(&claim.election_id.to_be_bytes());
    m.extend_from_slice(&digest_bytes(claim.eligible_root));
    for l in claim.nullifier {
        m.extend_from_slice(&l.to_be_bytes());
    }
    m.extend_from_slice(&digest_bytes(claim.commitment));
    m.extend_from_slice(&digest_bytes(claim.election_key));
    m
}

/// The value `FriForcedBallotVerifier` checks: sha256 of the message, top three bits cleared.
pub fn forced_claim(chain_id: u32, rollup: &[u8; 20], claim: &VoterClaim) -> [u8; 32] {
    let mut h = sha256(&forced_claim_message(chain_id, rollup, claim));
    h[0] &= 0x1f;
    h
}

/// The claim a forced-ballot proof exposes, as L1's 32 bytes.
pub fn claim_of(proof: &Proof) -> [u8; 32] {
    let mut out = [0u8; 32];
    for (i, w) in proof.public_inputs.iter().take(8).enumerate() {
        out[4 * i..4 * i + 4].copy_from_slice(&(w.to_canonical_u64() as u32).to_be_bytes());
    }
    out
}

/// Voter proof → forced-ballot claim proof → Keccak last layer: what a voter (or a helper who
/// learns nothing the voter proof hides) runs before calling `forceBallot` on L1.
pub struct ForcedBallotProver {
    pub claim: ForcedBallotCircuit,
    pub wrap: KeccakWrapCircuit,
}

impl ForcedBallotProver {
    pub fn build(voter: &VoterCircuit) -> Self {
        let claim = ForcedBallotCircuit::build(&voter.data);
        let wrap = KeccakWrapCircuit::build(&claim.data);
        Self { claim, wrap }
    }

    /// The last-layer proof and the claim it proves.
    pub fn prove(&self, voter_proof: &Proof, chain_id: u32, rollup: &[u8; 20]) -> Result<(L1Proof, [u8; 32])> {
        let inner = self.claim.prove(voter_proof, chain_id, rollup)?;
        let claim = claim_of(&inner);
        anyhow::ensure!(
            claim == forced_claim(chain_id, rollup, &VoterClaim::of(&voter_proof.public_inputs)),
            "claim mismatch"
        );
        Ok((self.wrap.prove(&inner)?, claim))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::Digest;

    #[test]
    fn the_claim_message_is_l1s_layout() {
        let d = |k: u64| Digest {
            elements: [1, 2, 3, 4].map(|i| F::from_canonical_u64(k * 10 + i)),
        };
        let claim = VoterClaim {
            domain: d(0),
            election_id: 0x0102_0304,
            eligible_root: d(1),
            nullifier: [0xaabb_ccdd; 8],
            commitment: d(2),
            election_key: d(3),
        };
        let m = forced_claim_message(11_155_111, &[0xab; 20], &claim);
        assert_eq!(m.len(), 160);
        assert_eq!(&m[..8], &11_155_111u64.to_be_bytes());
        assert_eq!(&m[8..28], &[0xab; 20]);
        assert_eq!(&m[28..32], &[1, 2, 3, 4]);
        assert_eq!(&m[32..40], &11u64.to_be_bytes());
        assert_eq!(&m[64..68], &[0xaa, 0xbb, 0xcc, 0xdd]);
        let c = forced_claim(11_155_111, &[0xab; 20], &claim);
        assert!(c[0] < 0x20);
        assert_eq!(c[1..], sha256(&m)[1..]);
    }
}
