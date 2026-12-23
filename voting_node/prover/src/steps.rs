//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! One circuit for each kind of step (`state::Kind`). Every one proves the same kind of
//! sentence: "on L2 `domain`, at `time`, this step takes the running value from `before` to
//! `after`". Public inputs (12): Poseidon digests of `before`, `after` and (domain, time).
//! `aggregate.rs` joins them.
//!
//! What is not proved here is what L1 has checked itself before it took a request
//! (`state::Request`).

use anyhow::{bail, ensure, Result};
use plonky2::field::types::Field;
use plonky2::fri::reduction_strategies::FriReductionStrategy;
use plonky2::hash::hash_types::HashOutTarget;
use plonky2::iop::target::{BoolTarget, Target};
use plonky2::iop::witness::{PartialWitness, WitnessWrite};
use plonky2::plonk::circuit_data::CircuitConfig;
use plonky2::plonk::proof::ProofWithPublicInputsTarget;

use crate::config::{config, Builder, Circuit, Digest, Proof, VoterConfig, VoterProof, C, D, F};
use crate::curve::{self, PointTarget};
use crate::ecgfp5::Point;
use crate::fast::prove::prove;
use crate::gadgets::*;
use crate::sha::{sha256, words, Words8};
use crate::state::*;
use crate::voter::{ClaimTargets, VoterCircuit, VoterClaim, CIPHERTEXTS, ROLL_DEPTH};

/// FRI for the proofs that other proofs check.
pub fn inner_config() -> CircuitConfig {
    config(3, 28, FriReductionStrategy::ConstantArityBits(4, 5))
}

/// FRI for the three proofs that the last layer re-proves (batch, forced ballot, result):
/// fewer queries at a lower rate, so that the last layer has half as many rows.
pub fn outer_config() -> CircuitConfig {
    config(4, 21, FriReductionStrategy::ConstantArityBits(4, 5))
}

pub const STEP_INPUTS: usize = 12;

// ------------------------------------------------------------------------ shared parts

#[derive(Clone, Copy)]
pub struct RunTargets {
    pub state: HashOutTarget,
    pub data: Words8,
    pub queue: Words8,
    pub phase: Target,
    pub counted: HashOutTarget,
}

impl RunTargets {
    pub fn new(b: &mut Builder) -> Self {
        Self {
            state: b.add_virtual_hash(),
            data: b.add_virtual_target_arr(),
            queue: b.add_virtual_target_arr(),
            phase: b.add_virtual_target(),
            counted: b.add_virtual_hash(),
        }
    }

    /// As `Run::digest`.
    pub fn digest(&self, b: &mut Builder) -> HashOutTarget {
        hash_targets(b, [&self.state.elements[..], &self.data, &self.queue, &[self.phase], &self.counted.elements].concat())
    }

    pub fn set(&self, pw: &mut PartialWitness<F>, r: &Run) -> Result<()> {
        pw.set_hash_target(self.state, r.state)?;
        set_words(pw, &self.data, &r.data)?;
        set_words(pw, &self.queue, &r.queue)?;
        pw.set_hash_target(self.counted, r.counted)?;
        pw.set_target(self.phase, F::from_canonical_u64(r.phase))
    }
}

pub fn set_words(pw: &mut PartialWitness<F>, t: &[Target], bytes: &[u8]) -> Result<()> {
    let w = words(bytes);
    ensure!(w.len() == t.len(), "{} words for {} targets", w.len(), t.len());
    t.iter().zip(w).try_for_each(|(t, w)| pw.set_target(*t, F::from_canonical_u32(w)))
}

/// As `state::context`.
pub fn context_digest(b: &mut Builder, domain: HashOutTarget, time: Target) -> HashOutTarget {
    hash_targets(b, [&domain.elements[..], &[time]].concat())
}

/// As `state::chain`: the next value of a hash chain.
fn chain_words(b: &mut Builder, previous: Words8, record: &[Target]) -> Words8 {
    sha256(b, &[&previous[..], record].concat())
}

/// An element from two words of L1's bytes.
fn join(b: &mut Builder, hi: Target, lo: Target) -> Target {
    b.mul_const_add(F::from_canonical_u64(1 << 32), hi, lo)
}

fn join_digest(b: &mut Builder, w: &[Target]) -> HashOutTarget {
    HashOutTarget { elements: std::array::from_fn(|i| join(b, w[2 * i], w[2 * i + 1])) }
}

/// What every step has: the value before, and the election it is about.
struct Frame {
    before: RunTargets,
    domain: HashOutTarget,
    time: Target,
    election: Target,
    bits: Vec<BoolTarget>,
    siblings: Vec<HashOutTarget>,
}

impl Frame {
    fn new(b: &mut Builder) -> Self {
        let election = b.add_virtual_target();
        Self {
            before: RunTargets::new(b),
            domain: b.add_virtual_hash(),
            time: b.add_virtual_target(),
            election,
            bits: b.split_le(election, ELECTION_DEPTH),
            siblings: virtual_digests(b, ELECTION_DEPTH),
        }
    }

    /// The elections' root with `leaf` at this election's place.
    fn state_with(&self, b: &mut Builder, leaf: HashOutTarget) -> HashOutTarget {
        root_from(b, leaf, &self.bits, &self.siblings)
    }

    /// `leaf` is what the state has for this election before the step.
    fn is(&self, b: &mut Builder, leaf: HashOutTarget) {
        let root = self.state_with(b, leaf);
        b.connect_hashes(root, self.before.state);
    }

    /// Adds the request's record to the queue chain. Requests come before a batch's ballots.
    fn finish_request(&self, b: &mut Builder, state: HashOutTarget, record: &[Target]) {
        b.assert_zero(self.before.phase);
        let queue = chain_words(b, self.before.queue, record);
        self.finish(b, RunTargets { state, queue, ..self.before });
    }

    fn finish(&self, b: &mut Builder, after: RunTargets) {
        let before = self.before.digest(b);
        let after = after.digest(b);
        let context = context_digest(b, self.domain, self.time);
        for d in [before, after, context] {
            b.register_public_inputs(&d.elements);
        }
    }

    fn set(&self, pw: &mut PartialWitness<F>, s: &Step) -> Result<()> {
        self.before.set(pw, &s.before)?;
        pw.set_hash_target(self.domain, s.domain)?;
        pw.set_target(self.time, F::from_canonical_u32(s.time))?;
        pw.set_target(self.election, F::from_canonical_u32(s.election))?;
        set_digests(pw, &self.siblings, &s.siblings)
    }
}

pub fn set_digests(pw: &mut PartialWitness<F>, t: &[HashOutTarget], d: &[Digest]) -> Result<()> {
    ensure!(t.len() == d.len(), "{} digests for {} targets", d.len(), t.len());
    t.iter().zip(d).try_for_each(|(t, d)| pw.set_hash_target(*t, *d))
}

/// The points of the sums, or of a ballot: c1 and c2 of every pair.
pub type SumTargets = [PointTarget; 2 * CIPHERTEXTS];

pub fn virtual_sums(b: &mut Builder) -> SumTargets {
    std::array::from_fn(|_| curve::virtual_point(b))
}

pub fn hash_sums(b: &mut Builder, s: &SumTargets) -> HashOutTarget {
    hash_targets(b, s.iter().flat_map(|p| p.0).collect())
}

pub fn set_sums(pw: &mut PartialWitness<F>, t: &SumTargets, s: &Sums) -> Result<()> {
    let points = s.iter().flat_map(|(c1, c2)| [*c1, *c2]);
    t.iter().zip(points).try_for_each(|(t, p)| curve::set_point(pw, t, p))
}

/// An election's leaf.
#[derive(Clone, Copy)]
pub struct ElectionTargets {
    pub status: Target,
    pub start: Target,
    pub end: Target,
    pub ballots: Target,
    pub key: HashOutTarget,
    pub roll: HashOutTarget,
    pub nullifiers: HashOutTarget,
    pub sums: HashOutTarget,
}

impl ElectionTargets {
    pub fn new(b: &mut Builder) -> Self {
        let [status, start, end, ballots] = b.add_virtual_target_arr();
        let [key, roll, nullifiers, sums] = std::array::from_fn(|_| b.add_virtual_hash());
        Self { status, start, end, ballots, key, roll, nullifiers, sums }
    }

    /// As `Election::leaf`.
    pub fn leaf(&self, b: &mut Builder) -> HashOutTarget {
        let mut v = vec![self.status, self.start, self.end, self.ballots];
        for d in [self.key, self.roll, self.nullifiers, self.sums] {
            v.extend(d.elements);
        }
        hash_targets(b, v)
    }

    /// Also sets what the circuit fixes or works out itself; a different value is an error.
    pub fn set(&self, pw: &mut PartialWitness<F>, e: &Election) -> Result<()> {
        for (t, v) in [(self.status, e.status as u32), (self.start, e.start), (self.end, e.end), (self.ballots, e.ballots)] {
            pw.set_target(t, F::from_canonical_u32(v))?;
        }
        pw.set_hash_target(self.key, e.key)?;
        pw.set_hash_target(self.roll, e.roll)?;
        pw.set_hash_target(self.nullifiers, e.nullifiers)?;
        pw.set_hash_target(self.sums, hash(&sums_limbs(&e.sums)))
    }
}

fn status(b: &mut Builder, s: Status) -> Target {
    b.constant(F::from_canonical_u8(s as u8))
}

/// A nullifier's place in the tree.
struct PlaceTargets {
    bucket: HashOutTarget,
    /// Which of the four the nullifier gets.
    free: [BoolTarget; 4],
    siblings: Vec<HashOutTarget>,
}

struct Found {
    /// The nullifier as an element.
    n: Target,
    /// The root over the place as it is, and with the nullifier in it.
    roots: [HashOutTarget; 2],
}

impl PlaceTargets {
    fn new(b: &mut Builder) -> Self {
        let free = std::array::from_fn(|_| b.add_virtual_bool_target_safe());
        let one = b.one();
        let sum = b.add_many(free.map(|t| t.target));
        b.connect(sum, one);
        Self { bucket: b.add_virtual_hash(), free, siblings: virtual_digests(b, NULLIFIER_DEPTH) }
    }

    /// `words`: the nullifier, high word first.
    fn find(&self, b: &mut Builder, words: [Target; 2]) -> Found {
        let n = join(b, words[0], words[1]);
        let mut bits = b.split_le(words[1], 32).split_off(64 - NULLIFIER_DEPTH);
        bits.extend(b.split_le(words[0], 32));
        let with = HashOutTarget {
            elements: std::array::from_fn(|i| b.mul_add(self.free[i].target, n, self.bucket.elements[i])),
        };
        let roots = [self.bucket, with].map(|leaf| root_from(b, leaf, &bits, &self.siblings));
        Found { n, roots }
    }

    /// 0 exactly when the nullifier is in the bucket, or is 0 and the bucket is not full.
    fn differs(&self, b: &mut Builder, n: Target) -> Target {
        let d = self.bucket.elements.map(|e| b.sub(n, e));
        b.mul_many(d)
    }

    fn set(&self, pw: &mut PartialWitness<F>, p: &Place) -> Result<()> {
        pw.set_hash_target(self.bucket, bucket_digest(&p.bucket))?;
        let free = p.bucket.iter().position(|e| *e == 0).unwrap_or(0);
        for (i, t) in self.free.iter().enumerate() {
            pw.set_bool_target(*t, i == free)?;
        }
        set_digests(pw, &self.siblings, &p.siblings)
    }
}

fn need_was(s: &Step) -> Result<&Election> {
    s.was.as_ref().ok_or_else(|| anyhow::anyhow!("this step needs an election"))
}

// ------------------------------------------------------------------------ ordinary ballots

/// Counts up to `slots` ballots of one election: checks each voter's proof, that it was made
/// for this L2, election, roll and key, and that its nullifier is new; and adds the encrypted
/// choices to the sums. It notes the nullifiers for `PublishCircuit`, which tells L1.
pub struct BallotsCircuit {
    pub data: Circuit,
    pub rows: usize,
    pub slots: usize,
    frame: Frame,
    was: ElectionTargets,
    sums: SumTargets,
    each: Vec<Slot>,
}

struct Slot {
    used: BoolTarget,
    proof: ProofWithPublicInputsTarget<D>,
    ballot: SumTargets,
    place: PlaceTargets,
}

/// A valid ballot proof that belongs to nobody, for the slots of a step that stay empty.
#[derive(Clone)]
pub struct Filler {
    pub ballot: crate::voter::Ballot,
    pub proof: VoterProof,
}

impl BallotsCircuit {
    pub fn build(voter: &VoterCircuit, slots: usize) -> Self {
        let mut b = Builder::new(inner_config());
        let f = Frame::new(&mut b);
        let mut was = ElectionTargets::new(&mut b);
        was.status = status(&mut b, Status::Open);
        let mut sums = virtual_sums(&mut b);
        was.sums = hash_sums(&mut b, &sums);
        let leaf = was.leaf(&mut b);
        f.is(&mut b, leaf);

        // Within the voting time.
        let early = less_than(&mut b, f.time, was.start);
        b.assert_zero(early.target);
        let in_time = less_than(&mut b, f.time, was.end);
        b.assert_one(in_time.target);

        let vk = b.constant_verifier_data(&voter.data.verifier_only);
        let zero = b.zero();
        let mut nullifiers = was.nullifiers;
        let mut ballots = was.ballots;
        let mut counted = f.before.counted;
        let mut each: Vec<Slot> = Vec::with_capacity(slots);
        let first_sums = sums;
        for i in 0..slots {
            let used = b.add_virtual_bool_target_safe();
            let on = used.target;
            if i == 0 {
                b.assert_one(on);
            } else {
                // Used slots come first.
                let gap = b.not(each[i - 1].used);
                let gap = b.mul(on, gap.target);
                b.assert_zero(gap);
            }
            let proof = b.add_virtual_proof_with_pis(&voter.data.common);
            b.verify_proof::<VoterConfig>(&proof, &vk, &voter.data.common);
            let claim = ClaimTargets::of(&proof.public_inputs);
            assert_equal_if(&mut b, on, claim.election_id, f.election);
            for (x, y) in [(claim.domain, f.domain), (claim.roll, was.roll), (claim.key, was.key)] {
                assert_digests_equal_if(&mut b, on, x, y);
            }
            let ballot = virtual_sums(&mut b);
            let commitment = hash_sums(&mut b, &ballot);
            b.connect_hashes(commitment, claim.commitment);

            // The nullifier is new, there is room at its place, and now it is there.
            let place = PlaceTargets::new(&mut b);
            let found = place.find(&mut b, claim.nullifier);
            assert_digests_equal_if(&mut b, on, found.roots[0], nullifiers);
            for (t, e) in place.free.iter().zip(place.bucket.elements) {
                let taken = b.mul(t.target, e);
                b.assert_zero(taken);
            }
            let differs = place.differs(&mut b, found.n);
            let same = b.is_equal(differs, zero);
            b.assert_zero(same.target);
            nullifiers = select_digest(&mut b, used, found.roots[1], nullifiers);

            for (sum, c) in sums.iter_mut().zip(&ballot) {
                let c = curve::keep_if(&mut b, on, c);
                *sum = curve::add(&mut b, sum, &c);
            }
            ballots = b.add(ballots, on);
            // As `state::count_nullifier`.
            let next = hash_targets(&mut b, [&counted.elements[..], &[found.n]].concat());
            counted = select_digest(&mut b, used, next, counted);
            each.push(Slot { used, proof, ballot, place });
        }

        let sums_digest = hash_sums(&mut b, &sums);
        let now = ElectionTargets { ballots, nullifiers, sums: sums_digest, ..was };
        let leaf = now.leaf(&mut b);
        let state = f.state_with(&mut b, leaf);

        // Only this election's count may be waiting to be published.
        let phase = b.add_const(f.election, F::ONE);
        let other = b.sub(f.before.phase, phase);
        let not_published = b.add_const(f.before.phase, -F::from_canonical_u64(PUBLISHED));
        let bad = b.mul_many([f.before.phase, not_published, other]);
        b.assert_zero(bad);
        f.finish(&mut b, RunTargets { state, phase, counted, ..f.before });
        let rows = b.num_gates();
        Self { data: b.build::<C>(), rows, slots, frame: f, was, sums: first_sums, each }
    }

    pub fn prove(&self, step: &Step, proofs: &[VoterProof], filler: &Filler) -> Result<Proof> {
        let mut pw = PartialWitness::new();
        self.fill(&mut pw, step, proofs, filler)?;
        prove(&self.data, pw)
    }

    /// Writes the step into the circuit's inputs.
    pub fn fill(&self, pw: &mut PartialWitness<F>, step: &Step, proofs: &[VoterProof], filler: &Filler) -> Result<()> {
        let Kind::Ballots { entries, places, slots } = &step.kind else { bail!("not a step of ballots") };
        ensure!(*slots == self.slots && proofs.len() == entries.len(), "wrong number of ballots");
        self.frame.set(pw, step)?;
        let was = need_was(step)?;
        self.was.set(pw, was)?;
        set_sums(pw, &self.sums, &was.sums)?;
        let nothing = Place { bucket: [0; 4], siblings: vec![ZERO; NULLIFIER_DEPTH] };
        for (i, s) in self.each.iter().enumerate() {
            let used = i < entries.len();
            pw.set_bool_target(s.used, used)?;
            let (ballot, proof, place) = if used {
                ensure!(VoterClaim::of(&proofs[i].public_inputs).nullifier == entries[i].nullifier, "proof {i} is another's");
                (&entries[i].ballot, &proofs[i], &places[i])
            } else {
                (&filler.ballot, &filler.proof, &nothing)
            };
            pw.set_proof_with_pis_target(&s.proof, proof)?;
            set_sums(pw, &s.ballot, ballot)?;
            s.place.set(pw, place)?;
        }
        Ok(())
    }
}

// ------------------------------------------------------------------------ published counts

/// Hashes what was counted since the last publication into the data that L1 receives
/// (`state::count_record`): up to `slots` nullifiers, and the election's encrypted sums.
pub struct PublishCircuit {
    pub data: Circuit,
    pub rows: usize,
    pub slots: usize,
    frame: Frame,
    was: ElectionTargets,
    sums: SumTargets,
    encoded: Vec<([Target; 5], BoolTarget)>,
    /// Each nullifier's words, and whether there is one.
    each: Vec<([Target; 2], BoolTarget)>,
}

/// w = 1 / u, or 0 for the neutral element (`Point::encode`); returns w and "is neutral".
fn encode(b: &mut Builder, p: &PointTarget) -> ([Target; 5], BoolTarget) {
    let w: [Target; 5] = b.add_virtual_target_arr();
    let neutral = b.add_virtual_bool_target_safe();
    let u = &p.0[5..];
    for i in 0..5 {
        // No other element has u = 0.
        for v in [u[i], w[i]] {
            let z = b.mul(neutral.target, v);
            b.assert_zero(z);
        }
    }
    // u w = 1 - neutral in GF(p)[z] / (z^5 - 3)
    let product: [Target; 5] = std::array::from_fn(|k| {
        (0..5).fold(b.zero(), |acc, i| {
            let j = (k + 5 - i) % 5;
            let c = if i + j < 5 { F::ONE } else { F::from_canonical_u64(3) };
            b.arithmetic(c, F::ONE, u[i], w[j], acc)
        })
    });
    let one = b.not(neutral);
    b.connect(product[0], one.target);
    for t in &product[1..] {
        b.assert_zero(*t);
    }
    (w, neutral)
}

impl PublishCircuit {
    pub fn build(slots: usize) -> Self {
        let mut b = Builder::new(inner_config());
        let f = Frame::new(&mut b);
        let mut was = ElectionTargets::new(&mut b);
        let sums = virtual_sums(&mut b);
        was.sums = hash_sums(&mut b, &sums);
        let leaf = was.leaf(&mut b);
        f.is(&mut b, leaf);
        let waiting = b.add_const(f.election, F::ONE);
        b.connect(f.before.phase, waiting);

        // The same chain from its start gives the same digest only for the same nullifiers.
        let mut each: Vec<([Target; 2], BoolTarget)> = Vec::with_capacity(slots);
        let mut chained = constant_digest(&mut b, ZERO);
        let mut counted = [b.zero(); 4];
        let mut previous = b.one();
        for _ in 0..slots {
            let used = b.add_virtual_bool_target_safe();
            // Used ones come first; the chain ends where they do.
            let ends = b.sub(previous, used.target);
            let bad = b.mul(ends, used.target);
            b.assert_zero(bad);
            for (sum, e) in counted.iter_mut().zip(chained.elements) {
                *sum = b.mul_add(ends, e, *sum);
            }
            let words = b.add_virtual_target_arr();
            assert_canonical(&mut b, words);
            let n = join(&mut b, words[0], words[1]);
            chained = hash_targets(&mut b, [&chained.elements[..], &[n]].concat());
            previous = used.target;
            each.push((words, used));
        }
        for i in 0..4 {
            let sum = b.mul_add(previous, chained.elements[i], counted[i]);
            b.connect(sum, f.before.counted.elements[i]);
        }
        let count = b.add_many(each.iter().map(|e| e.1.target));
        let head = b.add_const(count, F::from_canonical_u32(tag::COUNT));
        let mut record = vec![head, f.election, was.ballots];
        let encoded: Vec<_> = sums.iter().map(|p| encode(&mut b, p)).collect();
        for (w, _) in &encoded {
            for limb in w {
                record.extend(split_words(&mut b, *limb));
            }
        }
        for (words, used) in &each {
            record.extend(words.map(|w| b.mul(used.target, w)));
        }
        let data = chain_words(&mut b, f.before.data, &record);
        let phase = b.constant(F::from_canonical_u64(PUBLISHED));
        let counted = constant_digest(&mut b, ZERO);
        f.finish(&mut b, RunTargets { data, phase, counted, ..f.before });
        let rows = b.num_gates();
        Self { data: b.build::<C>(), rows, slots, frame: f, was, sums, encoded, each }
    }

    pub fn prove(&self, step: &Step) -> Result<Proof> {
        let Kind::Publish { nullifiers, slots } = &step.kind else { bail!("not a publication") };
        ensure!(*slots == self.slots && nullifiers.len() <= self.slots, "wrong number of nullifiers");
        let was = need_was(step)?;
        let mut pw = PartialWitness::new();
        for (i, (words, used)) in self.each.iter().enumerate() {
            let n = nullifiers.get(i).copied().unwrap_or(0);
            pw.set_target_arr(words, &[n >> 32, n & 0xffff_ffff].map(F::from_canonical_u64))?;
            pw.set_bool_target(*used, i < nullifiers.len())?;
        }
        self.frame.set(&mut pw, step)?;
        self.was.set(&mut pw, was)?;
        set_sums(&mut pw, &self.sums, &was.sums)?;
        let points = was.sums.iter().flat_map(|(c1, c2)| [*c1, *c2]);
        for ((w, neutral), p) in self.encoded.iter().zip(points) {
            pw.set_target_arr(w, &p.encode().0)?;
            pw.set_bool_target(*neutral, p == Point::NEUTRAL)?;
        }
        prove(&self.data, pw)
    }
}

// ------------------------------------------------------------------------ requests from L1

/// A new election with an empty roll and no ballots.
pub struct CreateCircuit {
    pub data: Circuit,
    frame: Frame,
    record: Vec<Target>,
    starts: Target,
    options: Target,
}

impl CreateCircuit {
    pub fn build() -> Self {
        let mut b = Builder::new(inner_config());
        let f = Frame::new(&mut b);
        let free = constant_digest(&mut b, ZERO);
        f.is(&mut b, free);
        // tag, election, start, end, options << 8 | question starts, joint key (10 x 2)
        let record = b.add_virtual_targets(25);
        let kind = b.constant(F::from_canonical_u32(tag::CREATE));
        b.connect(record[0], kind);
        b.connect(record[1], f.election);
        let (options, starts) = (b.add_virtual_target(), b.add_virtual_target());
        b.range_check(starts, 8);
        b.range_check(options, 8);
        let layout = b.mul_const_add(F::from_canonical_u32(256), options, starts);
        b.connect(layout, record[4]);
        let mut key: Vec<Target> = record[5..].chunks(2).map(|w| join(&mut b, w[0], w[1])).collect();
        key.extend([options, starts]);
        let key = hash_targets(&mut b, key);
        let sums = constant_digest(&mut b, hash(&sums_limbs(&NO_BALLOTS)));
        let now = ElectionTargets {
            status: status(&mut b, Status::Open),
            start: record[2],
            end: record[3],
            ballots: b.zero(),
            key,
            roll: constant_digest(&mut b, empty(ROLL_DEPTH)),
            nullifiers: constant_digest(&mut b, empty(NULLIFIER_DEPTH)),
            sums,
        };
        let leaf = now.leaf(&mut b);
        let state = f.state_with(&mut b, leaf);
        f.finish_request(&mut b, state, &record);
        Self { data: b.build::<C>(), frame: f, record, starts, options }
    }

    pub fn prove(&self, step: &Step) -> Result<Proof> {
        prove(&self.data, self.witness(step)?)
    }

    /// The step as the circuit's inputs.
    pub fn witness(&self, step: &Step) -> Result<PartialWitness<F>> {
        let Kind::Create { request } = &step.kind else { bail!("not a new election") };
        let Request::Create { options, question_starts, .. } = request else { bail!("not a new election") };
        let mut pw = PartialWitness::new();
        self.frame.set(&mut pw, step)?;
        set_words(&mut pw, &self.record, &request.record())?;
        pw.set_target(self.starts, F::from_canonical_u8(*question_starts))?;
        pw.set_target(self.options, F::from_canonical_u8(*options))?;
        Ok(pw)
    }
}

/// Replaces one page (256 entries) of a roll.
pub struct PageCircuit {
    pub data: Circuit,
    pub rows: usize,
    frame: Frame,
    was: ElectionTargets,
    page: Target,
    entries: Vec<Target>,
    old_page: HashOutTarget,
    siblings: Vec<HashOutTarget>,
}

impl PageCircuit {
    pub fn build() -> Self {
        let mut b = Builder::new(inner_config());
        let f = Frame::new(&mut b);
        let mut was = ElectionTargets::new(&mut b);
        was.status = status(&mut b, Status::Open);
        let leaf = was.leaf(&mut b);
        f.is(&mut b, leaf);

        let entries = b.add_virtual_targets(8 * PAGE);
        let mut level: Vec<HashOutTarget> = entries.chunks(8).map(|w| join_digest(&mut b, w)).collect();
        while level.len() > 1 {
            level = level.chunks(2).map(|p| hash_targets(&mut b, [p[0].elements, p[1].elements].concat())).collect();
        }
        let page = b.add_virtual_target();
        let bits = b.split_le(page, ROLL_DEPTH - PAGE_DEPTH);
        let siblings = virtual_digests(&mut b, ROLL_DEPTH - PAGE_DEPTH);
        let old_page = b.add_virtual_hash();
        let old = root_from(&mut b, old_page, &bits, &siblings);
        b.connect_hashes(old, was.roll);
        let roll = root_from(&mut b, level[0], &bits, &siblings);

        let leaf = ElectionTargets { roll, ..was }.leaf(&mut b);
        let state = f.state_with(&mut b, leaf);
        let digest = sha256(&mut b, &entries);
        let kind = b.constant(F::from_canonical_u32(tag::PAGE));
        f.finish_request(&mut b, state, &[&[kind, f.election, page][..], &digest].concat());
        let rows = b.num_gates();
        Self { data: b.build::<C>(), rows, frame: f, was, page, entries, old_page, siblings }
    }

    pub fn prove(&self, step: &Step) -> Result<Proof> {
        let Kind::Page { request, old_page, siblings } = &step.kind else { bail!("not a page of a roll") };
        let Request::Page { page, entries, .. } = request else { bail!("not a page of a roll") };
        let was = need_was(step)?;
        let mut pw = PartialWitness::new();
        self.frame.set(&mut pw, step)?;
        self.was.set(&mut pw, was)?;
        pw.set_target(self.page, F::from_canonical_u32(*page))?;
        set_words(&mut pw, &self.entries, &page_bytes(entries))?;
        pw.set_hash_target(self.old_page, *old_page)?;
        set_digests(&mut pw, &self.siblings, siblings)?;
        prove(&self.data, pw)
    }
}

/// A ballot that a voter sent to L1, where its proof was checked. It counts if it was made for
/// this election's roll and key, the election is open and the nullifier is new. If not, the
/// election stays as it is. One of the two always has a proof.
pub struct ForcedCircuit {
    pub data: Circuit,
    frame: Frame,
    was: ElectionTargets,
    sums: SumTargets,
    record: Vec<Target>,
    ballot: SumTargets,
    place: PlaceTargets,
}

impl ForcedCircuit {
    pub fn build() -> Self {
        let mut b = Builder::new(inner_config());
        let f = Frame::new(&mut b);
        let mut was = ElectionTargets::new(&mut b);
        let sums = virtual_sums(&mut b);
        was.sums = hash_sums(&mut b, &sums);
        let leaf = was.leaf(&mut b);
        f.is(&mut b, leaf);

        // tag, election, nullifier (2), roll (8), key (8), commitment (8)
        let record = b.add_virtual_targets(28);
        let kind = b.constant(F::from_canonical_u32(tag::FORCED));
        b.connect(record[0], kind);
        b.connect(record[1], f.election);
        let [roll, key, commitment] = [4, 12, 20].map(|i| join_digest(&mut b, &record[i..i + 8]));
        let ballot = virtual_sums(&mut b);
        let digest = hash_sums(&mut b, &ballot);
        b.connect_hashes(digest, commitment);

        // What the nullifier's place holds: room means that one of the four is 0.
        let place = PlaceTargets::new(&mut b);
        let found = place.find(&mut b, [record[2], record[3]]);
        b.connect_hashes(found.roots[0], was.nullifiers);
        let zero = b.zero();
        let differs = place.differs(&mut b, found.n);
        let used = b.is_equal(differs, zero);
        let is_new = b.not(used);
        let all = b.mul_many(place.bucket.elements);
        let has_room = b.is_equal(all, zero);

        let open = status(&mut b, Status::Open);
        let is_open = b.is_equal(was.status, open);
        let same_roll = digests_equal(&mut b, roll, was.roll);
        let same_key = digests_equal(&mut b, key, was.key);
        let counts = [same_roll, same_key, is_new, has_room].into_iter().fold(is_open, |all, c| b.and(all, c));
        for (t, e) in place.free.iter().zip(place.bucket.elements) {
            let taken = b.mul_many([counts.target, t.target, e]);
            b.assert_zero(taken);
        }
        let nullifiers = select_digest(&mut b, counts, found.roots[1], was.nullifiers);
        let added: SumTargets = std::array::from_fn(|i| {
            let c = curve::keep_if(&mut b, counts.target, &ballot[i]);
            curve::add(&mut b, &sums[i], &c)
        });
        let ballots = b.add(was.ballots, counts.target);
        let added = hash_sums(&mut b, &added);
        let leaf = ElectionTargets { ballots, nullifiers, sums: added, ..was }.leaf(&mut b);
        let state = f.state_with(&mut b, leaf);
        f.finish_request(&mut b, state, &record);
        Self { data: b.build::<C>(), frame: f, was, sums, record, ballot, place }
    }

    pub fn prove(&self, step: &Step) -> Result<Proof> {
        let Kind::Forced { request, place } = &step.kind else { bail!("not a forced ballot") };
        let Request::Forced { ballot, .. } = request else { bail!("not a forced ballot") };
        let was = need_was(step)?;
        let mut pw = PartialWitness::new();
        self.frame.set(&mut pw, step)?;
        self.was.set(&mut pw, was)?;
        set_sums(&mut pw, &self.sums, &was.sums)?;
        set_words(&mut pw, &self.record, &request.record())?;
        set_sums(&mut pw, &self.ballot, ballot)?;
        self.place.set(&mut pw, place)?;
        prove(&self.data, pw)
    }
}

/// Ends an election: nothing changes it any more.
pub struct CloseCircuit {
    pub data: Circuit,
    frame: Frame,
    was: ElectionTargets,
}

impl CloseCircuit {
    pub fn build() -> Self {
        let mut b = Builder::new(inner_config());
        let f = Frame::new(&mut b);
        let mut was = ElectionTargets::new(&mut b);
        was.status = status(&mut b, Status::Open);
        let leaf = was.leaf(&mut b);
        f.is(&mut b, leaf);
        let closed = status(&mut b, Status::Closed);
        let leaf = ElectionTargets { status: closed, ..was }.leaf(&mut b);
        let state = f.state_with(&mut b, leaf);
        let kind = b.constant(F::from_canonical_u32(tag::CLOSE));
        f.finish_request(&mut b, state, &[kind, f.election]);
        Self { data: b.build::<C>(), frame: f, was }
    }

    pub fn prove(&self, step: &Step) -> Result<Proof> {
        ensure!(matches!(step.kind, Kind::Close), "not the end of an election");
        let was = need_was(step)?;
        let mut pw = PartialWitness::new();
        self.frame.set(&mut pw, step)?;
        self.was.set(&mut pw, was)?;
        prove(&self.data, pw)
    }
}

/// Reads a step proof's public inputs: (before, after, context).
pub fn step_claim(p: &Proof) -> (Digest, Digest, Digest) {
    let d = |i: usize| Digest { elements: p.public_inputs[i..i + 4].try_into().unwrap() };
    (d(0), d(4), d(8))
}

/// Whether a proof says what its step says.
pub fn proves(p: &Proof, s: &Step) -> bool {
    step_claim(p) == (s.before.digest(), s.after.digest(), context(s.domain, s.time))
}
