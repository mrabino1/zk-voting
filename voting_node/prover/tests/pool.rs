//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Workers that come and go while the pool runs. What they are given proves nothing here: this is
//! about who gets which job, and that none is lost.

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::sync::mpsc::channel;
use std::thread::sleep;
use std::time::Duration;

use anyhow::{bail, Result};
use zk_voting_prover::pipeline::{Done, Job, Line, Pool, StepKind, Worker};

struct Does<F>(F);

impl<F: FnMut(&Job) -> Result<Result<Done, String>> + Send> Worker for Does<F> {
    fn run(&mut self, job: &Job) -> Result<Result<Done, String>> {
        (self.0)(job)
    }
}

fn job() -> Job {
    Job::Wrap(StepKind::BigBallots, vec![])
}

fn by(who: u8) -> Done {
    Done::L1([who; 32], vec![])
}

fn who(done: Result<Done>) -> u8 {
    match done.unwrap() {
        Done::L1(claim, _) => claim[0],
        _ => panic!("another kind of work"),
    }
}

#[test]
fn work_waits_until_a_machine_comes() {
    let pool = Pool::new(vec![]);
    let waiting = [pool.submit(0, job()), pool.submit(1, job())];
    sleep(Duration::from_millis(50));
    assert!(waiting.iter().all(|w| w.try_recv().is_err()));
    pool.door().enter(Box::new(Does(|_: &Job| Ok(Ok(by(1))))));
    for w in waiting {
        assert_eq!(who(w.recv().unwrap()), 1);
    }
}

#[test]
fn the_job_of_a_machine_that_goes_away_is_done_by_another() {
    let pool = Pool::new(vec![]);
    let (started, has_started) = channel();
    pool.door().enter(Box::new(Does(move |_: &Job| {
        started.send(()).unwrap();
        bail!("the cable was pulled")
    })));
    let answer = pool.submit(0, job());
    has_started.recv().unwrap();
    pool.door().enter(Box::new(Does(|_: &Job| Ok(Ok(by(2))))));
    assert_eq!(who(answer.recv().unwrap()), 2);
}

#[test]
fn a_machine_that_only_fails_is_sent_away() {
    let pool = Pool::new(vec![]);
    let (tried, tries) = channel();
    pool.door().enter(Box::new(Does(move |_: &Job| {
        tried.send(()).unwrap();
        Ok(Err("it adds up wrongly".to_string()))
    })));
    // Nobody else is there, so it is asked again, and then whoever wants the proof hears of it.
    let error = pool.run(0, job()).err().unwrap();
    assert_eq!(error.to_string(), "it adds up wrongly");
    assert_eq!(tries.iter().count(), 3, "it was let go: nothing holds the sender any more");
    let next = pool.submit(0, job());
    pool.door().enter(Box::new(Does(|_: &Job| Ok(Ok(by(3))))));
    assert_eq!(who(next.recv().unwrap()), 3);
}

#[test]
fn over_a_line() {
    let pool = Pool::new(vec![]);
    let (here, there) = UnixStream::pair().unwrap();
    pool.door().enter(Box::new(Line { input: here.try_clone().unwrap(), output: BufReader::new(here) }));
    let machine = std::thread::spawn(move || {
        let mut out = there.try_clone().unwrap();
        for line in BufReader::new(there).lines().take(2) {
            assert!(matches!(serde_json::from_str(&line.unwrap()).unwrap(), Job::Wrap(StepKind::BigBallots, p) if p.is_empty()));
            writeln!(out, "{}", serde_json::to_string(&Ok::<_, String>(by(4))).unwrap()).unwrap();
        }
    });
    assert_eq!(who(pool.run(0, job())), 4);
    assert_eq!(who(pool.run(0, job())), 4);
    machine.join().unwrap();
    // The line is closed now. The next job waits for somebody else.
    let answer = pool.submit(0, job());
    sleep(Duration::from_millis(50));
    pool.door().enter(Box::new(Does(|_: &Job| Ok(Ok(by(5))))));
    assert_eq!(who(answer.recv().unwrap()), 5);
}
