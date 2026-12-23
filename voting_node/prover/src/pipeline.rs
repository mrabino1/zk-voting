//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! From the steps of a batch to the one proof that L1 checks, spread over any number of
//! workers.
//!
//! A worker (`zkv_prover worker`) is a process that takes one `Job` after another and keeps
//! nothing. It can run on this machine or on another one: it is started by a command, so
//! `ssh prover-2 zkv_prover worker` is a worker as well. Others come by themselves while the
//! service runs, and go when they like (`Door`). All jobs of a level run at the same time, so
//! twice the machines prove twice the ballots.
//!
//! What a job says is checked by the next one, and the last proof is checked before it is
//! handed out. A broken worker can cost time; it cannot make a wrong batch.

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Condvar, Mutex, OnceLock};

use anyhow::{anyhow, bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};

use crate::aggregate::{Aggregator, BatchCircuit, Part, FAN_IN};
use crate::config::{Proof, VoterProof};
use crate::forced::{forced_claim, ForcedClaimCircuit};
use crate::guardian::DecryptionShare;
use crate::last::LastLayer;
use crate::sample::filler;
use crate::state::{BatchClaim, Kind, Step};
use crate::steps::*;
use crate::tally::{Closed, ResultClaim, TallyCircuit, Totals};
use crate::voter::{Ballot, VoterCircuit, VoterClaim};

/// Ballots in a full step (2^17 rows) and in a small one (2^14 rows).
pub const SLOTS: [usize; 2] = [44, 5];
/// Nullifiers in a full publication (2^14 rows) and in a small one.
pub const PUBLISH: [usize; 2] = [23 * SLOTS[0], 12 * SLOTS[1]];

/// The step circuits, in the order `Aggregator` has them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum StepKind {
    BigBallots,
    SmallBallots,
    BigPublish,
    SmallPublish,
    Create,
    Page,
    Forced,
    Close,
}

impl StepKind {
    pub fn of(step: &Step) -> Self {
        match &step.kind {
            Kind::Ballots { slots, .. } if *slots == SLOTS[0] => Self::BigBallots,
            Kind::Ballots { .. } => Self::SmallBallots,
            Kind::Publish { slots, .. } if *slots == PUBLISH[0] => Self::BigPublish,
            Kind::Publish { .. } => Self::SmallPublish,
            Kind::Create { .. } => Self::Create,
            Kind::Page { .. } => Self::Page,
            Kind::Forced { .. } => Self::Forced,
            Kind::Close => Self::Close,
        }
    }
}

/// One piece of work.
#[derive(Clone, Serialize, Deserialize)]
pub enum Job {
    Step(Step, Vec<VoterProof>),
    Wrap(StepKind, Vec<Proof>),
    Join(Vec<Part>),
    /// The proof L1 takes for a batch.
    Batch(Part, BatchClaim),
    /// The proof L1 takes for a ballot sent to it.
    Forced { chain_id: u64, rollup: [u8; 20], l2_id: u32, ballot: Ballot, proof: VoterProof },
    /// The proof L1 takes for a result.
    Result { what: Closed, shares: Vec<DecryptionShare>, totals: Totals },
}

#[derive(Clone, Serialize, Deserialize)]
pub enum Done {
    Step(Proof),
    Part(Part),
    /// (claim, proof as `FriVerifier` reads it)
    L1([u8; 32], Vec<u8>),
}

/// Every circuit. Those of forced ballots and results are built when they are first needed.
pub struct Circuits {
    pub voter: VoterCircuit,
    filler: Filler,
    ballots: [BallotsCircuit; 2],
    publish: [PublishCircuit; 2],
    create: CreateCircuit,
    page: PageCircuit,
    forced: ForcedCircuit,
    close: CloseCircuit,
    pub tree: Aggregator,
    pub batch: BatchCircuit,
    last_batch: OnceLock<LastLayer>,
    forced_claim: OnceLock<(ForcedClaimCircuit, LastLayer)>,
    tally: OnceLock<(TallyCircuit, LastLayer)>,
}

impl Circuits {
    pub fn build() -> Result<Self> {
        let voter = VoterCircuit::build();
        let filler = filler(&voter)?;
        let ballots = SLOTS.map(|n| BallotsCircuit::build(&voter, n));
        let publish = PUBLISH.map(PublishCircuit::build);
        let (create, page) = (CreateCircuit::build(), PageCircuit::build());
        let (forced, close) = (ForcedCircuit::build(), CloseCircuit::build());
        let tree = Aggregator::build(&[
            &ballots[0].data,
            &ballots[1].data,
            &publish[0].data,
            &publish[1].data,
            &create.data,
            &page.data,
            &forced.data,
            &close.data,
        ])?;
        let batch = BatchCircuit::build(&tree);
        Ok(Self {
            voter,
            filler,
            ballots,
            publish,
            create,
            page,
            forced,
            close,
            tree,
            batch,
            last_batch: OnceLock::new(),
            forced_claim: OnceLock::new(),
            tally: OnceLock::new(),
        })
    }

    pub fn last_batch(&self) -> &LastLayer {
        self.last_batch.get_or_init(|| LastLayer::build(&self.batch.data))
    }

    pub fn forced_claim(&self) -> &(ForcedClaimCircuit, LastLayer) {
        self.forced_claim.get_or_init(|| {
            let c = ForcedClaimCircuit::build(&self.voter);
            let last = LastLayer::build(&c.data);
            (c, last)
        })
    }

    pub fn tally(&self) -> &(TallyCircuit, LastLayer) {
        self.tally.get_or_init(|| {
            let c = TallyCircuit::build();
            let last = LastLayer::build(&c.data);
            (c, last)
        })
    }

    fn step(&self, s: &Step, proofs: &[VoterProof]) -> Result<Proof> {
        let p = match StepKind::of(s) {
            StepKind::BigBallots => self.ballots[0].prove(s, proofs, &self.filler),
            StepKind::SmallBallots => self.ballots[1].prove(s, proofs, &self.filler),
            StepKind::BigPublish => self.publish[0].prove(s),
            StepKind::SmallPublish => self.publish[1].prove(s),
            StepKind::Create => self.create.prove(s),
            StepKind::Page => self.page.prove(s),
            StepKind::Forced => self.forced.prove(s),
            StepKind::Close => self.close.prove(s),
        }?;
        ensure!(proves(&p, s), "the proof of a step says something else");
        Ok(p)
    }

    fn l1(last: &LastLayer, inner: &Proof, claim: [u8; 32]) -> Result<Done> {
        let p = last.prove(inner)?;
        let bytes = last.encode(&p)?;
        ensure!(last.claim(&p) == claim, "the last proof says something else");
        last.data.verify(p)?;
        Ok(Done::L1(claim, bytes))
    }

    pub fn run(&self, job: &Job) -> Result<Done> {
        // The library panics on some inputs that have no proof.
        catch_unwind(AssertUnwindSafe(|| self.run_inner(job))).unwrap_or_else(|e| {
            let text = e.downcast_ref::<String>().cloned().or_else(|| e.downcast_ref::<&str>().map(|s| s.to_string()));
            Err(anyhow!("no proof: {}", text.unwrap_or_default()))
        })
    }

    fn run_inner(&self, job: &Job) -> Result<Done> {
        Ok(match job {
            Job::Step(s, proofs) => Done::Step(self.step(s, proofs)?),
            Job::Wrap(kind, steps) => Done::Part(self.tree.wrap(*kind as usize, steps)?),
            Job::Join(parts) => Done::Part(self.tree.join(parts)?),
            Job::Batch(top, claim) => {
                let p = self.batch.prove(&self.tree, top, claim)?;
                Self::l1(self.last_batch(), &p, claim.commitment())?
            }
            Job::Forced { chain_id, rollup, l2_id, ballot, proof } => {
                let (c, last) = self.forced_claim();
                let claim = forced_claim(*chain_id, *rollup, *l2_id, &VoterClaim::of(&proof.public_inputs), ballot);
                Self::l1(last, &c.prove(*chain_id, *rollup, *l2_id, ballot, proof)?, claim)?
            }
            Job::Result { what, shares, totals } => {
                let (c, last) = self.tally();
                let (claim, p): (ResultClaim, Proof) = c.prove(what, shares, *totals)?;
                Self::l1(last, &p, claim.claim())?
            }
        })
    }
}

// ------------------------------------------------------------------------ workers

/// Something that runs jobs, one at a time.
pub trait Worker: Send {
    fn run(&mut self, job: &Job) -> Result<Result<Done, String>>;
}

impl Worker for Arc<Circuits> {
    fn run(&mut self, job: &Job) -> Result<Result<Done, String>> {
        Ok(Circuits::run(self, job).map_err(|e| format!("{e:#}")))
    }
}

/// A worker at the other end of a line. Jobs and results are lines of JSON.
pub struct Line<R, W> {
    pub input: W,
    pub output: R,
}

impl<R: BufRead + Send, W: Write + Send> Worker for Line<R, W> {
    fn run(&mut self, job: &Job) -> Result<Result<Done, String>> {
        let mut line = serde_json::to_vec(job)?;
        line.push(b'\n');
        self.input.write_all(&line)?;
        self.input.flush()?;
        let mut answer = String::new();
        ensure!(self.output.read_line(&mut answer)? > 0, "the worker stopped");
        Ok(serde_json::from_str(&answer)?)
    }
}

/// A worker process.
pub struct Process {
    child: Child,
    line: Line<BufReader<ChildStdout>, ChildStdin>,
}

impl Process {
    /// `command` is given to a shell, so it can be `ssh host zkv_prover worker`.
    pub fn start(command: &str) -> Result<Self> {
        let mut child = Command::new("sh")
            .args(["-c", &format!("exec {command}")])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .with_context(|| format!("starting the worker: {command}"))?;
        let line = Line { input: child.stdin.take().unwrap(), output: BufReader::new(child.stdout.take().unwrap()) };
        Ok(Self { child, line })
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Worker for Process {
    fn run(&mut self, job: &Job) -> Result<Result<Done, String>> {
        self.line.run(job)
    }
}

/// `zkv_prover worker`: a job a line on `input`, its result a line on `output`.
pub fn work(circuits: &Circuits, input: impl BufRead, mut output: impl Write) -> Result<()> {
    for line in input.lines() {
        let result = match serde_json::from_str::<Job>(&line?) {
            Ok(job) => circuits.run(&job).map_err(|e| format!("{e:#}")),
            Err(e) => Err(format!("not a job: {e}")),
        };
        serde_json::to_writer(&mut output, &result)?;
        output.write_all(b"\n")?;
        output.flush()?;
    }
    Ok(())
}

struct Task {
    job: Job,
    answer: Sender<Result<Done>>,
    /// How many of those who came by themselves have tried it.
    tries: usize,
}

#[derive(Default)]
struct Queue {
    /// By (rank, arrival): older batches first.
    tasks: BTreeMap<(u64, u64), Task>,
    arrivals: u64,
    workers: usize,
    closed: bool,
}

type Shared = Arc<(Mutex<Queue>, Condvar)>;

/// Runs jobs on several workers. Dropping it lets them finish the job they are at.
pub struct Pool {
    shared: Shared,
}

/// Lets workers in while the pool is running.
#[derive(Clone)]
pub struct Door(Shared);

/// How often a job is given to a new worker after its worker died.
const TRIES: usize = 3;

impl Pool {
    /// One worker for each of `start`; each is started again when it dies. There may be none: then
    /// jobs wait for one that comes through the `door`.
    pub fn new(start: Vec<Box<dyn Fn() -> Result<Box<dyn Worker>> + Send>>) -> Self {
        let shared: Shared = Arc::new((Mutex::new(Queue { workers: start.len(), ..Queue::default() }), Condvar::new()));
        for make in start {
            let shared = shared.clone();
            std::thread::spawn(move || {
                let mut worker: Option<Box<dyn Worker>> = None;
                while let Some((_, Task { job, answer, .. })) = next(&shared) {
                    let mut result = Err(anyhow!("no worker"));
                    for _ in 0..TRIES {
                        let attempt = match &mut worker {
                            Some(w) => w.run(&job),
                            None => make().and_then(|w| worker.insert(w).run(&job)),
                        };
                        match attempt {
                            Ok(r) => {
                                result = r.map_err(|e| anyhow!(e));
                                break;
                            }
                            // The worker died, or never started.
                            Err(e) => {
                                eprintln!("[zkv_prover] a worker failed: {e:#}");
                                result = Err(e);
                                worker = None;
                                std::thread::sleep(std::time::Duration::from_secs(1));
                            }
                        }
                    }
                    let _ = answer.send(result);
                }
            });
        }
        Self { shared }
    }

    pub fn door(&self) -> Door {
        Door(self.shared.clone())
    }

    /// Workers in other processes, each started by its own command.
    pub fn processes(commands: Vec<String>) -> Self {
        Self::new(
            commands
                .into_iter()
                .map(|c| Box::new(move || Ok(Box::new(Process::start(&c)?) as Box<dyn Worker>)) as Box<dyn Fn() -> _ + Send>)
                .collect(),
        )
    }

    /// Queues a job; waits while the queue is long, so that jobs do not pile up in memory.
    /// Jobs of a lower rank go first.
    pub fn submit(&self, rank: u64, job: Job) -> Receiver<Result<Done>> {
        let (tx, rx) = channel();
        let mut q = self.shared.0.lock().unwrap();
        while q.tasks.range((rank, 0)..(rank + 1, 0)).count() >= 2 * q.workers.max(1) && !q.closed {
            q = self.shared.1.wait(q).unwrap();
        }
        q.arrivals += 1;
        let at = q.arrivals;
        q.tasks.insert((rank, at), Task { job, answer: tx, tries: 0 });
        self.shared.1.notify_all();
        rx
    }

    pub fn run(&self, rank: u64, job: Job) -> Result<Done> {
        self.submit(rank, job).recv().map_err(|_| anyhow!("the workers were stopped"))?
    }

    /// Proves a batch. `proofs(i)` gives the ballot proofs of step i when it is needed.
    pub fn batch(&self, rank: u64, steps: &[Step], proofs: impl Fn(usize) -> Result<Vec<VoterProof>>, claim: BatchClaim) -> Result<Vec<u8>> {
        ensure!(!steps.is_empty(), "a batch has at least one step");
        let waiting: Vec<_> = steps
            .iter()
            .enumerate()
            .map(|(i, s)| Ok(self.submit(rank, Job::Step(s.clone(), proofs(i)?))))
            .collect::<Result<_>>()?;
        // Wrap neighbours of one kind together.
        let mut groups: Vec<(StepKind, Vec<Proof>)> = Vec::new();
        for (s, rx) in steps.iter().zip(waiting) {
            let Done::Step(p) = rx.recv()?? else { bail!("not the proof of a step") };
            let kind = StepKind::of(s);
            match groups.last_mut() {
                Some((k, g)) if *k == kind && g.len() < FAN_IN => g.push(p),
                _ => groups.push((kind, vec![p])),
            }
        }
        let part = |rx: Receiver<Result<Done>>| match rx.recv()?? {
            Done::Part(p) => Ok(p),
            _ => bail!("not a part"),
        };
        let waiting: Vec<_> = groups.into_iter().map(|(k, g)| self.submit(rank, Job::Wrap(k, g))).collect();
        let mut parts: Vec<Part> = waiting.into_iter().map(part).collect::<Result<_>>()?;
        while parts.len() > 1 {
            let waiting: Vec<_> = parts
                .chunks(FAN_IN)
                .map(|g| if g.len() > 1 { Err(self.submit(rank, Job::Join(g.to_vec()))) } else { Ok(g[0].clone()) })
                .collect();
            parts = waiting.into_iter().map(|w| w.or_else(part)).collect::<Result<_>>()?;
        }
        match self.run(rank, Job::Batch(parts.remove(0), claim))? {
            Done::L1(_, proof) => Ok(proof),
            _ => bail!("not a proof for L1"),
        }
    }
}

impl Door {
    /// One more worker, for as long as it answers. A job that it does not finish goes to another
    /// one, and so does one that it says has no proof: nobody here has seen this machine work.
    pub fn enter(&self, mut worker: Box<dyn Worker>) {
        let shared = self.0.clone();
        shared.0.lock().unwrap().workers += 1;
        std::thread::spawn(move || {
            let mut failures = 0;
            while let Some((at, mut task)) = next(&shared) {
                let (gone, why) = match worker.run(&task.job) {
                    Ok(Ok(done)) => {
                        failures = 0;
                        let _ = task.answer.send(Ok(done));
                        continue;
                    }
                    Ok(Err(why)) => (false, anyhow!(why)),
                    Err(e) => (true, e),
                };
                eprintln!("[zkv_prover] a machine that came by itself failed: {why:#}");
                failures += 1;
                task.tries += 1;
                if task.tries < TRIES {
                    shared.0.lock().unwrap().tasks.insert(at, task);
                    shared.1.notify_all();
                } else {
                    let _ = task.answer.send(Err(why));
                }
                if gone || failures >= TRIES {
                    break;
                }
                // Another one may take it.
                std::thread::sleep(std::time::Duration::from_secs(1));
            }
            shared.0.lock().unwrap().workers -= 1;
            shared.1.notify_all();
        });
    }
}

/// The next job, and its place in the queue. None when the pool is closed.
fn next(shared: &(Mutex<Queue>, Condvar)) -> Option<((u64, u64), Task)> {
    let mut q = shared.0.lock().unwrap();
    loop {
        if let Some(first) = q.tasks.pop_first() {
            shared.1.notify_all();
            return Some(first);
        }
        if q.closed {
            return None;
        }
        q = shared.1.wait(q).unwrap();
    }
}

impl Drop for Pool {
    fn drop(&mut self) {
        if let Ok(mut q) = self.shared.0.lock() {
            q.closed = true;
            q.tasks.clear();
        }
        self.shared.1.notify_all();
    }
}
