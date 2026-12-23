//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! l1_fixture [--check]
//!
//! Writes the contracts' verifying keys (`FriVerifyingKeys.sol`) and, for their tests, a small
//! election that went through the real service and circuits: the L1 requests, four batches, a
//! ballot forced through L1 and the result, each with its proof. With --check it only compares
//! the keys in the repository with the circuits.
//!
//! Everything is made from fixed numbers. It needs about 6 GB of memory.

use std::path::Path;
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use anyhow::{anyhow, ensure, Result};
use num::bigint::BigUint;
use plonky2::field::types::PrimeField64;
use serde_json::{json, Value};
use zk_voting_prover::ecgfp5::Point;
use zk_voting_prover::forced::ballot_bytes;
use zk_voting_prover::guardian::{Dealing, DecryptionShare, Keys};
use zk_voting_prover::last::solidity_constants;
use zk_voting_prover::pipeline::{Circuits, Pool, Worker};
use zk_voting_prover::sample::{Numbers, Sample};
use zk_voting_prover::service::{Options, Service};
use zk_voting_prover::state::*;
use zk_voting_prover::voter::VoterCircuit;
use zk_voting_prover::wire::*;

const CHAIN_ID: u64 = 11155111;
const ROLLUP: [u8; 20] = [0xab; 20];
const L2_ID: u32 = 1;
const CONTRACTS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../smart-contracts");

fn main() -> Result<()> {
    let start = Instant::now();
    let say = |m: &str| eprintln!("[{:6.1?}] {m}", start.elapsed());
    let circuits = Arc::new(Circuits::build()?);
    say("circuits built");
    let keys = solidity_constants(circuits.last_batch(), &circuits.forced_claim().1, &circuits.tally().1)?;
    say("last layers built");
    let file = Path::new(CONTRACTS).join("src/verifiers/fri/FriVerifyingKeys.sol");
    if std::env::args().any(|a| a == "--check") {
        ensure!(std::fs::read_to_string(&file)? == keys, "{} does not match the circuits", file.display());
        println!("the verifying keys match the circuits");
        return Ok(());
    }
    std::fs::write(&file, keys)?;

    let out = Path::new(CONTRACTS).join("test/fixtures/l1");
    std::fs::create_dir_all(&out)?;
    let dir = std::env::temp_dir().join(format!("zkv-fixture-{}", std::process::id()));
    let (tx, rx) = channel::<Value>();
    let tx = Mutex::new(tx);
    let worker = circuits.clone();
    let pool = Pool::new(vec![Box::new(move || Ok(Box::new(worker.clone()) as Box<dyn Worker>))]);
    let options = Options { chain_id: CHAIN_ID, rollup: ROLLUP, l2_id: L2_ID, dir: dir.clone(), batch_ballots: 100 };
    let service = Service::open(options, Arc::new(VoterCircuit::build()), Some(pool), Arc::new(move |e| {
        let _ = tx.lock().unwrap().send(e);
    }))?;

    // Three guardians, any two of whom open the result.
    let mut n = Numbers::new(0x6775617264);
    let mut random = move |b: &mut [u8]| b.iter_mut().for_each(|x| *x = n.element().to_canonical_u64() as u8);
    let ceremony = [0x11u8; 32];
    let receive: Vec<BigUint> = (0..3)
        .map(|_| {
            let mut b = [0u8; 48];
            random(&mut b);
            zk_voting_prover::ecgfp5::scalar_from_bytes(&b)
        })
        .collect();
    let to: Vec<Point> = receive.iter().map(|s| Point::generator().mul(s)).collect();
    let dealings: Vec<Dealing> = (1..=3).map(|i| Dealing::new(&ceremony, i, 2, &to, &mut random)).collect::<Result<_>>()?;
    let keys = Keys::from_dealings(&ceremony, 2, &dealings)?;
    let mut secrets = vec![];
    for (j, r) in receive.iter().enumerate() {
        secrets.push(keys.my_share(&ceremony, &dealings, j + 1, r)?);
    }

    let mut e = Sample::new(7, domain(CHAIN_ID, ROLLUP, L2_ID), 1, 300, &[3, 2]);
    (e.start, e.end) = (2_000, 3_000);
    e.joint_key = keys.joint_key;
    let choices = [[0, 1], [2, 1], [2, 0], [1, 1], [2, 1], [0, 0], [2, 1], [2, 0], [1, 1]];
    let ballots: Vec<_> = choices.iter().enumerate().map(|(i, c)| e.ballot(&circuits.voter, 30 * i, c)).collect::<Result<_>>()?;
    say("ballots made");

    let ask = |v: Value| service.handle(&v);
    let mut requests = vec![];
    let mut request = |r: &Request, v: Value| -> Result<()> {
        let mut v = v;
        v["op"] = json!("request");
        v["index"] = json!(requests.len());
        v["election"] = json!(r.election());
        service.handle(&v)?;
        requests.push(json!({ "record": hex(&r.record()) }));
        Ok(())
    };
    let Request::Create { start: from, end, joint_key, options, question_starts, .. } = e.create() else { unreachable!() };
    request(&e.create(), json!({
        "kind": "create", "start": from, "end": end, "jointKey": point_hex(joint_key),
        "options": options, "questionStarts": question_starts,
    }))?;
    let entries = |p: &Request| {
        let Request::Page { entries, .. } = p else { unreachable!() };
        hex(&entries.iter().flat_map(|d| digest_bytes(*d)).collect::<Vec<_>>())
    };
    let pages = e.pages();
    for (i, p) in pages.iter().enumerate() {
        request(p, json!({ "kind": "page", "page": i, "entries": entries(p) }))?;
    }
    let mut batches = vec![];
    let mut seal = |time: u32| -> Result<()> {
        let b = ask(json!({ "op": "seal", "time": time }))?["batch"].clone();
        ensure!(!b.is_null(), "nothing to prove at {time}");
        batches.push(b);
        Ok(())
    };
    let send = |i: usize| ask(json!({ "op": "ballot", "ballot": hex(&ballot_bytes(&ballots[i].0.ballot)), "proof": hex(&ballots[i].1.to_bytes()) }));
    seal(1_100)?;
    // Seven ballots take two steps.
    (0..7).try_for_each(|i| send(i).map(drop))?;
    seal(2_100)?;
    send(7)?;
    let forced = ask(json!({ "op": "force", "ballot": hex(&ballot_bytes(&ballots[8].0.ballot)), "proof": hex(&ballots[8].1.to_bytes()) }))?;
    say("forced ballot proved");
    let r = e.forced(&ballots[8].0);
    request(&r, json!({
        "kind": "forced", "nullifier": forced["nullifier"], "roll": forced["roll"], "key": forced["key"],
        "ballot": hex(&ballot_bytes(&ballots[8].0.ballot)),
    }))?;
    seal(2_200)?;
    request(&Request::Close { election: 1 }, json!({ "kind": "close" }))?;
    seal(3_000)?;
    for _ in 0..batches.len() {
        let event = rx.recv()?;
        ensure!(event["event"] == "proved", "{event}");
        say(&format!("batch {} proved", event["number"]));
    }
    for i in 1..=batches.len() {
        let p = ask(json!({ "op": "proof", "number": i }))?;
        std::fs::write(out.join(format!("batch{i}.bin")), unhex(text(&p, "proof")?)?)?;
    }
    std::fs::write(out.join("forced.bin"), unhex(text(&forced, "proof")?)?)?;

    // Guardians 3 and 1 open the result.
    let sums = {
        let v = ask(json!({ "op": "election", "election": 1 }))?;
        let list = v["sums"].as_array().ok_or_else(|| anyhow!("no sums"))?.clone();
        let p = |v: &Value| parse_point(v.as_str().unwrap());
        let all: Vec<(Point, Point)> = list.iter().map(|s| Ok((p(&s[0])?, p(&s[1])?))).collect::<Result<_>>()?;
        all.try_into().map_err(|_| anyhow!("four sums"))?
    };
    let shares: Vec<Value> = [3usize, 1].iter().map(|&j| share_json(&DecryptionShare::new(j, &secrets[j - 1], &sums, &mut random))).collect();
    let result = ask(json!({ "op": "open", "election": 1, "leastBallots": 5, "keys": keys_json(&keys), "shares": shares }))?;
    say(&format!("result proved: {}", result["totals"]));
    std::fs::write(out.join("result.bin"), unhex(text(&result, "proof")?)?)?;

    let without_proof = |v: &Value| {
        let mut v = v.clone();
        v.as_object_mut().unwrap().retain(|k, _| k != "proof");
        v
    };
    let mut forced = without_proof(&forced);
    forced["ballot"] = json!(hex(&ballot_bytes(&ballots[8].0.ballot)));
    let fixture = json!({
        "about": "NOT FOR PROFIT. Made by voting_node/prover/src/bin/l1_fixture.rs. The secrets behind it are public: never use its keys.",
        "chainId": CHAIN_ID,
        "rollup": hex(&ROLLUP),
        "l2Id": L2_ID,
        "emptyState": digest_hex(L2State::new(ZERO).run.state),
        "election": {
            "start": from, "end": end, "questionSizes": e.question_sizes, "leastBallots": 5,
            "ceremony": hex(&ceremony), "keys": keys_json(&keys),
        },
        "pages": pages.iter().map(entries).collect::<Vec<_>>(),
        "requests": requests,
        "batches": batches,
        "forced": forced,
        "result": without_proof(&result),
    });
    std::fs::write(out.join("election.json"), serde_json::to_string_pretty(&fixture)? + "\n")?;
    let _ = std::fs::remove_dir_all(&dir);
    say("done");
    Ok(())
}
