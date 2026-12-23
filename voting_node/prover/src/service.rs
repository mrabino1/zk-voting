//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! What an operator of an L2 runs next to its Node process (`voting_node/l2/rollup/v2`): the L2
//! state, the ballots that wait, and the proofs. A line of JSON is a request, a line of JSON is
//! its answer; `id` says which. Values are hex (`wire.rs`).
//!
//!   status                          what is there
//!   request  index, kind, ...       the next request from L1 (kinds: create, page, forced, close)
//!   ballot   ballot, proof, time    a voter's ballot; answered once its proof is checked
//!   seal     time, atLeast, requestsOnly   makes a batch of the requests and ballots that wait,
//!                                   or null; its proof is made in the background. Of an election
//!                                   with fewer than `atLeast` ballots waiting it takes none
//!                                   before its last second: L1 gets the sums before and after,
//!                                   and the difference should not be one person's ballot
//!   batch    number                 a batch, as `seal` gave it
//!   proof    number                 a batch's proof, when there is one
//!   prove    number                 tries again to prove a batch that failed
//!   settled  number                 L1 has accepted batches up to here: forget their ballots
//!   blur                            the ballots since the last time get files with new, equal times
//!   unseal   number                 L1 will not take this batch: undo it and those after it
//!   import   time, requests, records   a batch that somebody else committed, from L1's data
//!   election election               its state; `roll election page` a page of its roll
//!   evidence election, number       the election after that batch, with its path to the state
//!   find     election, nullifier    where a ballot is
//!   nullifiers election, number     all that have voted up to that batch
//!   keys     ceremony, threshold, dealings   the election's keys, and the ceremony's fingerprint
//!   share    election, number, keys, share   checks one guardian's part
//!   open     election, number, leastBallots, keys, shares   the totals, and their proof
//!   force    ballot, proof          the proof with which a voter can go to L1 directly
//!
//! Besides answers it sends events: {"event": "proved" | "failed", "number": n}.
//!
//! On disk (`dir`, readable by its owner only): `requests` and `batches` hold what L1 has
//! anyway; `ballots/` one file for each ballot whose batch is not settled. The file is deleted
//! then, so nobody can later take the encrypted ballots from here. No time is written next to a
//! ballot, and a batch has its ballots in the order of their nullifiers.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use anyhow::{anyhow, bail, ensure, Context, Result};
use serde_json::{json, Value};

use crate::config::{Digest, VoterProof};
use crate::forced::{ballot_bytes, forced_claim};
use crate::guardian::{ceremony_digest, Keys};
use crate::pipeline::{Done, Job, Pool, PUBLISH, SLOTS};
use crate::state::*;
use crate::tally::Closed;
use crate::voter::{commitment, election_key, Ballot, VoterCircuit, VoterClaim, ROLL_DEPTH};
use crate::wire::*;

/// Up to this many ballots go into small steps; more fill a big one faster.
const SMALL_STEPS_UP_TO: usize = 36;

pub struct Options {
    pub chain_id: u64,
    pub rollup: [u8; 20],
    pub l2_id: u32,
    pub dir: PathBuf,
    /// Ballots in one batch. L1 gets 8 bytes for each, in one transaction of at most 128 KB.
    pub batch_ballots: usize,
}

/// What a ballot of an election must fit, with every request applied that L1 has.
struct View {
    start: u32,
    end: u32,
    key: Digest,
    pages: Tree,
    entries: BTreeMap<u32, Vec<Digest>>,
    joint_key: crate::ecgfp5::Point,
    layout: (u8, u8),
    closed: bool,
}

#[derive(Clone, Debug, PartialEq)]
enum Stage {
    Proving,
    Proved,
    Failed(String),
    Settled,
}

struct Batch {
    time: u32,
    first_request: usize,
    requests: usize,
    records: Vec<Vec<u8>>,
    claim: BatchClaim,
    stage: Stage,
    /// Tells the proof of this batch from that of an undone batch with the same number.
    serial: u64,
    /// The elections after it. Kept from the last settled batch on.
    elections: Option<Arc<Elections>>,
}

struct Inner {
    state: L2State,
    requests: Vec<Request>,
    next_request: usize,
    views: HashMap<u32, View>,
    /// Ballots that wait for a batch: the roll they were made for.
    waiting: BTreeMap<(u32, u64), Digest>,
    /// Those of them that came since the last `blur`.
    fresh: Vec<(u32, u64)>,
    batches: Vec<Batch>,
    serial: u64,
}

pub type Events = Arc<dyn Fn(Value) + Send + Sync>;

#[derive(Clone)]
pub struct Service(Arc<Shared>);

struct Shared {
    options: Options,
    domain: Digest,
    voter: Arc<VoterCircuit>,
    pool: Option<Pool>,
    inner: Mutex<Inner>,
    events: Events,
}

fn write_private(path: &Path, content: &[u8]) -> Result<()> {
    let tmp = path.with_extension("tmp");
    let mut f = OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp)?;
    f.write_all(content)?;
    f.sync_data()?;
    // The time a ballot came in would say when its voter was online.
    f.set_modified(std::time::SystemTime::UNIX_EPOCH)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

fn append_line(path: &Path, line: &Value) -> Result<()> {
    let mut f = OpenOptions::new().append(true).create(true).mode(0o600).open(path)?;
    f.write_all(format!("{line}\n").as_bytes())?;
    Ok(f.sync_data()?)
}

fn lines(path: &Path) -> Result<Vec<Value>> {
    if !path.exists() {
        return Ok(vec![]);
    }
    let text = fs::read_to_string(path)?;
    let mut out = Vec::new();
    for (i, line) in text.lines().enumerate() {
        match serde_json::from_str(line) {
            Ok(v) => out.push(v),
            // A line that was being written when the machine stopped.
            Err(_) if i + 1 == text.lines().count() && !text.ends_with('\n') => break,
            Err(e) => bail!("{}: line {}: {e}", path.display(), i + 1),
        }
    }
    Ok(out)
}

pub fn parse_request(v: &Value) -> Result<Request> {
    let election = small(v, "election")?;
    Ok(match text(v, "kind")? {
        "create" => Request::Create {
            election,
            start: small(v, "start")?,
            end: small(v, "end")?,
            joint_key: parse_point(text(v, "jointKey")?)?,
            options: number(v, "options")?.try_into()?,
            question_starts: number(v, "questionStarts")?.try_into()?,
        },
        "page" => {
            let b = unhex(text(v, "entries")?)?;
            ensure!(b.len() % 32 == 0 && b.len() <= 32 * PAGE, "a page has at most {PAGE} entries of 32 bytes");
            let entries = b.chunks(32).map(|c| digest_from_bytes(c.try_into().unwrap())).collect();
            Request::Page { election, page: small(v, "page")?, entries }
        }
        "forced" => Request::Forced {
            election,
            nullifier: u64::from_be_bytes(bytes(v, "nullifier")?),
            roll: digest(v, "roll")?,
            key: digest(v, "key")?,
            ballot: Box::new(parse_ballot(&bytes::<640>(v, "ballot")?)?),
        },
        "close" => Request::Close { election },
        other => bail!("unknown kind of request: {other}"),
    })
}

impl Inner {
    fn new(domain: Digest) -> Self {
        Self {
            state: L2State::new(domain),
            requests: vec![],
            next_request: 0,
            views: HashMap::new(),
            waiting: BTreeMap::new(),
            fresh: vec![],
            batches: vec![],
            serial: 0,
        }
    }

    /// Checks a request against what is known, and keeps it for a batch.
    fn learn(&mut self, r: Request) -> Result<()> {
        let id = r.election();
        if let Request::Create { start, end, joint_key, options, question_starts, .. } = &r {
            ensure!(!self.views.contains_key(&id), "election {id} exists");
            let view = View {
                start: *start,
                end: *end,
                key: election_key(*joint_key, *options as usize, *question_starts),
                pages: Tree::new(ROLL_DEPTH - PAGE_DEPTH, PAGE_DEPTH),
                entries: BTreeMap::new(),
                joint_key: *joint_key,
                layout: (*options, *question_starts),
                closed: false,
            };
            self.views.insert(id, view);
        }
        let view = self.views.get_mut(&id).ok_or_else(|| anyhow!("unknown election {id}"))?;
        match &r {
            Request::Page { page, entries, .. } => {
                ensure!((*page as usize) < PAGES && !view.closed, "no such page");
                view.pages.set(*page as u64, page_root(entries));
                view.entries.insert(*page, entries.clone());
            }
            Request::Close { .. } => {
                ensure!(!view.closed, "election {id} is closed");
                view.closed = true;
            }
            _ => {}
        }
        self.requests.push(r);
        Ok(())
    }

    fn last_claim(&self) -> ([u8; 32], Digest) {
        self.batches.last().map_or((START, L2State::new(ZERO).run.state), |b| (b.claim.queue[1], b.claim.state[1]))
    }
}

/// One batch's changes: its steps, and which waiting ballots are in each.
struct Made {
    steps: Vec<Step>,
    ballots: Vec<Vec<(u32, u64)>>,
}

impl Service {
    pub fn open(options: Options, voter: Arc<VoterCircuit>, pool: Option<Pool>, events: Events) -> Result<Self> {
        fs::create_dir_all(options.dir.join("ballots"))?;
        fs::create_dir_all(options.dir.join("proofs"))?;
        let d = domain(options.chain_id, options.rollup, options.l2_id);
        let place = json!({ "place": hex(&place(options.chain_id, options.rollup, options.l2_id)) });
        let file = options.dir.join("place");
        match lines(&file)?.first() {
            Some(p) => ensure!(*p == place, "{} belongs to another L2", options.dir.display()),
            None => append_line(&file, &place)?,
        }
        let shared = Shared { options, domain: d, voter, pool, inner: Mutex::new(Inner::new(d)), events };
        let service = Self(Arc::new(shared));
        service.load()?;
        Ok(service)
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn file(&self, name: &str) -> PathBuf {
        self.0.options.dir.join(name)
    }

    fn ballot_file(&self, (election, n): (u32, u64)) -> PathBuf {
        self.0.options.dir.join("ballots").join(format!("{election}-{n:016x}"))
    }

    fn proof_file(&self, number: u64) -> PathBuf {
        self.0.options.dir.join("proofs").join(number.to_string())
    }

    fn read_ballot(&self, at: (u32, u64)) -> Result<Ballot> {
        let mut b = [0u8; 640];
        let path = self.ballot_file(at);
        File::open(&path).and_then(|mut f| f.read_exact(&mut b)).with_context(|| path.display().to_string())?;
        parse_ballot(&b)
    }

    fn read_proof(&self, at: (u32, u64)) -> Result<VoterProof> {
        let b = fs::read(self.ballot_file(at))?;
        VoterProof::from_bytes(b[640..].to_vec(), &self.0.voter.data.common)
    }

    // -------------------------------------------------------------- start

    fn load(&self) -> Result<()> {
        let mut inner = self.lock();
        for v in lines(&self.file("requests"))? {
            inner.learn(parse_request(&v)?)?;
        }
        for entry in fs::read_dir(self.file("ballots"))? {
            let name = entry?.file_name().into_string().unwrap_or_default();
            let Some((e, n)) = name.split_once('-') else { continue };
            let (Ok(e), Ok(n)) = (e.parse(), u64::from_str_radix(n, 16)) else { continue };
            let claim = VoterClaim::of(&self.read_proof((e, n)).with_context(|| name.clone())?.public_inputs);
            inner.waiting.insert((e, n), claim.roll);
        }
        let settled = lines(&self.file("settled"))?.last().and_then(Value::as_u64).unwrap_or(0);
        for v in lines(&self.file("batches"))? {
            let number = inner.batches.len() as u64 + 1;
            ensure!(number == self::number(&v, "number")?, "batches: number {number} is missing");
            let (time, requests) = (small(&v, "time")?, number_of(&v, "requests")?);
            let records = records_of(&v)?;
            let proved = self.proof_file(number).exists();
            if number <= settled || proved {
                self.replay(&mut inner, time, requests, records, if number <= settled { Stage::Settled } else { Stage::Proved })?;
            } else {
                let made = self.apply_again(&mut inner, time, requests, &records)?;
                self.prove(&inner, number, made);
            }
            ensure!(hex(&inner.batches.last().unwrap().claim.commitment()) == text(&v, "commitment")?, "batch {number} differs");
        }
        Ok(())
    }

    // -------------------------------------------------------------- batches

    fn push(&self, inner: &mut Inner, time: u32, requests: usize, records: Vec<Vec<u8>>, stage: Stage) {
        let (queue, state) = inner.last_claim();
        let o = &self.0.options;
        let claim = BatchClaim {
            chain_id: o.chain_id,
            rollup: o.rollup,
            l2_id: o.l2_id,
            number: inner.batches.len() as u64 + 1,
            time,
            state: [state, inner.state.run.state],
            queue: [queue, inner.state.run.queue],
            data: inner.state.run.data,
        };
        for at in ballots_in(&records) {
            inner.waiting.remove(&at);
        }
        inner.serial += 1;
        let serial = inner.serial;
        let elections = Some(Arc::new(inner.state.elections()));
        // What came before a settled batch is over.
        if stage == Stage::Settled {
            if let Some(b) = inner.batches.last_mut() {
                b.elections = None;
            }
        }
        inner.batches.push(Batch { time, first_request: inner.next_request, requests, records, claim, stage, serial, elections });
        inner.next_request += requests;
    }

    /// An election after batch `number`.
    fn evidence(inner: &Inner, id: u32, number: u64) -> Result<Evidence> {
        let b = (number as usize).checked_sub(1).and_then(|i| inner.batches.get(i));
        let elections = b.and_then(|b| b.elections.as_ref()).ok_or_else(|| anyhow!("batch {number} is not kept here"))?;
        elections.evidence(id).ok_or_else(|| anyhow!("the election is not in a batch yet"))
    }

    fn take_requests(inner: &Inner, n: usize) -> Result<Vec<Request>> {
        let r = inner.requests.get(inner.next_request..inner.next_request + n);
        Ok(r.ok_or_else(|| anyhow!("a batch has requests that are not known here"))?.to_vec())
    }

    /// Adds a batch from what L1 has of it.
    fn replay(&self, inner: &mut Inner, time: u32, requests: usize, records: Vec<Vec<u8>>, stage: Stage) -> Result<()> {
        let r = Self::take_requests(inner, requests)?;
        inner.state.replay(time, r, &records)?;
        self.push(inner, time, requests, records, stage);
        Ok(())
    }

    /// Makes a batch from requests, and from the ballots that `choose` gives once the requests
    /// are applied (sorted by election and nullifier). None if both are empty.
    fn apply(
        &self,
        inner: &mut Inner,
        time: u32,
        requests: usize,
        choose: impl FnOnce(&mut Inner) -> Vec<(u32, u64)>,
    ) -> Result<Option<Made>> {
        let mut made = Made { steps: vec![], ballots: vec![] };
        let mut records = vec![];
        let queue = Self::take_requests(inner, requests)?;
        inner.state.begin();
        for r in queue {
            made.steps.push(inner.state.request(time, r)?);
            made.ballots.push(vec![]);
        }
        let ballots = choose(inner);
        if made.steps.is_empty() && ballots.is_empty() {
            return Ok(None);
        }
        let state = &mut inner.state;
        for of_one in ballots.chunk_by(|a, b| a.0 == b.0) {
            let id = of_one[0].0;
            for together in of_one.chunks(PUBLISH[0]) {
                let mut rest = together;
                while !rest.is_empty() {
                    let slots = if rest.len() > SMALL_STEPS_UP_TO { SLOTS[0] } else { SLOTS[1] };
                    let (now, later) = rest.split_at(rest.len().min(slots));
                    rest = later;
                    let entry = |at: &(u32, u64)| Ok(Entry { nullifier: at.1, ballot: self.read_ballot(*at)? });
                    let entries = now.iter().map(entry).collect::<Result<_>>()?;
                    made.steps.push(state.ballots(time, id, entries, slots)?);
                    made.ballots.push(now.to_vec());
                }
                let slots = if together.len() > PUBLISH[1] { PUBLISH[0] } else { PUBLISH[1] };
                made.steps.push(state.publish(time, slots)?);
                made.ballots.push(vec![]);
                let nullifiers: Vec<u64> = together.iter().map(|b| b.1).collect();
                records.push(count_record(id, state.election(id).unwrap(), &nullifiers, slots));
            }
        }
        self.push(inner, time, requests, records, Stage::Proving);
        Ok(Some(made))
    }

    /// As `apply`, for a batch whose ballots are known.
    fn apply_again(&self, inner: &mut Inner, time: u32, requests: usize, records: &[Vec<u8>]) -> Result<Made> {
        let made = self.apply(inner, time, requests, |_| ballots_in(records))?;
        ensure!(inner.batches.last().is_some_and(|b| b.records == records), "a batch comes out differently");
        made.ok_or_else(|| anyhow!("an empty batch"))
    }

    fn seal(&self, time: u32, at_least: usize, requests_only: bool) -> Result<Value> {
        let mut inner = self.lock();
        let in_time = |inner: &Inner, id: u32| inner.views.get(&id).is_some_and(|v| time < v.end);
        // All requests, but the end of an election waits for the ballots that came in before it.
        let waits = |r: &Request| match r {
            Request::Close { election } => {
                !requests_only && in_time(&inner, *election) && inner.waiting.keys().any(|k| k.0 == *election)
            }
            _ => false,
        };
        let queue = &inner.requests[inner.next_request..];
        let requests = queue.iter().position(waits).unwrap_or(queue.len());
        let mut dropped = vec![];
        let made = self.apply(&mut inner, time, requests, |inner| {
            let mut chosen = vec![];
            let mut company: HashMap<u32, usize> = HashMap::new();
            inner.waiting.keys().for_each(|k| *company.entry(k.0).or_default() += 1);
            for (at, roll) in inner.waiting.iter().filter(|_| !requests_only) {
                let view = &inner.views[&at.0];
                let alone = company[&at.0] < at_least && time + 1 < view.end;
                let election = inner.state.election(at.0);
                let reason = if view.closed && !in_time(inner, at.0) {
                    "the election is over"
                } else if inner.state.used(at.0).is_some_and(|u| !u.takes(at.1)) {
                    "this nullifier has voted"
                } else if *roll != view.pages.root() {
                    "made for another roll"
                } else {
                    // The election, or a page of its roll, may still wait behind another request.
                    let ready = election.is_some_and(|e| e.roll == *roll && e.start <= time && time < e.end);
                    if ready && !alone && chosen.len() < self.0.options.batch_ballots {
                        chosen.push(*at);
                    }
                    continue;
                };
                dropped.push((*at, reason));
            }
            chosen
        });
        for (at, _) in &dropped {
            inner.waiting.remove(at);
            let _ = fs::remove_file(self.ballot_file(*at));
        }
        let dropped: Vec<Value> = dropped
            .iter()
            .map(|((e, n), why)| json!({ "election": e, "nullifier": nullifier_hex(*n), "reason": why }))
            .collect();
        let made = match made {
            Ok(Some(made)) => made,
            Ok(None) => return Ok(json!({ "batch": null, "dropped": dropped })),
            Err(e) => {
                // Half a batch is in the state: back to the last whole one.
                let keep = inner.batches.len() as u64;
                self.rewind(&mut inner, keep)?;
                return Err(e);
            }
        };
        let b = inner.batches.last().unwrap();
        append_line(&self.file("batches"), &batch_line(b))?;
        let answer = json!({ "batch": batch_json(b), "dropped": dropped });
        self.prove(&inner, inner.batches.len() as u64, made);
        Ok(answer)
    }

    /// Writes the files of new ballots once more, in the order of their nullifiers. The disk
    /// keeps the time when a file was made, whatever we do; so it is this moment's for all of
    /// them, and not the one when a voter was online.
    fn blur(&self) -> Result<Value> {
        let mut fresh = std::mem::take(&mut self.lock().fresh);
        fresh.sort_unstable();
        for at in fresh {
            // Nobody deletes the file meanwhile.
            let _held = self.lock();
            let path = self.ballot_file(at);
            if let Ok(content) = fs::read(&path) {
                write_private(&path, &content)?;
            }
        }
        Ok(json!({}))
    }

    /// Goes back to the state after batch `keep`.
    fn rewind(&self, inner: &mut Inner, keep: u64) -> Result<()> {
        let old = std::mem::take(&mut inner.batches);
        let mut undone = vec![];
        inner.state = L2State::new(self.0.domain);
        inner.next_request = 0;
        for (i, b) in old.into_iter().enumerate() {
            if (i as u64) < keep {
                let (serial, stage) = (b.serial, b.stage);
                self.replay(inner, b.time, b.requests, b.records, stage)?;
                inner.batches.last_mut().unwrap().serial = serial;
            } else {
                undone.extend(ballots_in(&b.records));
            }
        }
        for at in undone {
            if self.ballot_file(at).exists() {
                let roll = VoterClaim::of(&self.read_proof(at)?.public_inputs).roll;
                inner.waiting.insert(at, roll);
            }
        }
        let text: String = inner.batches.iter().map(|b| format!("{}\n", batch_line(b))).collect();
        write_private(&self.file("batches"), text.as_bytes())
    }

    fn prove(&self, inner: &Inner, number: u64, made: Made) {
        let b = &inner.batches[number as usize - 1];
        let (claim, serial, me) = (b.claim, b.serial, self.clone());
        if self.0.pool.is_none() {
            return;
        }
        std::thread::spawn(move || {
            let load = |i: usize| made.ballots[i].iter().map(|at| me.read_proof(*at)).collect();
            let result = me.0.pool.as_ref().unwrap().batch(number, &made.steps, load, claim);
            let mut inner = me.lock();
            let Some(b) = inner.batches.get_mut(number as usize - 1).filter(|b| b.serial == serial) else { return };
            let result = result.and_then(|proof| write_private(&me.proof_file(number), &proof));
            let event = match result {
                Ok(()) => {
                    b.stage = Stage::Proved;
                    json!({ "event": "proved", "number": number })
                }
                Err(e) => {
                    b.stage = Stage::Failed(format!("{e:#}"));
                    json!({ "event": "failed", "number": number, "reason": format!("{e:#}") })
                }
            };
            drop(inner);
            (me.0.events)(event);
        });
    }

    // -------------------------------------------------------------- requests

    fn ballot(&self, v: &Value) -> Result<Value> {
        let ballot = parse_ballot(&bytes::<640>(v, "ballot")?)?;
        let raw = unhex(text(v, "proof")?)?;
        let common = &self.0.voter.data.common;
        let proof = VoterProof::from_bytes(raw.clone(), common).context("not a ballot proof")?;
        ensure!(proof.to_bytes() == raw, "a proof has one form");
        let claim = VoterClaim::of(&proof.public_inputs);
        ensure!(claim.domain == self.0.domain, "made for another L2");
        ensure!(is_nullifier(claim.nullifier), "not a nullifier");
        ensure!(commitment(&ballot) == claim.commitment, "the proof is about another ballot");
        let at = (claim.election_id, claim.nullifier);
        let time = v.get("time").map(|_| small(v, "time")).transpose()?;
        let check = |inner: &Inner| -> Result<()> {
            let view = inner.views.get(&at.0).ok_or_else(|| anyhow!("unknown election"))?;
            ensure!(!view.closed && time.map_or(true, |t| t < view.end), "the election is over");
            ensure!(time.map_or(true, |t| t >= view.start), "the election has not started");
            ensure!(claim.roll == view.pages.root(), "made for another roll");
            ensure!(claim.key == view.key, "made for another key or layout");
            ensure!(!inner.waiting.contains_key(&at), "this nullifier has voted");
            ensure!(inner.state.used(at.0).map_or(true, |u| u.takes(at.1)), "this nullifier has voted");
            Ok(())
        };
        check(&self.lock())?;
        // The slow part, without holding anybody else up.
        self.0.voter.data.verify(proof).context("the proof is wrong")?;
        let mut inner = self.lock();
        check(&inner)?;
        write_private(&self.ballot_file(at), &[ballot_bytes(&ballot), raw].concat())?;
        inner.waiting.insert(at, claim.roll);
        inner.fresh.push(at);
        Ok(json!({ "election": at.0, "nullifier": nullifier_hex(at.1) }))
    }

    fn find(&self, at: (u32, u64)) -> Value {
        let inner = self.lock();
        if inner.waiting.contains_key(&at) {
            return json!({ "found": "waiting" });
        }
        if !inner.state.used(at.0).is_some_and(|u| u.contains(at.1)) {
            return json!({ "found": null });
        }
        let batch = inner.batches.iter().position(|b| ballots_in(&b.records).contains(&at));
        // Counted, but in no record: it came through L1.
        json!({ "found": "counted", "batch": batch.map(|i| i + 1), "forced": batch.is_none() })
    }

    /// Whoever has voted in the batches up to `number`: 8 bytes each, sorted. Everybody gets the
    /// same, so asking for it says nothing about the one who asks.
    fn nullifiers(&self, id: u32, number: u64) -> Result<Vec<u8>> {
        let inner = self.lock();
        let batches = inner.batches.get(..number as usize).ok_or_else(|| anyhow!("no such batch"))?;
        let listed = batches.iter().flat_map(|b| ballots_in(&b.records)).filter(|b| b.0 == id).map(|b| b.1);
        let mut all: BTreeSet<u64> = listed.collect();
        // Those that came through L1 are in no record. The ones that did not count had voted.
        let taken: usize = batches.iter().map(|b| b.requests).sum();
        let used = inner.state.used(id);
        all.extend(inner.requests[..taken].iter().filter_map(|r| match r {
            Request::Forced { election, nullifier, .. } if *election == id => {
                Some(*nullifier).filter(|n| used.is_some_and(|u| u.contains(*n)))
            }
            _ => None,
        }));
        Ok(all.into_iter().flat_map(u64::to_be_bytes).collect())
    }

    fn election(&self, id: u32) -> Result<Value> {
        let inner = self.lock();
        let v = inner.views.get(&id).ok_or_else(|| anyhow!("unknown election"))?;
        let e = inner.state.election(id);
        Ok(json!({
            "election": id,
            "start": v.start,
            "end": v.end,
            "jointKey": point_hex(v.joint_key),
            "options": v.layout.0,
            "questionStarts": v.layout.1,
            "key": digest_hex(v.key),
            "roll": digest_hex(v.pages.root()),
            "pages": v.entries.keys().next_back().map_or(0, |p| p + 1),
            "voters": v.entries.values().map(Vec::len).sum::<usize>(),
            "closing": v.closed,
            "closed": e.is_some_and(|e| e.status == Status::Closed),
            "ballots": e.map_or(0, |e| e.ballots),
            "waiting": inner.waiting.keys().filter(|k| k.0 == id).count(),
            "sums": e.map(|e| e.sums.iter().map(|s| json!([point_hex(s.0), point_hex(s.1)])).collect::<Vec<_>>()),
        }))
    }

    /// A closed election after a batch, as the tally proof needs it.
    fn closed(&self, v: &Value, least_ballots: u32) -> Result<Closed> {
        let (id, number) = (small(v, "election")?, number(v, "number")?);
        let inner = self.lock();
        let view = inner.views.get(&id).ok_or_else(|| anyhow!("unknown election"))?;
        let at = Self::evidence(&inner, id, number)?;
        ensure!(at.election.status == Status::Closed, "the election is not closed in batch {number}");
        let (options, question_starts) = view.layout;
        Ok(Closed { at, joint_key: view.joint_key, options, question_starts, least_ballots })
    }

    fn keys_of(v: &Value, what: &Closed) -> Result<Keys> {
        let keys = parse_keys(v.get("keys").ok_or_else(|| anyhow!("keys are missing"))?)?;
        ensure!(keys.joint_key == what.joint_key, "these are another election's keys");
        Ok(keys)
    }

    fn open_result(&self, v: &Value) -> Result<Value> {
        let what = self.closed(v, small(v, "leastBallots")?)?;
        let e = &what.at.election;
        let (shares, totals) = if e.ballots < what.least_ballots {
            (vec![], [0; 8])
        } else {
            let keys = Self::keys_of(v, &what)?;
            let list = v.get("shares").and_then(Value::as_array).ok_or_else(|| anyhow!("shares are missing"))?;
            let shares: Vec<_> = list.iter().map(parse_share).collect::<Result<_>>()?;
            let totals = crate::guardian::open(&keys, &e.sums, e.ballots, &shares)?;
            (shares, totals)
        };
        let claim = what.claim(totals);
        let proof = match &self.0.pool {
            Some(pool) => {
                let Done::L1(c, proof) = pool.run(0, Job::Result { what, shares, totals })? else { bail!("not a proof for L1") };
                ensure!(c == claim.claim(), "the proof is about another result");
                proof
            }
            // For a verifier that believes everything.
            None => vec![],
        };
        Ok(json!({ "ballots": claim.ballots, "totals": claim.totals, "claim": hex(&claim.claim()), "proof": hex(&proof) }))
    }

    fn status(&self) -> Value {
        let inner = self.lock();
        let last = inner.batches.last();
        json!({
            "batches": inner.batches.len(),
            "state": digest_hex(inner.state.run.state),
            "time": last.map_or(0, |b| b.time),
            "requests": inner.requests.len(),
            "nextRequest": inner.next_request,
            "waiting": inner.waiting.len(),
            "unproved": inner.batches.iter().filter(|b| !matches!(b.stage, Stage::Proved | Stage::Settled)).count(),
            "settled": inner.batches.iter().take_while(|b| b.stage == Stage::Settled).count(),
            "commitment": last.map(|b| hex(&b.claim.commitment())),
        })
    }

    /// Answers a request.
    pub fn handle(&self, v: &Value) -> Result<Value> {
        match text(v, "op")? {
            "status" => Ok(self.status()),
            "request" => {
                let mut inner = self.lock();
                let index = number(v, "index")? as usize;
                let r = parse_request(v)?;
                if let Some(known) = inner.requests.get(index) {
                    ensure!(*known == r, "request {index} is known to be another one");
                    return Ok(json!({ "requests": inner.requests.len() }));
                }
                ensure!(index == inner.requests.len(), "request {} is missing", inner.requests.len());
                inner.learn(r)?;
                append_line(&self.file("requests"), v)?;
                Ok(json!({ "requests": inner.requests.len() }))
            }
            "ballot" => self.ballot(v),
            "seal" => {
                let at_least = v.get("atLeast").map_or(Ok(1), |_| number_of(v, "atLeast"))?;
                self.seal(small(v, "time")?, at_least, v.get("requestsOnly").and_then(Value::as_bool).unwrap_or(false))
            }
            "import" => {
                let mut inner = self.lock();
                let (time, requests, records) = (small(v, "time")?, number_of(v, "requests")?, records_of(v)?);
                let number = inner.batches.len() as u64;
                if let Err(e) = self.replay(&mut inner, time, requests, records, Stage::Proved) {
                    self.rewind(&mut inner, number)?;
                    return Err(e);
                }
                append_line(&self.file("batches"), &batch_line(inner.batches.last().unwrap()))?;
                // Nothing is left to prove here, and nothing to go back to.
                write_private(&self.proof_file(number + 1), b"")?;
                Ok(json!({ "batch": batch_json(inner.batches.last().unwrap()) }))
            }
            "batch" => {
                let inner = self.lock();
                let b = (number(v, "number")? as usize).checked_sub(1).and_then(|i| inner.batches.get(i));
                Ok(batch_json(b.ok_or_else(|| anyhow!("no such batch"))?))
            }
            "nullifiers" => Ok(json!({ "nullifiers": hex(&self.nullifiers(small(v, "election")?, number(v, "number")?)?) })),
            "proof" | "prove" => {
                let number = number(v, "number")?;
                let mut inner = self.lock();
                let at = (number as usize).checked_sub(1).ok_or_else(|| anyhow!("no such batch"))?;
                let b = inner.batches.get(at).ok_or_else(|| anyhow!("no such batch"))?;
                match b.stage.clone() {
                    Stage::Proved => Ok(json!({ "stage": "proved", "proof": hex(&fs::read(self.proof_file(number))?) })),
                    Stage::Settled => Ok(json!({ "stage": "settled" })),
                    Stage::Proving => Ok(json!({ "stage": "proving" })),
                    Stage::Failed(why) if text(v, "op")? == "proof" => Ok(json!({ "stage": "failed", "reason": why })),
                    Stage::Failed(_) => {
                        // Its steps come from going through the batches once more.
                        let keep: Vec<_> = inner.batches[at..].iter().map(|b| (b.time, b.requests, b.records.clone(), b.stage.clone())).collect();
                        let lines = fs::read(self.file("batches"))?;
                        self.rewind(&mut inner, at as u64)?;
                        for (i, (time, requests, records, stage)) in keep.into_iter().enumerate() {
                            if matches!(stage, Stage::Proved | Stage::Settled) {
                                self.replay(&mut inner, time, requests, records, stage)?;
                            } else {
                                let made = self.apply_again(&mut inner, time, requests, &records)?;
                                self.prove(&inner, number + i as u64, made);
                            }
                        }
                        write_private(&self.file("batches"), &lines)?;
                        Ok(json!({ "stage": "proving" }))
                    }
                }
            }
            "settled" => {
                let number = number(v, "number")?;
                let mut inner = self.lock();
                ensure!(number as usize <= inner.batches.len(), "no such batch");
                append_line(&self.file("settled"), &json!(number))?;
                for i in 0..number as usize {
                    if inner.batches[i].stage == Stage::Settled {
                        continue;
                    }
                    for at in ballots_in(&inner.batches[i].records) {
                        let _ = fs::remove_file(self.ballot_file(at));
                    }
                    let _ = fs::remove_file(self.proof_file(i as u64 + 1));
                    inner.batches[i].stage = Stage::Settled;
                    if i + 1 < number as usize {
                        inner.batches[i].elections = None;
                    }
                }
                Ok(json!({}))
            }
            "blur" => self.blur(),
            "unseal" => {
                let number = number(v, "number")?;
                let mut inner = self.lock();
                ensure!(number >= 1 && number as usize <= inner.batches.len(), "no such batch");
                ensure!(inner.batches[number as usize - 1].stage != Stage::Settled, "batch {number} is settled");
                for i in number..=inner.batches.len() as u64 {
                    let _ = fs::remove_file(self.proof_file(i));
                }
                self.rewind(&mut inner, number - 1)?;
                Ok(json!({ "batches": inner.batches.len() }))
            }
            "election" => self.election(small(v, "election")?),
            "roll" => {
                let inner = self.lock();
                let e = inner.views.get(&small(v, "election")?).ok_or_else(|| anyhow!("unknown election"))?;
                let entries = e.entries.get(&small(v, "page")?).ok_or_else(|| anyhow!("no such page"))?;
                Ok(json!({ "entries": hex(&entries.iter().flat_map(|d| digest_bytes(*d)).collect::<Vec<_>>()) }))
            }
            "find" => Ok(self.find((small(v, "election")?, u64::from_be_bytes(bytes(v, "nullifier")?)))),
            "evidence" => {
                let e = Self::evidence(&self.lock(), small(v, "election")?, number(v, "number")?)?;
                Ok(json!({ "state": digest_hex(e.state()), "evidence": evidence_json(&e) }))
            }
            "keys" => {
                let ceremony = bytes::<32>(v, "ceremony")?;
                let list = v.get("dealings").and_then(Value::as_array).ok_or_else(|| anyhow!("dealings are missing"))?;
                let dealings: Vec<_> = list.iter().map(parse_dealing).collect::<Result<_>>()?;
                let threshold = number_of(v, "threshold")?;
                let keys = Keys::from_dealings(&ceremony, threshold, &dealings)?;
                Ok(json!({ "keys": keys_json(&keys), "digest": hex(&ceremony_digest(&ceremony, threshold, &dealings)) }))
            }
            "share" => {
                let what = self.closed(v, 0)?;
                let keys = Self::keys_of(v, &what)?;
                let share = parse_share(v.get("share").ok_or_else(|| anyhow!("share is missing"))?)?;
                let theirs = keys.shares.get(share.guardian.wrapping_sub(1));
                ensure!(theirs == Some(&share.key), "guardian {} has another key", share.guardian);
                share.check(&what.at.election.sums)?;
                Ok(json!({ "guardian": share.guardian }))
            }
            "open" => self.open_result(v),
            "force" => {
                let ballot = parse_ballot(&bytes::<640>(v, "ballot")?)?;
                let proof = VoterProof::from_bytes(unhex(text(v, "proof")?)?, &self.0.voter.data.common)?;
                self.0.voter.data.verify(proof.clone()).context("the proof is wrong")?;
                let o = &self.0.options;
                let c = VoterClaim::of(&proof.public_inputs);
                let (claim, l1) = match &self.0.pool {
                    Some(pool) => {
                        let job = Job::Forced { chain_id: o.chain_id, rollup: o.rollup, l2_id: o.l2_id, ballot, proof };
                        let Done::L1(claim, l1) = pool.run(0, job)? else { bail!("not a proof for L1") };
                        (claim, l1)
                    }
                    None => (forced_claim(o.chain_id, o.rollup, o.l2_id, &c, &ballot), vec![]),
                };
                Ok(json!({
                    "election": c.election_id,
                    "nullifier": nullifier_hex(c.nullifier),
                    "roll": digest_hex(c.roll),
                    "key": digest_hex(c.key),
                    "commitment": digest_hex(c.commitment),
                    "claim": hex(&claim),
                    "proof": hex(&l1),
                }))
            }
            other => bail!("unknown op: {other}"),
        }
    }
}

fn number_of(v: &Value, name: &str) -> Result<usize> {
    Ok(number(v, name)? as usize)
}

fn records_of(v: &Value) -> Result<Vec<Vec<u8>>> {
    let list = v.get("records").and_then(Value::as_array).ok_or_else(|| anyhow!("records are missing"))?;
    list.iter().map(|r| unhex(r.as_str().unwrap_or("?"))).collect()
}

/// The ordinary ballots in a batch's records, in order.
fn ballots_in(records: &[Vec<u8>]) -> Vec<(u32, u64)> {
    let counts = records.iter().filter_map(|r| read_count(r).ok());
    counts.flat_map(|(id, nullifiers)| nullifiers.into_iter().map(move |n| (id, n))).collect()
}

fn batch_line(b: &Batch) -> Value {
    json!({
        "number": b.claim.number,
        "time": b.time,
        "requests": b.requests,
        "records": b.records.iter().map(|r| hex(r)).collect::<Vec<_>>(),
        "commitment": hex(&b.claim.commitment()),
    })
}

/// What the operator sends to L1.
fn batch_json(b: &Batch) -> Value {
    let mut v = batch_line(b);
    v["firstRequest"] = json!(b.first_request);
    v["ballots"] = json!(ballots_in(&b.records).len());
    v["state"] = json!([digest_hex(b.claim.state[0]), digest_hex(b.claim.state[1])]);
    v["queue"] = json!([hex(&b.claim.queue[0]), hex(&b.claim.queue[1])]);
    v["data"] = json!(hex(&b.claim.data));
    v
}
