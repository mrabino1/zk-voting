//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! The L2 state and the steps that change it, computed natively. Each step returns what its
//! circuit needs (`Step`); `steps.rs` proves it.
//!
//! State: a tree of depth 32 with one leaf per election (`Election`), at the election's id.
//!
//! A batch carries a running value (`Run`) through its steps:
//! - `state`: the root of the elections tree.
//! - `data`: a hash chain over the records that L1 receives as calldata with the batch.
//! - `queue`: a hash chain over the requests made on L1. L1 keeps the same chain, so two values
//!   of it say which requests a batch has processed, in order, none left out.
//! - `phase`: a batch first applies requests (0), then counts ballots, election by election: 1 +
//!   the election whose count is still to be published, then `PUBLISHED`. It ends in phase 0 or
//!   `PUBLISHED`.
//! - `counted`: a hash chain over the nullifiers counted since the last publication.
//!
//! What L1 has is enough to rebuild this state (`L2State::replay`): rolls, requests and
//! nullifiers, and after every batch the encrypted sums. If an operator disappears, somebody
//! else can go on. The order inside a batch is fixed so that there is one way to read it.
//!
//! Every request on L1 has an effect that can always be proved, be it "nothing": no request can
//! stop the queue.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use anyhow::{ensure, Result};
use plonky2::field::types::Field;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};

use crate::config::{Digest, F};
use crate::ecgfp5::Point;
use crate::gadgets::{digest_of_words, hash, node};
use crate::sha::{element_bytes, words};
use crate::voter::{election_key, Ballot, CIPHERTEXTS, ROLL_DEPTH};

pub const ELECTION_DEPTH: usize = 32;
/// A nullifier's place is its upper 40 bits. Up to four share a place, which holds them all:
/// that a fifth finds no room happens once in 10^14 elections of 16 million ballots.
pub const NULLIFIER_DEPTH: usize = 40;
/// Roll entries registered at once: a subtree of the roll.
pub const PAGE_DEPTH: usize = 8;
pub const PAGE: usize = 1 << PAGE_DEPTH;
pub const PAGES: usize = 1 << (ROLL_DEPTH - PAGE_DEPTH);

pub const ZERO: Digest = Digest { elements: [F::ZERO; 4] };
/// Roots of the empty tree, by height.
pub fn empty(height: usize) -> Digest {
    static E: std::sync::OnceLock<Vec<Digest>> = std::sync::OnceLock::new();
    E.get_or_init(|| (0..NULLIFIER_DEPTH.max(ELECTION_DEPTH)).fold(vec![ZERO], |mut v, _| {
        let last = *v.last().unwrap();
        v.push(node(last, last));
        v
    }))[height]
}

pub fn root_over(leaf: Digest, index: u64, siblings: &[Digest]) -> Digest {
    siblings.iter().enumerate().fold(leaf, |h, (i, s)| if (index >> i) & 1 == 1 { node(*s, h) } else { node(h, *s) })
}

/// Poseidon(chain id, rollup address, L2 id): what ties proofs to one L2 of one contract.
pub fn domain(chain_id: u64, rollup: [u8; 20], l2_id: u32) -> Digest {
    let mut w = words(&chain_id.to_be_bytes());
    w.extend(words(&rollup));
    w.push(l2_id);
    hash(&w.into_iter().map(F::from_canonical_u32).collect::<Vec<_>>())
}

pub fn digest_bytes(d: Digest) -> [u8; 32] {
    d.elements.map(element_bytes).concat().try_into().unwrap()
}

/// As the circuits read 32 bytes from L1: eight bytes an element, mod p.
pub fn digest_from_bytes(b: &[u8; 32]) -> Digest {
    Digest { elements: digest_of_words(&words(b)) }
}

pub fn chain(previous: [u8; 32], record: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(previous);
    h.update(record);
    h.finalize().into()
}

// ------------------------------------------------------------------------ elections

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[repr(u8)]
pub enum Status {
    Open = 1,
    Closed = 2,
}

/// The sums of all ballots, option pair by option pair.
pub type Sums = [(Point, Point); CIPHERTEXTS];
pub const NO_BALLOTS: Sums = [(Point::NEUTRAL, Point::NEUTRAL); CIPHERTEXTS];

pub fn sums_limbs(s: &Sums) -> Vec<F> {
    crate::voter::ballot_limbs(s)
}

/// One election, as the state tree has it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Election {
    pub status: Status,
    pub start: u32,
    pub end: u32,
    pub ballots: u32,
    pub key: Digest,
    pub roll: Digest,
    pub nullifiers: Digest,
    pub sums: Sums,
}

impl Election {
    pub fn leaf(&self) -> Digest {
        let mut v = vec![
            F::from_canonical_u8(self.status as u8),
            F::from_canonical_u32(self.start),
            F::from_canonical_u32(self.end),
            F::from_canonical_u32(self.ballots),
        ];
        for d in [self.key, self.roll, self.nullifiers, hash(&sums_limbs(&self.sums))] {
            v.extend(d.elements);
        }
        hash(&v)
    }
}

/// The nullifiers at one place, in the order they came; 0 is free.
pub type Bucket = [u64; 4];

pub fn bucket_digest(b: &Bucket) -> Digest {
    Digest { elements: b.map(F::from_canonical_u64) }
}

pub fn place_of(nullifier: u64) -> u64 {
    nullifier >> (64 - NULLIFIER_DEPTH)
}

/// What a nullifier's place held before a step, and its path.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Place {
    pub bucket: Bucket,
    pub siblings: Vec<Digest>,
}

/// The nullifiers used in one election. The upper levels of the tree are stored, the rest
/// (nearly always a single bucket) is worked out when needed.
#[derive(Clone, Default)]
pub struct Nullifiers {
    buckets: BTreeMap<u64, Bucket>,
    count: usize,
    /// Nodes at `STORED` and above, by (height, index).
    nodes: HashMap<(u8, u64), Digest>,
}

const STORED: usize = 16;

impl Nullifiers {
    pub fn len(&self) -> usize {
        self.count
    }

    pub fn is_empty(&self) -> bool {
        self.count == 0
    }

    pub fn contains(&self, n: u64) -> bool {
        n != 0 && self.buckets.get(&place_of(n)).is_some_and(|b| b.contains(&n))
    }

    /// Whether a ballot with this nullifier can be counted.
    pub fn takes(&self, n: u64) -> bool {
        n != 0 && self.buckets.get(&place_of(n)).map_or(true, |b| !b.contains(&n) && b.contains(&0))
    }

    fn at(&self, height: usize, index: u64) -> Digest {
        if height >= STORED {
            return self.nodes.get(&(height as u8, index)).copied().unwrap_or_else(|| empty(height));
        }
        let first = index << height;
        let mut inside = self.buckets.range(first..first + (1 << height));
        match (inside.next(), inside.next()) {
            (None, _) => empty(height),
            (Some((&place, b)), None) => {
                let path: Vec<Digest> = (0..height).map(empty).collect();
                root_over(bucket_digest(b), place, &path)
            }
            _ => node(self.at(height - 1, index << 1), self.at(height - 1, (index << 1) | 1)),
        }
    }

    pub fn root(&self) -> Digest {
        self.at(NULLIFIER_DEPTH, 0)
    }

    pub fn place(&self, n: u64) -> Place {
        let p = place_of(n);
        Place {
            bucket: self.buckets.get(&p).copied().unwrap_or_default(),
            siblings: (0..NULLIFIER_DEPTH).map(|h| self.at(h, (p >> h) ^ 1)).collect(),
        }
    }

    /// Marks n as used and returns its place as it was. The caller has asked `takes`.
    pub fn insert(&mut self, n: u64) -> Place {
        assert!(self.takes(n), "this nullifier cannot be used");
        let was = self.place(n);
        let p = place_of(n);
        let bucket = self.buckets.entry(p).or_default();
        *bucket.iter_mut().find(|e| **e == 0).unwrap() = n;
        self.count += 1;
        let mut h = bucket_digest(bucket);
        for (i, s) in was.siblings.iter().enumerate() {
            h = if (p >> i) & 1 == 1 { node(*s, h) } else { node(h, *s) };
            if i + 1 >= STORED {
                self.nodes.insert((i as u8 + 1, p >> (i + 1)), h);
            }
        }
        was
    }
}

/// A tree of digests of which few are set: the elections, and the pages of a roll.
#[derive(Clone)]
pub struct Tree {
    depth: usize,
    /// The root of an untouched subtree at the leaves of this tree is `empty(base)`.
    base: usize,
    nodes: HashMap<(u8, u64), Digest>,
}

impl Tree {
    pub fn new(depth: usize, base: usize) -> Self {
        Self { depth, base, nodes: HashMap::new() }
    }

    fn at(&self, height: usize, index: u64) -> Digest {
        self.nodes.get(&(height as u8, index)).copied().unwrap_or_else(|| empty(self.base + height))
    }

    pub fn root(&self) -> Digest {
        self.at(self.depth, 0)
    }

    pub fn siblings(&self, index: u64) -> Vec<Digest> {
        (0..self.depth).map(|h| self.at(h, (index >> h) ^ 1)).collect()
    }

    pub fn set(&mut self, index: u64, value: Digest) {
        let mut h = value;
        self.nodes.insert((0, index), h);
        for i in 0..self.depth {
            let s = self.at(i, (index >> i) ^ 1);
            h = if (index >> i) & 1 == 1 { node(s, h) } else { node(h, s) };
            self.nodes.insert((i as u8 + 1, index >> (i + 1)), h);
        }
    }
}

/// The root over a page's entries; missing ones are zero.
pub fn page_root(entries: &[Digest]) -> Digest {
    let mut level: Vec<Digest> = (0..PAGE).map(|i| entries.get(i).copied().unwrap_or(ZERO)).collect();
    while level.len() > 1 {
        level = level.chunks(2).map(|p| node(p[0], p[1])).collect();
    }
    level[0]
}

/// The path of an entry within its page.
pub fn page_siblings(entries: &[Digest], index: usize) -> Vec<Digest> {
    let mut level: Vec<Digest> = (0..PAGE).map(|i| entries.get(i).copied().unwrap_or(ZERO)).collect();
    let mut out = Vec::with_capacity(PAGE_DEPTH);
    let mut at = index;
    while level.len() > 1 {
        out.push(level[at ^ 1]);
        level = level.chunks(2).map(|p| node(p[0], p[1])).collect();
        at >>= 1;
    }
    out
}

// ------------------------------------------------------------------------ requests from L1

/// The first word of every request and record.
pub mod tag {
    pub const CREATE: u32 = 1;
    pub const PAGE: u32 = 2;
    pub const FORCED: u32 = 3;
    pub const CLOSE: u32 = 4;
    /// The one kind of record in a batch's data; the lower bits count its nullifiers.
    pub const COUNT: u32 = 1 << 24;
}

/// What people ask on L1. L1 has checked: ids are consecutive, keys are in the group, layouts
/// are valid, pages come before the start, forced ballots have a valid proof and come within
/// the voting time, and an election is closed once, after its end.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum Request {
    Create { election: u32, start: u32, end: u32, joint_key: Point, options: u8, question_starts: u8 },
    /// Entries of the roll, `PAGE` at most, replacing what the page had.
    Page { election: u32, page: u32, entries: Vec<Digest> },
    Forced { election: u32, nullifier: u64, roll: Digest, key: Digest, ballot: Box<Ballot> },
    Close { election: u32 },
}

pub fn page_bytes(entries: &[Digest]) -> Vec<u8> {
    let mut v: Vec<u8> = entries.iter().flat_map(|e| digest_bytes(*e)).collect();
    v.resize(32 * PAGE, 0);
    v
}

impl Request {
    pub fn election(&self) -> u32 {
        match self {
            Request::Create { election, .. }
            | Request::Page { election, .. }
            | Request::Forced { election, .. }
            | Request::Close { election } => *election,
        }
    }

    /// What L1 adds to its queue chain.
    pub fn record(&self) -> Vec<u8> {
        let mut v = Vec::new();
        let mut word = |w: u32| v.extend(w.to_be_bytes());
        match self {
            Request::Create { election, start, end, joint_key, options, question_starts } => {
                [tag::CREATE, *election, *start, *end].into_iter().for_each(&mut word);
                word(((*options as u32) << 8) | *question_starts as u32);
                v.extend(joint_key.limbs().map(element_bytes).concat());
            }
            Request::Page { election, page, entries } => {
                [tag::PAGE, *election, *page].into_iter().for_each(&mut word);
                v.extend(Sha256::digest(page_bytes(entries)));
            }
            Request::Forced { election, nullifier, roll, key, ballot } => {
                [tag::FORCED, *election].into_iter().for_each(&mut word);
                v.extend(nullifier.to_be_bytes());
                for d in [*roll, *key, crate::voter::commitment(ballot)] {
                    v.extend(digest_bytes(d));
                }
            }
            Request::Close { election } => [tag::CLOSE, *election].into_iter().for_each(&mut word),
        }
        v
    }
}

// ------------------------------------------------------------------------ the running value

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Run {
    pub state: Digest,
    pub data: [u8; 32],
    pub queue: [u8; 32],
    pub phase: u64,
    pub counted: Digest,
}

/// The phase in which all counts are published. Above every election id.
pub const PUBLISHED: u64 = 1 << 33;

impl Run {
    pub fn digest(&self) -> Digest {
        let mut v = self.state.elements.to_vec();
        for w in words(&self.data).into_iter().chain(words(&self.queue)) {
            v.push(F::from_canonical_u32(w));
        }
        v.push(F::from_canonical_u64(self.phase));
        v.extend(self.counted.elements);
        hash(&v)
    }
}

/// Binds every proof of a batch to one L2 and one time.
pub fn context(domain: Digest, time: u32) -> Digest {
    let [a, b, c, d] = domain.elements;
    hash(&[a, b, c, d, F::from_canonical_u32(time)])
}

/// A ballot in a batch.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    pub nullifier: u64,
    pub ballot: Ballot,
}

/// One step of a batch with everything its circuit needs besides the ballots' proofs.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Step {
    pub domain: Digest,
    pub time: u32,
    pub before: Run,
    pub after: Run,
    pub election: u32,
    pub siblings: Vec<Digest>,
    /// The election before the step (`None` where there was none).
    pub was: Option<Election>,
    pub kind: Kind,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Kind {
    /// Ordinary ballots, each with the place of its nullifier.
    Ballots { entries: Vec<Entry>, places: Vec<Place>, slots: usize },
    /// The nullifiers counted since the last publication, and the encrypted sums.
    Publish { nullifiers: Vec<u64>, slots: usize },
    Create { request: Request },
    Page { request: Request, old_page: Digest, siblings: Vec<Digest> },
    Forced { request: Request, place: Place },
    Close,
}

// ------------------------------------------------------------------------ the state

#[derive(Clone)]
struct Open {
    election: Election,
    pages: Tree,
    used: Nullifiers,
}

/// An election with its path to the state: whoever has the 32 bytes of the state from L1 can
/// check everything about the election with it. A voter's device does so before it votes, a
/// guardian's before it opens anything.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Evidence {
    pub id: u32,
    pub election: Election,
    pub siblings: Vec<Digest>,
}

impl Evidence {
    /// The state that this election is in.
    pub fn state(&self) -> Digest {
        root_over(self.election.leaf(), self.id as u64, &self.siblings)
    }
}

/// The elections at one moment, without their nullifiers.
#[derive(Clone)]
pub struct Elections {
    all: BTreeMap<u32, Election>,
    tree: Tree,
}

impl Elections {
    pub fn evidence(&self, id: u32) -> Option<Evidence> {
        let election = self.all.get(&id)?.clone();
        Some(Evidence { id, election, siblings: self.tree.siblings(id as u64) })
    }
}

/// Everything an operator keeps for one L2.
#[derive(Clone)]
pub struct L2State {
    pub domain: Digest,
    elections: BTreeMap<u32, Open>,
    tree: Tree,
    pub run: Run,
    /// What `run.counted` is the chain of.
    unpublished: Vec<u64>,
}

/// The chain over no records or requests.
pub const START: [u8; 32] = [0; 32];

impl L2State {
    pub fn new(domain: Digest) -> Self {
        let tree = Tree::new(ELECTION_DEPTH, 0);
        let run = Run { state: tree.root(), data: START, queue: START, phase: 0, counted: ZERO };
        Self { domain, elections: BTreeMap::new(), tree, run, unpublished: vec![] }
    }

    pub fn election(&self, id: u32) -> Option<&Election> {
        self.elections.get(&id).map(|o| &o.election)
    }

    /// The elections as they are now.
    pub fn elections(&self) -> Elections {
        Elections { all: self.elections.iter().map(|(id, o)| (*id, o.election.clone())).collect(), tree: self.tree.clone() }
    }

    pub fn used(&self, id: u32) -> Option<&Nullifiers> {
        self.elections.get(&id).map(|o| &o.used)
    }

    /// Starts a batch: no records yet, requests first.
    pub fn begin(&mut self) {
        assert!(matches!(self.run.phase, 0 | PUBLISHED), "the last batch did not publish its count");
        self.run.data = START;
        self.run.phase = 0;
    }

    fn step(&mut self, time: u32, id: u32, kind: Kind, was: Option<Election>, f: impl FnOnce(&mut Run)) -> Step {
        let before = self.run;
        let siblings = self.tree.siblings(id as u64);
        if let Some(o) = self.elections.get(&id) {
            self.tree.set(id as u64, o.election.leaf());
        }
        self.run.state = self.tree.root();
        f(&mut self.run);
        Step { domain: self.domain, time, before, after: self.run, election: id, siblings, was, kind }
    }

    /// Whether these ballots can go into a batch of this time, in this order.
    pub fn check_ballots(&self, time: u32, id: u32, entries: &[Entry]) -> Result<()> {
        let o = self.elections.get(&id).ok_or_else(|| anyhow::anyhow!("unknown election {id}"))?;
        let e = &o.election;
        ensure!(e.status == Status::Open, "election {id} is closed");
        ensure!(e.start <= time && time < e.end, "election {id} does not take ballots at {time}");
        let mut seen = BTreeSet::new();
        for b in entries {
            ensure!(o.used.takes(b.nullifier) && seen.insert(b.nullifier), "a nullifier is used twice");
        }
        Ok(())
    }

    /// Counts ordinary ballots of one election. `slots` is the size of the circuit.
    pub fn ballots(&mut self, time: u32, id: u32, entries: Vec<Entry>, slots: usize) -> Result<Step> {
        ensure!(!entries.is_empty() && entries.len() <= slots, "1 to {slots} ballots a step");
        self.check_ballots(time, id, &entries)?;
        let waiting = id as u64 + 1;
        ensure!([0, PUBLISHED, waiting].contains(&self.run.phase), "publish the other election's count first");
        let o = self.elections.get_mut(&id).unwrap();
        let was = Some(o.election.clone());
        let mut counted = self.run.counted;
        let mut places = Vec::with_capacity(entries.len());
        for b in &entries {
            places.push(o.used.insert(b.nullifier));
            add_ballot(&mut o.election, &b.ballot);
            counted = count_nullifier(counted, b.nullifier);
        }
        o.election.nullifiers = o.used.root();
        self.unpublished.extend(entries.iter().map(|b| b.nullifier));
        Ok(self.step(time, id, Kind::Ballots { entries, places, slots }, was, |r| {
            r.phase = waiting;
            r.counted = counted;
        }))
    }

    /// Publishes the count of the election that was just counted: the nullifiers since the last
    /// publication and the encrypted sums. `slots` is the size of the circuit.
    pub fn publish(&mut self, time: u32, slots: usize) -> Result<Step> {
        ensure!(![0, PUBLISHED].contains(&self.run.phase), "nothing to publish");
        let id = (self.run.phase - 1) as u32;
        ensure!(self.unpublished.len() <= slots, "at most {slots} ballots a publication");
        let e = self.elections[&id].election.clone();
        let nullifiers = std::mem::take(&mut self.unpublished);
        let record = count_record(id, &e, &nullifiers, slots);
        Ok(self.step(time, id, Kind::Publish { nullifiers, slots }, Some(e), |r| {
            r.data = chain(r.data, &record);
            r.phase = PUBLISHED;
            r.counted = ZERO;
        }))
    }

    /// Applies the next request of the L1 queue. It cannot fail for a request that L1 took.
    pub fn request(&mut self, time: u32, request: Request) -> Result<Step> {
        ensure!(self.run.phase == 0, "requests come before ballots");
        let id = request.election();
        let record = request.record();
        let was = self.election(id).cloned();
        let kind = match &request {
            Request::Create { start, end, joint_key, options, question_starts, .. } => {
                ensure!(was.is_none(), "election {id} exists");
                let election = Election {
                    status: Status::Open,
                    start: *start,
                    end: *end,
                    ballots: 0,
                    key: election_key(*joint_key, *options as usize, *question_starts),
                    roll: empty(ROLL_DEPTH),
                    nullifiers: empty(NULLIFIER_DEPTH),
                    sums: NO_BALLOTS,
                };
                let pages = Tree::new(ROLL_DEPTH - PAGE_DEPTH, PAGE_DEPTH);
                self.elections.insert(id, Open { election, pages, used: Nullifiers::default() });
                Kind::Create { request }
            }
            Request::Page { page, entries, .. } => {
                let o = self.open(id)?;
                ensure!(o.election.status == Status::Open, "election {id} is closed");
                ensure!((*page as usize) < PAGES && entries.len() <= PAGE, "no such page");
                let (old_page, siblings) = (o.pages.at(0, *page as u64), o.pages.siblings(*page as u64));
                o.pages.set(*page as u64, page_root(entries));
                o.election.roll = o.pages.root();
                Kind::Page { request, old_page, siblings }
            }
            Request::Forced { nullifier, roll, key, ballot, .. } => {
                let o = self.open(id)?;
                let e = &mut o.election;
                let counts = o.used.takes(*nullifier) && e.status == Status::Open && e.roll == *roll && e.key == *key;
                let place = if counts { o.used.insert(*nullifier) } else { o.used.place(*nullifier) };
                if counts {
                    add_ballot(e, ballot);
                    e.nullifiers = o.used.root();
                }
                Kind::Forced { request, place }
            }
            Request::Close { .. } => {
                let o = self.open(id)?;
                ensure!(o.election.status == Status::Open, "election {id} is closed");
                o.election.status = Status::Closed;
                Kind::Close
            }
        };
        Ok(self.step(time, id, kind, was, |r| r.queue = chain(r.queue, &record)))
    }

    fn open(&mut self, id: u32) -> Result<&mut Open> {
        self.elections.get_mut(&id).ok_or_else(|| anyhow::anyhow!("unknown election {id}"))
    }
}

fn add_ballot(e: &mut Election, ballot: &Ballot) {
    e.ballots += 1;
    for (sum, c) in e.sums.iter_mut().zip(ballot) {
        *sum = (sum.0.add(c.0), sum.1.add(c.1));
    }
}

/// The next value of `Run::counted`.
pub fn count_nullifier(counted: Digest, n: u64) -> Digest {
    let [a, b, c, d] = counted.elements;
    hash(&[a, b, c, d, F::from_canonical_u64(n)])
}

/// The bytes of a record before its nullifiers: three words and eight points of 40 bytes.
pub const COUNT_HEAD: usize = 12 + 80 * CIPHERTEXTS;

/// What L1 receives of a count: how many nullifiers, the election, all its ballots so far, the
/// encrypted sums, and the nullifiers (8 bytes each, zeros up to `slots`).
pub fn count_record(id: u32, e: &Election, nullifiers: &[u64], slots: usize) -> Vec<u8> {
    let mut v = Vec::with_capacity(COUNT_HEAD + 8 * slots);
    for w in [tag::COUNT | nullifiers.len() as u32, id, e.ballots] {
        v.extend(w.to_be_bytes());
    }
    for (c1, c2) in &e.sums {
        for p in [c1, c2] {
            v.extend(p.encode().0.map(element_bytes).concat());
        }
    }
    v.extend(nullifiers.iter().flat_map(|n| n.to_be_bytes()));
    v.resize(COUNT_HEAD + 8 * slots, 0);
    v
}

/// The election and the nullifiers of a record.
pub fn read_count(record: &[u8]) -> Result<(u32, Vec<u64>)> {
    ensure!(record.len() >= COUNT_HEAD, "a record is too short");
    let w = |i: usize| u32::from_be_bytes(record[4 * i..4 * i + 4].try_into().unwrap());
    let n = (w(0) & 0xff_ffff) as usize;
    ensure!(w(0) & 0xff00_0000 == tag::COUNT && record.len() >= COUNT_HEAD + 8 * n, "not a record of a count");
    let nullifiers = record[COUNT_HEAD..].chunks_exact(8).take(n).map(|c| u64::from_be_bytes(c.try_into().unwrap()));
    Ok((w(1), nullifiers.collect()))
}

impl L2State {
    /// Repeats a batch from what L1 has of it: its requests and its records.
    pub fn replay(&mut self, time: u32, requests: Vec<Request>, records: &[Vec<u8>]) -> Result<()> {
        self.begin();
        for r in requests {
            self.request(time, r)?;
        }
        for record in records {
            let (id, nullifiers) = read_count(record)?;
            let o = self.open(id)?;
            for n in nullifiers {
                ensure!(o.used.takes(n), "a nullifier is used twice");
                o.used.insert(n);
            }
            o.election.nullifiers = o.used.root();
            o.election.ballots = u32::from_be_bytes(record[8..12].try_into().unwrap());
            ensure!(o.election.ballots as usize == o.used.len(), "ballots and nullifiers differ");
            for (i, p) in record[12..COUNT_HEAD].chunks(40).enumerate() {
                let limbs = std::array::from_fn(|k| u64::from_be_bytes(p[8 * k..8 * k + 8].try_into().unwrap()));
                let limbs = limbs.map(|v: u64| F::from_noncanonical_u64(v));
                let p = Point::decode(plonky2::field::extension::quintic::QuinticExtension(limbs))
                    .ok_or_else(|| anyhow::anyhow!("a sum is not a point of the group"))?;
                let sum = &mut o.election.sums[i / 2];
                *(if i % 2 == 0 { &mut sum.0 } else { &mut sum.1 }) = p;
            }
            let leaf = o.election.leaf();
            self.tree.set(id as u64, leaf);
            self.run = Run { state: self.tree.root(), data: chain(self.run.data, record), phase: PUBLISHED, ..self.run };
        }
        Ok(())
    }
}

/// What a batch commits to on L1 (`ZkVotingRollupV2.commitBatch`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BatchClaim {
    pub chain_id: u64,
    pub rollup: [u8; 20],
    pub l2_id: u32,
    pub number: u64,
    pub time: u32,
    pub state: [Digest; 2],
    pub queue: [[u8; 32]; 2],
    pub data: [u8; 32],
}

impl BatchClaim {
    pub fn bytes(&self) -> Vec<u8> {
        let mut v = place(self.chain_id, self.rollup, self.l2_id);
        v.extend(self.number.to_be_bytes());
        v.extend(self.time.to_be_bytes());
        for d in self.state {
            v.extend(digest_bytes(d));
        }
        for b in [self.queue[0], self.queue[1], self.data] {
            v.extend(b);
        }
        v
    }

    pub fn commitment(&self) -> [u8; 32] {
        claim_hash(&self.bytes())
    }
}

/// chain id (8), contract (20), L2 id (4): how every claim starts.
pub fn place(chain_id: u64, rollup: [u8; 20], l2_id: u32) -> Vec<u8> {
    [&chain_id.to_be_bytes()[..], &rollup, &l2_id.to_be_bytes()].concat()
}

/// SHA-256 with the top three bits cleared, so that it also fits a pairing curve's field.
pub fn claim_hash(message: &[u8]) -> [u8; 32] {
    let mut h: [u8; 32] = Sha256::digest(message).into();
    h[0] &= 0x1f;
    h
}

/// A number that a ballot proof can have as its nullifier: an element, not 0.
pub fn is_nullifier(n: u64) -> bool {
    n != 0 && n < <F as plonky2::field::types::Field64>::ORDER
}

#[cfg(test)]
mod tests {
    use super::*;
    use plonky2::field::types::{PrimeField64, Sample};

    /// The compact trees give the same roots and paths as hashing everything.
    #[test]
    fn compact_trees_are_ordinary_trees() {
        let mut t = Nullifiers::default();
        assert_eq!(t.root(), empty(NULLIFIER_DEPTH));
        let near = 0x1234_5678_9abc_def0u64;
        // Four at one place, one next to it, one that shares only the stored part of its path.
        let mut all = vec![near, near ^ 1, near ^ 2, near ^ 3, near ^ (1 << 24), near ^ (1 << 45), 5, u64::MAX >> 1];
        all.extend((0..30).map(|_| F::rand().to_canonical_u64()));
        for n in all {
            let before = t.root();
            assert!(t.takes(n) && !t.contains(n));
            let was = t.insert(n);
            assert_eq!(root_over(bucket_digest(&was.bucket), place_of(n), &was.siblings), before);
            let now = t.place(n);
            assert_eq!(was.siblings, now.siblings);
            assert_eq!(root_over(bucket_digest(&now.bucket), place_of(n), &now.siblings), t.root());
            assert!(!t.takes(n) && t.contains(n));
        }
        assert_eq!(t.len(), 38);
        assert_eq!(t.place(near).bucket, [near, near ^ 1, near ^ 2, near ^ 3]);
        assert!(!t.takes(near ^ 4), "a place holds four");
        assert!(!t.takes(0) && !t.contains(0));
        let mut e = Tree::new(32, 0);
        for i in [0u64, 1, 7, u32::MAX as u64] {
            let v = Digest::rand();
            let siblings = e.siblings(i);
            assert_eq!(root_over(ZERO, i, &siblings), e.root());
            e.set(i, v);
            assert_eq!(root_over(v, i, &siblings), e.root());
        }
    }

    /// A roll of pages is one tree of depth 24 over all entries.
    #[test]
    fn pages_make_one_roll() {
        let entries: Vec<Digest> = (0..300).map(|_| Digest::rand()).collect();
        let mut pages = Tree::new(ROLL_DEPTH - PAGE_DEPTH, PAGE_DEPTH);
        assert_eq!(pages.root(), empty(ROLL_DEPTH));
        for (i, p) in entries.chunks(PAGE).enumerate() {
            pages.set(i as u64, page_root(p));
        }
        for i in [0usize, 5, 255, 256, 299] {
            let page = i / PAGE;
            let inside = &entries[page * PAGE..entries.len().min((page + 1) * PAGE)];
            let path = [page_siblings(inside, i % PAGE), pages.siblings(page as u64)].concat();
            assert_eq!(root_over(entries[i], i as u64, &path), pages.root());
        }
    }
}
