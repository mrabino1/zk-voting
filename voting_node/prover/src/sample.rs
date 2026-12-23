//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Made-up voters and elections, the same on every run: for tests, measurements and the
//! fixtures of the contract tests. Nothing here may be used for a real ballot.

use anyhow::Result;
use num::bigint::BigUint;
use plonky2::field::types::{Field, PrimeField64};

use crate::config::{Digest, VoterProof, F};
use crate::ecgfp5::{scalar_from_bytes, Point};
use crate::gadgets::hash;
use crate::state::*;
use crate::steps::Filler;
use crate::voter::*;

/// Numbers that depend only on the seed and how many were taken.
pub struct Numbers {
    seed: u64,
    taken: u64,
}

impl Numbers {
    pub fn new(seed: u64) -> Self {
        Self { seed, taken: 0 }
    }

    pub fn element(&mut self) -> F {
        self.taken += 1;
        hash(&[F::from_canonical_u64(self.seed), F::from_canonical_u64(self.taken), F::from_canonical_u64(0x73616d706c65)]).elements[0]
    }

    pub fn digest(&mut self) -> Digest {
        Digest { elements: std::array::from_fn(|_| self.element()) }
    }

    pub fn scalar(&mut self) -> BigUint {
        scalar_from_bytes(&(0..8).flat_map(|_| self.element().to_canonical_u64().to_le_bytes()).collect::<Vec<_>>())
    }
}

/// An election with its voters, as a voter's device sees it.
pub struct Sample {
    pub numbers: Numbers,
    pub domain: Digest,
    pub id: u32,
    pub start: u32,
    pub end: u32,
    pub secret_key: BigUint,
    pub joint_key: Point,
    pub question_sizes: Vec<usize>,
    pub secrets: Vec<[F; 4]>,
    pub entries: Vec<Digest>,
}

impl Sample {
    pub fn new(seed: u64, domain: Digest, id: u32, voters: usize, question_sizes: &[usize]) -> Self {
        let mut numbers = Numbers::new(seed);
        let secret_key = numbers.scalar();
        let secrets: Vec<[F; 4]> = (0..voters).map(|_| std::array::from_fn(|_| numbers.element())).collect();
        Self {
            domain,
            id,
            start: 1_000,
            end: 2_000,
            joint_key: Point::generator().mul(&secret_key),
            secret_key,
            question_sizes: question_sizes.to_vec(),
            entries: secrets.iter().map(|s| identity(*s)).collect(),
            secrets,
            numbers,
        }
    }

    pub fn create(&self) -> Request {
        let (options, question_starts) = layout(&self.question_sizes).unwrap();
        Request::Create {
            election: self.id,
            start: self.start,
            end: self.end,
            joint_key: self.joint_key,
            options: options as u8,
            question_starts,
        }
    }

    pub fn pages(&self) -> Vec<Request> {
        let page = |(i, e): (usize, &[Digest])| Request::Page { election: self.id, page: i as u32, entries: e.to_vec() };
        self.entries.chunks(PAGE).enumerate().map(page).collect()
    }

    fn roll_tree(&self) -> Tree {
        let mut t = Tree::new(ROLL_DEPTH - PAGE_DEPTH, PAGE_DEPTH);
        for (i, p) in self.entries.chunks(PAGE).enumerate() {
            t.set(i as u64, page_root(p));
        }
        t
    }

    pub fn voter(&self, i: usize) -> VoterSecret {
        let page = i / PAGE;
        let inside = &self.entries[page * PAGE..self.entries.len().min((page + 1) * PAGE)];
        VoterSecret {
            secret: self.secrets[i],
            roll_index: i as u32,
            roll_siblings: [page_siblings(inside, i % PAGE), self.roll_tree().siblings(page as u64)].concat(),
        }
    }

    pub fn vote(&mut self, choices: &[usize]) -> Vote {
        Vote {
            domain: self.domain,
            election_id: self.id,
            roll: self.roll_tree().root(),
            joint_key: self.joint_key,
            question_sizes: self.question_sizes.clone(),
            choices: choices.to_vec(),
            randomness: std::array::from_fn(|_| self.numbers.scalar()),
        }
    }

    /// Voter i's ballot, with its proof.
    pub fn ballot(&mut self, circuit: &VoterCircuit, i: usize, choices: &[usize]) -> Result<(Entry, VoterProof)> {
        let (who, what) = (self.voter(i), self.vote(choices));
        let (ballot, proof) = circuit.prove(&who, &what)?;
        Ok((Entry { nullifier: nullifier(who.secret, self.domain, self.id), ballot }, proof))
    }

    pub fn forced(&self, e: &Entry) -> Request {
        let (options, starts) = layout(&self.question_sizes).unwrap();
        Request::Forced {
            election: self.id,
            nullifier: e.nullifier,
            roll: self.roll_tree().root(),
            key: election_key(self.joint_key, options, starts),
            ballot: Box::new(e.ballot),
        }
    }
}

/// The ballot that fills empty slots: of an election that does not exist.
pub fn filler(circuit: &VoterCircuit) -> Result<Filler> {
    let mut s = Sample::new(0xf111, ZERO, 0, 1, &[2]);
    let (e, proof) = s.ballot(circuit, 0, &[0])?;
    Ok(Filler { ballot: e.ballot, proof })
}
