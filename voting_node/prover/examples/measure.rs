//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! npm run prover:measure   (cargo run --release --example measure)
//!
//! What this machine can do: a ballot's proof, checking one, and every kind of work in a batch,
//! up to the proof for L1. From that, how long a full batch takes. Slots without a ballot take
//! the same work as those with one, so a few real ballots are enough. About 2 minutes, 6 GB.

use std::sync::{Arc, Mutex};
use std::time::Instant;

use anyhow::Result;
use zk_voting_prover::aggregate::FAN_IN;
use zk_voting_prover::fast::hash::LANES;
use zk_voting_prover::pipeline::*;
use zk_voting_prover::sample::Sample;
use zk_voting_prover::state::*;
use zk_voting_prover::voter::VoterCircuit;

/// Does jobs here and writes down how long each took.
struct Timed(Arc<Circuits>, Arc<Mutex<Vec<(&'static str, f64)>>>);

impl Worker for Timed {
    fn run(&mut self, job: &Job) -> Result<Result<Done, String>> {
        let name = match job {
            Job::Step(s, _) if StepKind::of(s) == StepKind::BigBallots => "step of ballots",
            Job::Step(..) => "publishing",
            Job::Wrap(..) => "wrapping steps",
            Job::Join(..) => "joining",
            _ => "the last layers",
        };
        let t = Instant::now();
        let done = Circuits::run(&self.0, job).map_err(|e| format!("{e:#}"));
        self.1.lock().unwrap().push((name, t.elapsed().as_secs_f64()));
        Ok(done)
    }
}

fn main() -> Result<()> {
    let cores = std::thread::available_parallelism()?;
    println!("{cores} processors, {LANES} hashes at once");
    let voter = VoterCircuit::build();
    let (rollup, d) = ([1; 20], domain(1, [1; 20], 1));
    let mut e = Sample::new(1, d, 3, 8, &[3, 2]);
    let t = Instant::now();
    // As many real ballots as there are steps, and three more to join.
    let steps = FAN_IN + 1;
    let made: Vec<_> = (0..steps).map(|i| e.ballot(&voter, i, &[1, 1])).collect::<Result<_, _>>()?;
    println!("a ballot's proof: {:.2?}, {} bytes", t.elapsed() / steps as u32, made[0].1.to_bytes().len());
    let t = Instant::now();
    for _ in 0..25 {
        for (_, p) in &made {
            voter.data.verify(p.clone())?;
        }
    }
    let check = t.elapsed().as_secs_f64() / 25.0 / steps as f64;
    println!("checking one: {:.2} ms on one core, so up to {:.0} a second and core", check * 1e3, 1.0 / check);

    let t = Instant::now();
    let circuits = Arc::new(Circuits::build()?);
    println!("all circuits built in {:.0?}", t.elapsed());
    let mut l2 = L2State::new(d);
    l2.begin();
    l2.request(1_500, e.create())?;
    l2.request(1_500, e.pages().remove(0))?;
    l2.begin();
    let before = l2.run;
    let (mut work, mut proofs) = (vec![], vec![]);
    for (entry, proof) in made {
        work.push(l2.ballots(1_500, 3, vec![entry], SLOTS[0])?);
        proofs.push(vec![proof]);
    }
    work.push(l2.publish(1_500, PUBLISH[0])?);
    proofs.push(vec![]);
    let claim = BatchClaim {
        chain_id: 1,
        rollup,
        l2_id: 1,
        number: 2,
        time: 1_500,
        state: [before.state, l2.run.state],
        queue: [before.queue, l2.run.queue],
        data: l2.run.data,
    };
    let times = Arc::new(Mutex::new(vec![]));
    let (c, log) = (circuits, times.clone());
    let pool = Pool::new(vec![Box::new(move || Ok(Box::new(Timed(c.clone(), log.clone())) as Box<dyn Worker>))]);
    // Once to warm up and to build the last layer, once to measure.
    pool.batch(0, &work, |i| Ok(proofs[i].clone()), claim)?;
    times.lock().unwrap().clear();
    let t = Instant::now();
    let proof = pool.batch(0, &work, |i| Ok(proofs[i].clone()), claim)?;
    println!("a batch of {} slots: {:.1?}, {} bytes for L1", steps * SLOTS[0], t.elapsed(), proof.len());

    let times = times.lock().unwrap();
    let mean = |name: &str| {
        let all: Vec<f64> = times.iter().filter(|t| t.0 == name).map(|t| t.1).collect();
        let mean = all.iter().sum::<f64>() / all.len().max(1) as f64;
        println!("  {name}: {mean:.2} s");
        mean
    };
    let [step, publish, wrap, join, last] =
        ["step of ballots", "publishing", "wrapping steps", "joining", "the last layers"].map(mean);
    for ballots in [PUBLISH[0], 5 * PUBLISH[0], 15 * PUBLISH[0]] {
        let (steps, pages) = (ballots.div_ceil(SLOTS[0]), ballots.div_ceil(PUBLISH[0]));
        let wraps = steps.div_ceil(FAN_IN) + pages.div_ceil(FAN_IN);
        let mut joins = 0;
        let mut parts = wraps;
        while parts > 1 {
            joins += parts / FAN_IN + usize::from(parts % FAN_IN > 1);
            parts = parts.div_ceil(FAN_IN);
        }
        let all = steps as f64 * step + pages as f64 * publish + wraps as f64 * wrap + joins as f64 * join + last;
        println!("{ballots} ballots: {:.0} s of work on this machine, {:.2} ballots a second", all, ballots as f64 / all);
    }
    if let Ok(s) = std::fs::read_to_string("/proc/self/status") {
        println!("{}", s.lines().find(|l| l.starts_with("VmHWM")).unwrap_or(""));
    }
    Ok(())
}
