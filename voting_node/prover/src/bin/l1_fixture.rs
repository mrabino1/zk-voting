//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! cargo run --release --bin l1_fixture [-- <out dir>]
//! cargo run --release --bin l1_fixture -- --check
//!
//! `--check` only builds the circuits (about 75 s, no proving) and fails if the committed
//! `FriBatchVerifierConstants.sol` is not what they produce: run the full command after any
//! circuit change and commit what it writes.
//!
//! Runs the operator's prover service (default shape, so the production circuits) through a
//! small election and writes what the contracts' tests read, for n = 1, 2, 3, 4:
//!
//! - `proof<n>.bin`, `commitment<n>.txt` (decimal), `trace<n>.json`: batch n's last-layer proof,
//!   the commitment it proves, and the verifier's intermediate values. Batch 1 creates an
//!   election with two questions (3 and 2 options) and registers two voters; batch 2
//!   carries one ballot.
//! - `forced1.bin`, `forced1.json`, `forced_trace1.json`: a forced ballot's last-layer proof,
//!   the claim fields and ciphertexts `forceBallot` takes, and its trace.
//! - Batch 3 applies that forced ballot from the L1 queue; batch 4 closes the election after
//!   its cutoff. `rollup_v2.json` holds the L1 requests and the four batches' records and
//!   roots, for `ZkVotingRollupV2`'s end-to-end test.
//!
//! It also regenerates `smart-contracts/src/verifiers/fri/FriBatchVerifierConstants.sol`, the
//! batch and forced-ballot verifying keys.

use std::path::PathBuf;

use anyhow::{anyhow, Result};
use num::bigint::BigUint;
use serde_json::{json, Value};
use zk_voting_prover::keccak_wrap::solidity_constants;
use zk_voting_prover::pipeline::Shape;
use zk_voting_prover::service::{hex_decode, Service};

pub const CHAIN_ID: u32 = 11_155_111;
pub const ROLLUP: [u8; 20] = [0xab; 20];

fn call(s: &mut Service, req: Value) -> Result<Value> {
    let log = |m: &str| println!("  {m}");
    s.handle(&req, &log).map_err(|e| anyhow!("{}: {e}", req["op"]))
}

const CONSTANTS: &str = "../../smart-contracts/src/verifiers/fri/FriBatchVerifierConstants.sol";

fn main() -> Result<()> {
    if std::env::args().nth(1).as_deref() == Some("--check") {
        let log = |m: &str| println!("{m}");
        let p = zk_voting_prover::pipeline::Pipeline::build(Shape::DEFAULT, &log);
        let expected = solidity_constants(&p.wrap, &p.forced.wrap)?;
        let committed = std::fs::read_to_string(CONSTANTS)?;
        if committed != expected {
            eprintln!("{CONSTANTS} is stale: run `cargo run --release --bin l1_fixture` and commit the new fixtures");
            std::process::exit(1);
        }
        println!("verifying keys match the circuits");
        return Ok(());
    }
    let out = PathBuf::from(
        std::env::args()
            .nth(1)
            .unwrap_or_else(|| "../../smart-contracts/test/fixtures/l1".into()),
    );
    std::fs::create_dir_all(&out)?;
    let log = |m: &str| println!("{m}");
    let mut s = Service::new(Shape::DEFAULT, CHAIN_ID, ROLLUP, None, &log)?;
    s.test_helpers = true;

    let key = call(&mut s, json!({ "op": "test_key", "secret": "31337" }))?["joint_key"].clone();
    let voters = [
        ([1u64, 2, 3, 4], [5u64, 6, 7, 8]),
        ([9u64, 10, 11, 12], [13u64, 14, 15, 16]),
    ];
    call(
        &mut s,
        json!({ "op": "create", "election_id": 1, "config": format!("0x{}", "09".repeat(32)),
                "joint_key": key, "question_sizes": [3, 2], "start": 50, "cutoff": 500 }),
    )?;
    let genesis = call(&mut s, json!({ "op": "status" }))?["state_root"].clone();
    let mut registered = Vec::new();
    for (t, sec) in voters {
        let c = call(&mut s, json!({ "op": "identity", "trapdoor": t, "secret": sec }))?["commitment"].clone();
        call(&mut s, json!({ "op": "register", "election_id": 1, "commitment": c }))?;
        registered.push(c);
    }
    let batch = |s: &mut Service, n: u64, ts: u64| -> Result<Value> {
        let r = call(s, json!({ "op": "seal", "batch_number": n, "timestamp": ts }))?;
        let proof = hex_decode(r["proof"].as_str().unwrap())?;
        let commitment = hex_decode(r["commitment"].as_str().unwrap())?;
        std::fs::write(out.join(format!("proof{n}.bin")), &proof)?;
        std::fs::write(
            out.join(format!("commitment{n}.txt")),
            format!("{}\n", BigUint::from_bytes_be(&commitment)),
        )?;
        let trace = s.pipeline.wrap.trace(s.last_l1_proof.as_ref().unwrap())?;
        std::fs::write(
            out.join(format!("trace{n}.json")),
            serde_json::to_string_pretty(&trace)? + "\n",
        )?;
        println!(
            "wrote proof{n}.bin ({} bytes, {:.1} s)",
            proof.len(),
            r["seconds"].as_f64().unwrap_or(0.0)
        );
        let keep = [
            "batch_number",
            "timestamp",
            "prev_root",
            "new_root",
            "commitment",
            "priority_records",
            "ballot_records",
        ];
        Ok(Value::Object(
            keep.iter().map(|k| (k.to_string(), r[*k].clone())).collect(),
        ))
    };
    let b1 = batch(&mut s, 1, 100)?;

    // Two questions: options 0..2, then 3..4. One choice per question.
    let vote = |s: &mut Service, who: usize, choices: [u64; 2]| {
        let (t, sec) = voters[who];
        call(
            s,
            json!({ "op": "voter_prove", "election_id": 1, "trapdoor": t, "secret": sec,
                        "choices": choices, "seed": 7 + who as u64 }),
        )
    };
    let mut ballot = vote(&mut s, 0, [2, 0])?;
    ballot["op"] = json!("ballot");
    call(&mut s, ballot)?;
    let b2 = batch(&mut s, 2, 250)?;

    let mut forced = vote(&mut s, 1, [1, 1])?;
    forced["op"] = json!("force_prove");
    let r = call(&mut s, forced)?;
    let proof = hex_decode(r["proof"].as_str().unwrap())?;
    std::fs::write(out.join("forced1.bin"), &proof)?;
    let mut claim = r.clone();
    claim.as_object_mut().unwrap().remove("proof");
    claim["chain_id"] = json!(CHAIN_ID);
    claim["rollup"] = json!(format!("0x{}", "ab".repeat(20)));
    claim["claim_decimal"] = json!(BigUint::from_bytes_be(&hex_decode(r["claim"].as_str().unwrap())?).to_string());
    std::fs::write(out.join("forced1.json"), serde_json::to_string_pretty(&claim)? + "\n")?;
    let wrap = &s.pipeline.forced.wrap;
    std::fs::write(
        out.join("forced_trace1.json"),
        serde_json::to_string_pretty(&wrap.trace(s.last_l1_proof.as_ref().unwrap())?)? + "\n",
    )?;
    println!("wrote forced1.bin ({} bytes)", proof.len());

    // L1 queues the forced ballot (`ForcedBallotQueued`); batch 3 applies it.
    let ciphertexts: Vec<String> = r["ciphertexts"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|pair| pair.as_array().unwrap().iter().flat_map(|p| p.as_array().unwrap().clone()))
        .map(|l| l.as_str().unwrap().to_string())
        .collect();
    call(
        &mut s,
        json!({ "op": "forced", "election_id": 1, "nullifier": r["nullifier_limbs"],
                "eligible_root": r["eligible_root"], "ciphertexts": r["ciphertexts"] }),
    )?;
    let b3 = batch(&mut s, 3, 300)?;

    // Batch 4 closes the election after its cutoff (500).
    call(&mut s, json!({ "op": "close", "election_id": 1 }))?;
    let b4 = batch(&mut s, 4, 600)?;
    // What `ZkVotingRollupV2`'s end-to-end test replays: the L1 requests, then the batches.
    let v2 = json!({
        "chain_id": CHAIN_ID,
        "rollup": format!("0x{}", "ab".repeat(20)),
        "genesis_root": genesis,
        "election": { "id": 1, "config": format!("0x{}", "09".repeat(32)), "start": 50, "cutoff": 500,
                      "question_sizes": [3, 2], "joint_key": key },
        "registered": registered,
        "forced": { "eligible_root": r["eligible_root"], "nullifier": r["nullifier"],
                    "commitment": r["commitment"], "ciphertexts": ciphertexts },
        "batch1": b1,
        "batch2": b2,
        "batch3": b3,
        "batch4": b4,
    });
    std::fs::write(out.join("rollup_v2.json"), serde_json::to_string_pretty(&v2)? + "\n")?;

    let sol = PathBuf::from(CONSTANTS);
    std::fs::write(&sol, solidity_constants(&s.pipeline.wrap, &s.pipeline.forced.wrap)?)?;
    println!("wrote {} and {}", out.display(), sol.display());
    Ok(())
}
