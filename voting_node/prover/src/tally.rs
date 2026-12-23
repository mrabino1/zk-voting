//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! The result of a closed election, proved from an executed state root. L1 rebuilds one number
//! (`ZkVotingRollupV2.postResult`):
//!
//!   sha256(state (32), election (4), least ballots (4), ballots (4), totals (8 x 4)), top three
//!          bits cleared
//!
//! It proves that the election is closed in that state with this many ballots, and that
//! - if there are at least as many as the election demands, the totals are what its encrypted
//!   sums contain;
//! - if there are fewer, the totals shown are zero: a handful of ballots stays closed.
//!
//! The sums are opened with the shares of k guardians (`guardian.rs`). For each, the circuit
//! checks the proof that D_i = s C1_i with the s of their public share S. Then, for whole
//! numbers l != 0 and l_k that the prover gives, it checks
//!
//!   Σ l_k S_k = l PK    and    Σ l_k D_{k,i} = l (C2_i - m_i G).
//!
//! The first line says Σ l_k s_k = l x for the secret x of the joint key; so the second says
//! l x C1_i = l (C2_i - m_i G), which makes m_i the true content whoever the shares belong to.

use anyhow::{ensure, Result};
use num::{BigUint, Signed};
use plonky2::field::types::Field;
use plonky2::hash::hash_types::HashOutTarget;
use plonky2::iop::target::{BoolTarget, Target};
use plonky2::iop::witness::{PartialWitness, WitnessWrite};
use serde::{Deserialize, Serialize};

use crate::aggregate::claim_words;
use crate::config::{Builder, Circuit, Digest, Proof, C, F};
use crate::curve::{self, InGroup, PointTarget, Window};
use crate::ecgfp5::{scalar_bits, Point, SCALAR_BITS};
use crate::fast::prove::prove;
use crate::gadgets::*;
use crate::guardian::{interpolation, purpose, DecryptionShare, MAX_THRESHOLD};
use crate::state::{claim_hash, digest_bytes, root_over, Election, Status, ELECTION_DEPTH};
use crate::steps::{hash_sums, outer_config, set_digests, set_sums, virtual_sums, ElectionTargets, SumTargets};
use crate::voter::{election_key, CIPHERTEXTS, MAX_OPTIONS};

pub type Totals = [u32; MAX_OPTIONS];

/// What L1 stores as an election's result.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ResultClaim {
    pub state: Digest,
    pub election: u32,
    pub least_ballots: u32,
    pub ballots: u32,
    /// All zero when there were fewer than `least_ballots`.
    pub totals: Totals,
}

impl ResultClaim {
    pub fn bytes(&self) -> Vec<u8> {
        let mut v = digest_bytes(self.state).to_vec();
        for w in [self.election, self.least_ballots, self.ballots].into_iter().chain(self.totals) {
            v.extend(w.to_be_bytes());
        }
        v
    }

    pub fn claim(&self) -> [u8; 32] {
        claim_hash(&self.bytes())
    }
}

/// Everything the proof needs besides the shares.
#[derive(Clone, Serialize, Deserialize)]
pub struct Closed {
    pub id: u32,
    pub election: Election,
    pub siblings: Vec<Digest>,
    pub joint_key: Point,
    pub options: u8,
    pub question_starts: u8,
    pub least_ballots: u32,
}

impl Closed {
    pub fn claim(&self, totals: Totals) -> ResultClaim {
        ResultClaim {
            state: root_over(self.election.leaf(), self.id as u64, &self.siblings),
            election: self.id,
            least_ballots: self.least_ballots,
            ballots: self.election.ballots,
            totals,
        }
    }
}

struct Guardian {
    used: BoolTarget,
    negative: BoolTarget,
    /// S, then the four D_i.
    points: [PointTarget; 1 + CIPHERTEXTS],
    in_group: [InGroup; 1 + CIPHERTEXTS],
    e: [Target; 2],
    z: Vec<Window>,
    weight: Vec<Window>,
}

pub struct TallyCircuit {
    pub data: Circuit,
    pub rows: usize,
    was: ElectionTargets,
    election: Target,
    siblings: Vec<HashOutTarget>,
    sums: SumTargets,
    joint_key: PointTarget,
    options: Target,
    starts: Target,
    least_ballots: Target,
    guardians: Vec<Guardian>,
    l: Vec<Window>,
    l_inverse: Target,
    counts: Vec<Vec<Window>>,
}

fn virtual_windows(b: &mut Builder, bits: usize) -> Vec<Window> {
    (0..bits / 2).map(|_| b.add_virtual_target_arr()).collect()
}

/// The 32 windows of an element's canonical value.
fn windows_of(b: &mut Builder, x: Target) -> Vec<Window> {
    let [hi, lo] = split_words(b, x);
    assert_canonical(b, [hi, lo]);
    let mut bits = b.split_le(lo, 32);
    bits.extend(b.split_le(hi, 32));
    bits.chunks(2).map(|w| [w[0].target, w[1].target]).collect()
}

/// Σ bits 2^i as an element.
fn value(b: &mut Builder, w: &[Window]) -> Target {
    let zero = b.zero();
    w.iter().flatten().enumerate().fold(zero, |acc, (i, t)| b.mul_const_add(F::TWO.exp_u64(i as u64), *t, acc))
}

impl TallyCircuit {
    pub fn build() -> Self {
        let mut b = Builder::new(outer_config());
        // The election, closed, in the state.
        let election = b.add_virtual_target();
        let bits = b.split_le(election, ELECTION_DEPTH);
        let siblings = virtual_digests(&mut b, ELECTION_DEPTH);
        let mut was = ElectionTargets::new(&mut b);
        was.status = b.constant(F::from_canonical_u8(Status::Closed as u8));
        let sums = virtual_sums(&mut b);
        was.sums = hash_sums(&mut b, &sums);
        let joint_key = curve::virtual_point(&mut b);
        let (options, starts) = (b.add_virtual_target(), b.add_virtual_target());
        was.key = hash_targets(&mut b, [&joint_key.0[..], &[options, starts]].concat());
        let leaf = was.leaf(&mut b);
        let state = root_from(&mut b, leaf, &bits, &siblings);
        let least_ballots = b.add_virtual_target();
        b.range_check(least_ballots, 32);
        let few = less_than(&mut b, was.ballots, least_ballots);
        let enough = b.not(few);

        // The guardians' shares.
        let g = curve::constant_point(&mut b, Point::generator());
        let g_table = curve::table(&mut b, &g);
        let c1: Vec<curve::Table> = (0..CIPHERTEXTS).map(|i| curve::table(&mut b, &sums[2 * i])).collect();
        let guardians: Vec<Guardian> = (0..MAX_THRESHOLD)
            .map(|_| {
                let points: [PointTarget; 1 + CIPHERTEXTS] = std::array::from_fn(|_| curve::virtual_point(&mut b));
                let in_group = std::array::from_fn(|i| InGroup::assert(&mut b, &points[i]));
                let used = b.add_virtual_bool_target_safe();
                let e = b.add_virtual_target_arr();
                let z = virtual_windows(&mut b, SCALAR_BITS);
                // As `guardian::share_transcript`.
                let mut v = vec![b.constant(F::from_canonical_u64(purpose::SHARE))];
                v.extend(points[0].0);
                v.extend((0..CIPHERTEXTS).flat_map(|i| sums[2 * i].0));
                v.extend(points[1..].iter().flat_map(|p| p.0));
                let transcript = hash_targets(&mut b, v).elements;
                let mut rho = Vec::with_capacity(2 * CIPHERTEXTS);
                for k in 1..=2 {
                    let k = b.constant(F::from_canonical_u64(k));
                    rho.extend(hash_targets(&mut b, [&transcript[..], &[k]].concat()).elements);
                }
                let rho: Vec<Vec<Window>> =
                    rho.chunks(2).map(|r| [windows_of(&mut b, r[0]), windows_of(&mut b, r[1])].concat()).collect();
                let e_windows = [windows_of(&mut b, e[0]), windows_of(&mut b, e[1])].concat();

                let joined_c = {
                    let terms: Vec<_> = c1.iter().zip(&rho).map(|(t, r)| (*t, &r[..])).collect();
                    curve::sum_of_products(&mut b, &terms)
                };
                let joined_d = {
                    let tables: Vec<_> = points[1..].iter().map(|p| curve::table(&mut b, p)).collect();
                    let terms: Vec<_> = tables.iter().zip(&rho).map(|(t, r)| (*t, &r[..])).collect();
                    curve::sum_of_products(&mut b, &terms)
                };
                // R = z G - e S, W = z C - e D, and e is their hash.
                let minus = |b: &mut Builder, base: curve::Table, p: &PointTarget| {
                    let p = curve::negate(b, p);
                    let p = curve::table(b, &p);
                    curve::sum_of_products(b, &[(base, &z), (p, &e_windows)])
                };
                let r = minus(&mut b, g_table, &points[0]);
                let joined_c = curve::table(&mut b, &joined_c);
                let w = minus(&mut b, joined_c, &joined_d);
                let three = b.constant(F::from_canonical_u64(3));
                let hashed = hash_targets(&mut b, [&transcript[..], &[three], &r.0, &w.0].concat());
                for i in 0..2 {
                    assert_equal_if(&mut b, used.target, hashed.elements[i], e[i]);
                }
                let negative = b.add_virtual_bool_target_safe();
                let weight = virtual_windows(&mut b, 64);
                Guardian { used, negative, points, in_group, e, z, weight }
            })
            .collect();

        // A share without a proof counts nothing; the sign of its weight goes to the point.
        let signed: Vec<[curve::Table; 1 + CIPHERTEXTS]> = guardians
            .iter()
            .map(|p| {
                let both = b.mul(p.used.target, p.negative.target);
                let minus_two = b.mul_const(-F::TWO, both);
                let sign = b.add(p.used.target, minus_two);
                std::array::from_fn(|i| {
                    let q = p.points[i].0;
                    let q = PointTarget(std::array::from_fn(|l| b.mul(if l < 5 { p.used.target } else { sign }, q[l])));
                    curve::table(&mut b, &q)
                })
            })
            .collect();

        // l is not zero.
        let l = virtual_windows(&mut b, 64);
        let l_value = value(&mut b, &l);
        let l_inverse = b.add_virtual_target();
        let one = b.mul(l_value, l_inverse);
        b.assert_one(one);

        let counts: Vec<Vec<Window>> = (0..CIPHERTEXTS).map(|_| virtual_windows(&mut b, 64)).collect();
        let g_powers = curve::power_tables(&mut b, &g, 32);
        let contents = curve::mul_many(&mut b, &g_powers, &counts.iter().map(|c| &c[..]).collect::<Vec<_>>());
        for i in 0..=CIPHERTEXTS {
            // Σ l_k S_k - l PK, or Σ l_k D_{k,i} - l (C2_i - m_i G)
            let rest = if i == 0 {
                curve::negate(&mut b, &joint_key)
            } else {
                let c2 = curve::negate(&mut b, &sums[2 * i - 1]);
                curve::add(&mut b, &contents[i - 1], &c2)
            };
            let rest = curve::table(&mut b, &rest);
            let mut terms: Vec<(curve::Table, &[Window])> = signed.iter().zip(&guardians).map(|(s, p)| (s[i], &p.weight[..])).collect();
            terms.push((rest, &l));
            let zero = curve::sum_of_products(&mut b, &terms);
            for limb in zero.0 {
                let bad = b.mul(enough.target, limb);
                b.assert_zero(bad);
            }
        }

        let mut message = digest_words(&mut b, HashOutTarget { elements: state.elements });
        for w in message.chunks(2) {
            assert_canonical(&mut b, [w[0], w[1]]);
        }
        message.extend([election, least_ballots, was.ballots]);
        for c in &counts {
            for half in c.chunks(16) {
                let t = value(&mut b, half);
                message.push(b.mul(enough.target, t));
            }
        }
        let claim = claim_words(&mut b, &message);
        b.register_public_inputs(&claim);
        let rows = b.num_gates();
        let data = b.build::<C>();
        Self { data, rows, was, election, siblings, sums, joint_key, options, starts, least_ballots, guardians, l, l_inverse, counts }
    }

    /// `shares`: k of them, or none for an election with too few ballots. `totals`: what the
    /// sums contain (`guardian::open`).
    pub fn prove(&self, what: &Closed, shares: &[DecryptionShare], totals: Totals) -> Result<(ResultClaim, Proof)> {
        let e = &what.election;
        ensure!(e.status == Status::Closed, "election {} is not closed", what.id);
        ensure!(e.key == election_key(what.joint_key, what.options as usize, what.question_starts), "another key");
        ensure!(shares.len() <= MAX_THRESHOLD, "at most {MAX_THRESHOLD} shares");
        let enough = e.ballots >= what.least_ballots;
        ensure!(enough || shares.is_empty(), "too few ballots: no share may be used");
        let mut pw = PartialWitness::new();
        self.was.set(&mut pw, e)?;
        pw.set_target(self.election, F::from_canonical_u32(what.id))?;
        set_digests(&mut pw, &self.siblings, &what.siblings)?;
        set_sums(&mut pw, &self.sums, &e.sums)?;
        curve::set_point(&mut pw, &self.joint_key, what.joint_key)?;
        pw.set_target(self.options, F::from_canonical_u8(what.options))?;
        pw.set_target(self.starts, F::from_canonical_u8(what.question_starts))?;
        pw.set_target(self.least_ballots, F::from_canonical_u32(what.least_ballots))?;

        let (l, weights) = interpolation(&shares.iter().map(|s| s.guardian).collect::<Vec<_>>())?;
        let bits = |v: &BigUint, n: usize| {
            let mut b = scalar_bits(v);
            b.truncate(n);
            b
        };
        curve::set_scalar(&mut pw, &self.l, &bits(&l, 64))?;
        pw.set_target(self.l_inverse, F::from_noncanonical_biguint(l).inverse())?;
        for (i, t) in self.guardians.iter().enumerate() {
            let (points, e, z, weight, negative) = match shares.get(i) {
                Some(s) => {
                    let mut p = vec![s.key];
                    p.extend(s.parts);
                    (p, s.proof.0, s.proof.1.clone(), weights[i].magnitude().clone(), weights[i].is_negative())
                }
                // Any elements of the group will do in an empty place.
                None => (vec![Point::generator(); 1 + CIPHERTEXTS], [F::ZERO; 2], BigUint::ZERO, BigUint::ZERO, false),
            };
            pw.set_bool_target(t.used, i < shares.len())?;
            pw.set_bool_target(t.negative, negative)?;
            for ((t, ok), p) in t.points.iter().zip(&t.in_group).zip(points) {
                curve::set_point(&mut pw, t, p)?;
                ok.set(&mut pw, p)?;
            }
            pw.set_target_arr(&t.e, &e)?;
            curve::set_scalar(&mut pw, &t.z, &scalar_bits(&z))?;
            curve::set_scalar(&mut pw, &t.weight, &bits(&weight, 64))?;
        }
        for (i, t) in self.counts.iter().enumerate() {
            let m = BigUint::from(totals[2 * i]) + (BigUint::from(totals[2 * i + 1]) << 32u32);
            curve::set_scalar(&mut pw, t, &bits(&m, 64))?;
        }
        let shown = if enough { totals } else { [0; MAX_OPTIONS] };
        Ok((what.claim(shown), prove(&self.data, pw)?))
    }
}
