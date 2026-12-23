//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! A ballot sent to L1 by the voter, past the operator. This circuit checks the ballot proof
//! and restates it as one number that L1 can rebuild from its calldata
//! (`ZkVotingRollupV2.forceBallot`):
//!
//!   sha256(chain id (8), contract (20), L2 id (4), election (4), nullifier (8), roll (32),
//!          key (32), commitment (32), the encrypted ballot (640)), top three bits cleared
//!
//! The ballot itself is in there so that whoever processes the request has it: L1 cannot check
//! that a Poseidon commitment fits some ciphertexts, this proof does.
//!
//! Anybody can run this for a voter. It needs the ballot and its proof and learns no more than
//! the operator would have.

use anyhow::Result;
use plonky2::iop::target::Target;
use plonky2::iop::witness::{PartialWitness, WitnessWrite};
use plonky2::plonk::proof::ProofWithPublicInputsTarget;

use crate::aggregate::{claim_words, domain_target};
use crate::config::{Builder, Circuit, Proof, VoterConfig, VoterProof, C, D};
use crate::fast::prove::prove;
use crate::gadgets::*;
use crate::sha::element_bytes;
use crate::state::{claim_hash, digest_bytes, place};
use crate::steps::{hash_sums, outer_config, set_sums, set_words, virtual_sums, SumTargets};
use crate::voter::{ballot_limbs, Ballot, ClaimTargets, VoterCircuit, VoterClaim};

/// The encrypted ballot as L1 has it: 80 elements of 8 bytes.
pub fn ballot_bytes(ballot: &Ballot) -> Vec<u8> {
    ballot_limbs(ballot).into_iter().flat_map(element_bytes).collect()
}

/// The number that L1 rebuilds.
pub fn forced_claim(chain_id: u64, rollup: [u8; 20], l2_id: u32, c: &VoterClaim, ballot: &Ballot) -> [u8; 32] {
    let mut v = place(chain_id, rollup, l2_id);
    v.extend(c.election_id.to_be_bytes());
    v.extend(c.nullifier.to_be_bytes());
    for d in [c.roll, c.key, c.commitment] {
        v.extend(digest_bytes(d));
    }
    v.extend(ballot_bytes(ballot));
    claim_hash(&v)
}

pub struct ForcedClaimCircuit {
    pub data: Circuit,
    pub rows: usize,
    voter: ProofWithPublicInputsTarget<D>,
    place: Vec<Target>,
    ballot: SumTargets,
}

impl ForcedClaimCircuit {
    pub fn build(voter: &VoterCircuit) -> Self {
        let mut b = Builder::new(outer_config());
        let proof = b.add_virtual_proof_with_pis(&voter.data.common);
        let vk = b.constant_verifier_data(&voter.data.verifier_only);
        b.verify_proof::<VoterConfig>(&proof, &vk, &voter.data.common);
        let claim = ClaimTargets::of(&proof.public_inputs);
        let place = b.add_virtual_targets(8);
        let domain = domain_target(&mut b, &place);
        b.connect_hashes(domain, claim.domain);
        let ballot = virtual_sums(&mut b);
        let commitment = hash_sums(&mut b, &ballot);
        b.connect_hashes(commitment, claim.commitment);
        let mut message = [&place[..], &[claim.election_id], &claim.nullifier].concat();
        let limbs = ballot.iter().flat_map(|p| p.0);
        for e in [claim.roll, claim.key, claim.commitment].iter().flat_map(|d| d.elements).chain(limbs) {
            message.extend(split_words(&mut b, e));
        }
        let claim = claim_words(&mut b, &message);
        b.register_public_inputs(&claim);
        let rows = b.num_gates();
        Self { data: b.build::<C>(), rows, voter: proof, place, ballot }
    }

    pub fn prove(&self, chain_id: u64, rollup: [u8; 20], l2_id: u32, ballot: &Ballot, proof: &VoterProof) -> Result<Proof> {
        let mut pw = PartialWitness::new();
        pw.set_proof_with_pis_target(&self.voter, proof)?;
        set_words(&mut pw, &self.place, &place(chain_id, rollup, l2_id))?;
        set_sums(&mut pw, &self.ballot, ballot)?;
        prove(&self.data, pw)
    }
}
