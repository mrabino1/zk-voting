//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! cargo run --release --example measure [slots]
//!
//! What this machine can do: a ballot's proof, checking one, and a full step of ballots, with
//! the memory it takes. Build with RUSTFLAGS="-C target-cpu=native" for its real speed.

use std::time::Instant;

use zk_voting_prover::fast::hash::LANES;
use zk_voting_prover::pipeline::SLOTS;
use zk_voting_prover::sample::*;
use zk_voting_prover::state::*;
use zk_voting_prover::steps::*;
use zk_voting_prover::voter::VoterCircuit;

fn main() -> anyhow::Result<()> {
    let slots: usize = std::env::args().nth(1).map_or(Ok(SLOTS[0]), |a| a.parse())?;
    println!("{} cores, {LANES} hashes at once", std::thread::available_parallelism()?);
    let t = Instant::now();
    let voter = VoterCircuit::build();
    println!("ballot circuit: 2^{} rows, built in {:.2?}", voter.data.common.degree_bits(), t.elapsed());
    let d = domain(1, [1; 20], 1);
    let mut e = Sample::new(1, d, 3, 8, &[3, 2]);
    let t = Instant::now();
    let made: Vec<_> = (0..4).map(|i| e.ballot(&voter, i, &[1, 1])).collect::<Result<_, _>>()?;
    println!("a ballot's proof: {:.2?}, {} bytes", t.elapsed() / 4, made[0].1.to_bytes().len());
    let t = Instant::now();
    for (_, p) in &made {
        voter.data.verify(p.clone())?;
    }
    println!("checking one: {:.2?} on one core", t.elapsed() / 4);

    let mut l2 = L2State::new(d);
    l2.request(1_500, e.create())?;
    l2.request(1_500, e.pages().remove(0))?;
    let (entries, proofs): (Vec<_>, Vec<_>) = made.into_iter().unzip();
    // Slots without a ballot take the same work.
    let step = l2.ballots(1_500, 3, entries.into_iter().take(slots).collect(), slots)?;
    let fill = filler(&voter)?;
    let t = Instant::now();
    let c = BallotsCircuit::build(&voter, slots);
    println!("step of {slots} ballots: {} rows of 2^{}, built in {:.1?}", c.rows, c.data.common.degree_bits(), t.elapsed());
    let proofs = &proofs[..proofs.len().min(slots)];
    c.prove(&step, proofs, &fill)?;
    let t = Instant::now();
    let p = c.prove(&step, proofs, &fill)?;
    let took = t.elapsed();
    println!("its proof: {took:.2?}, {:.2} ballots a second", slots as f64 / took.as_secs_f64());
    c.data.verify(p)?;
    if let Ok(s) = std::fs::read_to_string("/proc/self/status") {
        println!("{}", s.lines().find(|l| l.starts_with("VmHWM")).unwrap_or(""));
    }
    Ok(())
}
