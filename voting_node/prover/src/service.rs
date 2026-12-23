//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! The operator's prover service: the L2 state (Goldilocks Poseidon, ecGFp5 ballots) and the
//! batch pipeline behind a line-oriented JSON protocol, so the Node operator can drive it as a
//! child process. One request per line on stdin, one response per line on stdout:
//!
//!   {"id": 1, "op": "status"}
//!   {"id": 2, "op": "create", "election_id": 7, "config": "0x…32 bytes", "joint_key": [10 u64],
//!                             "question_sizes": [3, 2], "start": 50, "cutoff": 500}
//!   {"id": 3, "op": "register", "election_id": 7, "commitment": "0x…32 bytes"}
//!   {"id": 4, "op": "disqualify", "election_id": 7, "commitment": "0x…", "reason": 3}
//!   {"id": 5, "op": "close", "election_id": 7}
//!   {"id": 6, "op": "ballot", "election_id": 7, "nullifier": [8 u32], "ciphertexts": [[[10],[10]],…],
//!                             "proof": "0x…plonky2 proof bytes"}
//!   {"id": 10, "op": "forced", "election_id": 7, "nullifier": [8 u32], "eligible_root": "0x…",
//!                             "ciphertexts": […]}   an L1 forced ballot (`ForcedBallotQueued`),
//!                             queued with the priority ops in L1 order
//!   {"id": 7, "op": "seal", "batch_number": 1, "timestamp": 100, "out_dir": "batches/1"}
//!                             → roots, ops, commitment, "proof": "0x…" (L1 last layer, also
//!                               written to out_dir/proof.bin), records
//!   {"id": 8, "op": "force_prove", <ballot fields>}  → the claim and "proof" for L1's forceBallot
//!   {"id": 9, "op": "voter_prove", …}     test helper (--test-helpers only): it takes a
//!                               voter's secret, so it must never run for a real voter
//!
//! Responses: {"id": n, "ok": true, …} or {"id": n, "ok": false, "error": "…"}. A request can
//! be refused; it cannot stop the service or leave the state half changed. A batch that fails
//! to prove puts the state and both queues back as they were.
//!
//! Priority ops and ballots are queued and applied at `seal` (priority ops first, in arrival
//! order, as the batch proves them). A forced ballot is applied in the ballot lane (before
//! the L2 ballots) when the election is open and it was proved against the election's roll,
//! and is rejected in the priority lane otherwise. A batch ends before a priority op that
//! touches an election with a forced ballot accepted in that batch, since the ballot lane
//! runs after the priority lane. A ballot's voter proof is verified on arrival; a ballot
//! that no longer fits the state at seal time (window over, roll changed) is dropped and
//! reported; when that leaves nothing to prove, `seal` answers `"batch_number": null` and
//! proves nothing. One ballot waits per nullifier, the last one sent. Applied ops are appended to
//! `state_log` (readable by its owner only: it holds every ciphertext next to its nullifier)
//! so a restart replays the state.

use std::collections::VecDeque;
use std::fs::OpenOptions;
use std::io::Write as _;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;

use anyhow::{anyhow, bail, ensure, Context, Result};
use num::bigint::BigUint;
use plonky2::field::types::{Field, Field64, PrimeField64};
use serde_json::{json, Value};

use crate::circuit::Proof;
use crate::ecgfp5::Point;
use crate::pipeline::{Pipeline, Shape};
use crate::state::*;
use crate::voter::{
    identity_commitment, roll_bits, Ciphertext, SignedBallot, VoterClaim, VoterSecret, VoterStatement,
};

pub struct Service {
    pub pipeline: Pipeline,
    pub state: State,
    pub chain_id: u32,
    pub rollup: [u8; 20],
    pending_priority: VecDeque<Value>,
    pending_ballots: VecDeque<SignedBallot>,
    /// `state` with the waiting priority ops applied, to check the next one against. Kept from
    /// request to request: replaying the queue for each one would take hours for a large roll.
    probe: Option<State>,
    /// Answer `voter_prove`, `test_key` and `identity` (they take secrets).
    pub test_helpers: bool,
    log_path: Option<PathBuf>,
    pub batches: u64,
    /// The last-layer proof of the last `seal` or `force_prove` (fixtures trace it).
    pub last_l1_proof: Option<crate::keccak_wrap::L1Proof>,
}

// ------------------------------------------------------------------- encodings

fn hex32(v: &Value) -> Result<[u8; 32]> {
    let s = v.as_str().ok_or_else(|| anyhow!("expected a hex string"))?;
    let b = hex_decode(s)?;
    b.try_into().map_err(|_| anyhow!("expected 32 bytes"))
}

pub fn hex_decode(s: &str) -> Result<Vec<u8>> {
    // By bytes: the text comes from anyone, and slicing a str inside a character panics.
    let b = s.strip_prefix("0x").unwrap_or(s).as_bytes();
    ensure!(b.len() % 2 == 0, "odd hex length");
    let digit = |c: u8| (c as char).to_digit(16).ok_or_else(|| anyhow!("not a hex string"));
    b.chunks_exact(2).map(|p| Ok((digit(p[0])? * 16 + digit(p[1])?) as u8)).collect()
}

pub fn hex_encode(b: &[u8]) -> String {
    let mut s = String::with_capacity(2 + 2 * b.len());
    s.push_str("0x");
    for x in b {
        s.push_str(&format!("{x:02x}"));
    }
    s
}

fn u64s(v: &Value) -> Result<Vec<u64>> {
    v.as_array()
        .ok_or_else(|| anyhow!("expected an array"))?
        .iter()
        .map(|x| match x {
            Value::String(s) => s.parse::<u64>().map_err(Into::into),
            Value::Number(n) => n.as_u64().ok_or_else(|| anyhow!("bad number")),
            _ => bail!("expected a number"),
        })
        .collect()
}

fn felt(x: u64) -> Result<F> {
    ensure!(x < F::ORDER, "not a canonical Goldilocks element");
    Ok(F::from_canonical_u64(x))
}

pub fn point_from(v: &Value) -> Result<Point> {
    let limbs = u64s(v)?;
    ensure!(limbs.len() == 10, "a point is 10 limbs");
    let e: Vec<F> = limbs.iter().map(|&x| felt(x)).collect::<Result<_>>()?;
    let p = Point::Affine {
        x: plonky2::field::extension::quintic::QuinticExtension(e[..5].try_into().unwrap()),
        y: plonky2::field::extension::quintic::QuinticExtension(e[5..].try_into().unwrap()),
    };
    ensure!(p.on_curve(), "point is not on the curve");
    Ok(p)
}

pub fn point_json(p: Point) -> Value {
    json!(p.limbs().iter().map(|e| e.to_canonical_u64().to_string()).collect::<Vec<_>>())
}

/// A digest as 32 bytes (4 canonical big-endian elements).
pub fn digest_from(v: &Value) -> Result<Digest> {
    let b = hex32(v)?;
    let e: Vec<F> = (0..4).map(|i| felt(u64::from_be_bytes(b[8 * i..8 * i + 8].try_into().unwrap()))).collect::<Result<_>>()?;
    Ok(Digest { elements: e.try_into().unwrap() })
}

fn ciphertexts_from(v: &Value) -> Result<Vec<Ciphertext>> {
    v.as_array()
        .ok_or_else(|| anyhow!("ciphertexts must be an array"))?
        .iter()
        .map(|pair| {
            let a = pair.as_array().ok_or_else(|| anyhow!("a ciphertext is [c1, c2]"))?;
            ensure!(a.len() == 2, "a ciphertext is [c1, c2]");
            Ok((point_from(&a[0])?, point_from(&a[1])?))
        })
        .collect()
}

fn ciphertexts_json(cts: &[Ciphertext]) -> Value {
    json!(cts.iter().map(|(a, b)| json!([point_json(*a), point_json(*b)])).collect::<Vec<_>>())
}

fn nullifier_from(v: &Value) -> Result<[u32; NULLIFIER_LIMBS]> {
    let limbs = u64s(v)?;
    ensure!(limbs.iter().all(|&x| x <= u32::MAX as u64), "nullifier limbs are 32-bit");
    limbs.iter().map(|&x| x as u32).collect::<Vec<_>>().try_into().map_err(|_| anyhow!("nullifier is 8 limbs"))
}

fn field_u64(v: &Value, key: &str) -> Result<u64> {
    v.get(key).and_then(Value::as_u64).ok_or_else(|| anyhow!("missing or bad `{key}`"))
}

impl Service {
    pub fn new(shape: Shape, chain_id: u32, rollup: [u8; 20], log_path: Option<PathBuf>, log: &dyn Fn(&str)) -> Result<Self> {
        let pipeline = Pipeline::build(shape, log);
        let mut s = Self {
            pipeline,
            state: State::new(),
            chain_id,
            rollup,
            pending_priority: VecDeque::new(),
            pending_ballots: VecDeque::new(),
            probe: None,
            test_helpers: false,
            log_path,
            batches: 0,
            last_l1_proof: None,
        };
        s.replay(log)?;
        Ok(s)
    }

    pub fn domain(&self) -> Digest {
        domain_of(self.chain_id, &self.rollup)
    }

    fn replay(&mut self, log: &dyn Fn(&str)) -> Result<()> {
        let Some(path) = self.log_path.clone() else { return Ok(()) };
        let Ok(text) = std::fs::read_to_string(&path) else { return Ok(()) };
        let mut n = 0;
        for line in text.lines().filter(|l| !l.trim().is_empty()) {
            let v: Value = serde_json::from_str(line)?;
            match v["op"].as_str() {
                Some("batch") => self.batches = field_u64(&v, "batch_number")?,
                Some("ballot") => {
                    let b = SignedBallot {
                        election_id: field_u64(&v, "election_id")? as u32,
                        nullifier: u64s(&v["nullifier"])?.iter().map(|&x| x as u32).collect::<Vec<_>>().try_into().map_err(|_| anyhow!("nullifier"))?,
                        ciphertexts: ciphertexts_from(&v["ciphertexts"])?,
                        commitment: digest_from(&v["commitment"])?,
                        proof: self.dummy_proof(),
                    };
                    self.state.apply_ballot(&b, field_u64(&v, "timestamp")?)?;
                }
                Some("forced_accepted") => {
                    let (b, root) = self.forced_from(&v)?;
                    self.state.apply_forced(&b, root)?;
                }
                _ => {
                    self.apply_priority(&v)?;
                }
            }
            n += 1;
        }
        log(&format!("replayed {n} ops from {}; state root {}", path.display(), hex_encode(&digest_bytes(self.state.root()))));
        Ok(())
    }

    /// A forced ballot request as a ballot with the dummy voter proof, and its claimed root.
    fn forced_from(&self, v: &Value) -> Result<(SignedBallot, Digest)> {
        let ciphertexts = ciphertexts_from(&v["ciphertexts"])?;
        Ok((
            SignedBallot {
                election_id: field_u64(v, "election_id")? as u32,
                nullifier: nullifier_from(&v["nullifier"])?,
                commitment: crate::voter::ballot_commitment(&ciphertexts),
                ciphertexts,
                proof: self.dummy_proof(),
            },
            digest_from(&v["eligible_root"])?,
        ))
    }

    fn dummy_proof(&self) -> Proof {
        // Replay does not re-verify voter proofs; the state transition needs none.
        self.pipeline.chunk.dummy_voter_proof().clone()
    }

    fn append_log(&self, v: &Value) -> Result<()> {
        if let Some(path) = &self.log_path {
            let mut options = OpenOptions::new();
            options.create(true).append(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
            writeln!(options.open(path)?, "{v}")?;
        }
        Ok(())
    }

    fn apply_priority(&mut self, v: &Value) -> Result<PriorityWitness> {
        apply_priority(&mut self.state, v)
    }

    /// Check a voter proof and its binding to this deployment; returns the claim.
    fn check_ballot(&self, b: &SignedBallot) -> Result<VoterClaim> {
        self.pipeline.voter.data.verify(b.proof.clone()).context("voter proof does not verify")?;
        let claim = VoterClaim::of(&b.proof.public_inputs);
        ensure!(claim.domain == self.domain(), "voter proof is for another deployment");
        ensure!(claim.election_id == b.election_id, "voter proof is for another election");
        ensure!(claim.nullifier == b.nullifier, "nullifier differs from the proof");
        ensure!(claim.commitment == b.commitment, "commitment differs from the proof");
        ensure!(crate::voter::ballot_commitment(&b.ciphertexts) == b.commitment, "ciphertexts do not match the commitment");
        Ok(claim)
    }

    fn ballot_from(&self, v: &Value) -> Result<SignedBallot> {
        let proof_bytes = hex_decode(v["proof"].as_str().ok_or_else(|| anyhow!("missing proof"))?)?;
        let proof = Proof::from_bytes(proof_bytes, &self.pipeline.voter.data.common).map_err(|e| anyhow!("bad proof: {e}"))?;
        let ciphertexts = ciphertexts_from(&v["ciphertexts"])?;
        Ok(SignedBallot {
            election_id: field_u64(v, "election_id")? as u32,
            nullifier: nullifier_from(&v["nullifier"])?,
            commitment: crate::voter::ballot_commitment(&ciphertexts),
            ciphertexts,
            proof,
        })
    }

    /// Answer one request. Whatever it contains, the service is as it was when it fails.
    pub fn handle(&mut self, req: &Value, log: &dyn Fn(&str)) -> Result<Value> {
        match catch_unwind(AssertUnwindSafe(|| self.answer(req, log))) {
            Ok(answer) => answer,
            Err(panic) => {
                self.probe = None;
                bail!("the request could not be handled: {}", panic_text(&*panic))
            }
        }
    }

    /// The state with every waiting priority op applied.
    fn probe(&mut self) -> Result<&mut State> {
        if self.probe.is_none() {
            let mut probe = self.state.clone();
            for p in self.pending_priority.iter().filter(|p| p["op"] != "forced") {
                apply_priority(&mut probe, p)?;
            }
            self.probe = Some(probe);
        }
        Ok(self.probe.as_mut().unwrap())
    }

    fn answer(&mut self, req: &Value, log: &dyn Fn(&str)) -> Result<Value> {
        if matches!(req["op"].as_str(), Some("voter_prove" | "test_key" | "identity")) {
            ensure!(self.test_helpers, "this op takes a secret and is for tests: start zkv_prover with --test-helpers");
        }
        match req["op"].as_str().unwrap_or("") {
            "status" => Ok(json!({
                "state_root": hex_encode(&digest_bytes(self.state.root())),
                "domain": hex_encode(&digest_bytes(self.domain())),
                "batches": self.batches,
                "pending_priority": self.pending_priority.len(),
                "pending_ballots": self.pending_ballots.len(),
                "shape": self.pipeline.shape,
            })),
            "forced" => {
                let (b, _) = self.forced_from(req)?;
                ensure!(self.state.leaves.contains_key(&b.election_id)
                    || self.pending_priority.iter().any(|p| p["op"] == "create" && p["election_id"] == req["election_id"]),
                    "unknown election");
                self.pending_priority.push_back(req.clone());
                Ok(json!({ "queued": self.pending_priority.len(), "commitment": hex_encode(&digest_bytes(b.commitment)) }))
            }
            "create" | "register" | "disqualify" | "close" => {
                if let Err(e) = apply_priority(self.probe()?, req) {
                    self.probe = None;
                    return Err(e);
                }
                self.pending_priority.push_back(req.clone());
                Ok(json!({ "queued": self.pending_priority.len() }))
            }
            "ballot" => {
                let b = self.ballot_from(req)?;
                self.check_ballot(&b)?;
                let commitment = hex_encode(&digest_bytes(b.commitment));
                // A voter's last ballot counts, and waits in one place however often it is sent.
                self.pending_ballots.retain(|w| (w.election_id, w.nullifier) != (b.election_id, b.nullifier));
                self.pending_ballots.push_back(b);
                Ok(json!({ "queued": self.pending_ballots.len(), "commitment": commitment }))
            }
            "seal" => self.seal(
                field_u64(req, "batch_number")?,
                field_u64(req, "timestamp")?,
                req["out_dir"].as_str().map(PathBuf::from),
                log,
            ),
            "force_prove" => self.force_prove(req, log),
            "voter_prove" => self.voter_prove(req),
            // Test helper: the public key s G for a secret s (a stand-in for the guardians' DKG).
            "test_key" => {
                let secret: BigUint = req["secret"].as_str().ok_or_else(|| anyhow!("secret"))?.parse()?;
                Ok(json!({ "joint_key": point_json(crate::ecgfp5::generator().mul(&secret)) }))
            }
            "identity" => {
                let t = u64s(&req["trapdoor"])?;
                let s = u64s(&req["secret"])?;
                ensure!(t.len() == 4 && s.len() == 4, "trapdoor and secret are 4 elements each");
                let f = |v: &[u64]| -> Result<[F; 4]> { Ok([felt(v[0])?, felt(v[1])?, felt(v[2])?, felt(v[3])?]) };
                Ok(json!({ "commitment": hex_encode(&digest_bytes(identity_commitment(f(&t)?, f(&s)?))) }))
            }
            other => bail!("unknown op {other:?}"),
        }
    }

    fn seal(&mut self, batch_number: u64, timestamp: u64, out_dir: Option<PathBuf>, log: &dyn Fn(&str)) -> Result<Value> {
        ensure!(batch_number == self.batches + 1, "next batch is {}", self.batches + 1);
        let before = (self.state.clone(), self.pending_priority.clone(), self.pending_ballots.clone());
        let sealed = catch_unwind(AssertUnwindSafe(|| self.seal_now(batch_number, timestamp, out_dir, log)));
        let error = match sealed {
            Ok(Ok(batch)) => return Ok(batch),
            Ok(Err(e)) => e,
            Err(panic) => anyhow!("{}", panic_text(&*panic)),
        };
        // `batches` and the log change last, once the proof exists.
        (self.state, self.pending_priority, self.pending_ballots) = before;
        self.probe = None;
        Err(error.context(format!("batch {batch_number} could not be proved; nothing was changed")))
    }

    fn seal_now(&mut self, batch_number: u64, timestamp: u64, out_dir: Option<PathBuf>, log: &dyn Fn(&str)) -> Result<Value> {
        let prev = self.state.root();
        let shape = self.pipeline.shape;

        let mut priority = Vec::new();
        let mut priority_records = Vec::new();
        let mut applied = Vec::new();
        // Forced ballots to apply in the ballot lane, and the elections they touch.
        let mut forced = Vec::new();
        let mut touched = std::collections::HashSet::new();
        while let Some(op) = self.pending_priority.pop_front() {
            let id = field_u64(&op, "election_id")? as u32;
            if op["op"] == "forced" {
                let (b, root) = self.forced_from(&op)?;
                if self.state.forced_applies(id, root) {
                    if forced.len() == shape.max_ballots() {
                        self.pending_priority.push_front(op);
                        break;
                    }
                    touched.insert(id);
                    forced.push((b, root, op));
                    continue;
                }
            } else if touched.contains(&id) {
                self.pending_priority.push_front(op);
                break;
            }
            if priority.len() == shape.priority_slots {
                self.pending_priority.push_front(op);
                break;
            }
            let w = self.apply_priority(&op)?;
            priority_records.push(hex_encode(&priority_record(&w)));
            priority.push(w);
            applied.push(op);
        }

        let mut ballots = Vec::new();
        let mut ballot_records = Vec::new();
        let mut accepted = Vec::new();
        let mut dropped = Vec::new();
        for (b, root, op) in forced {
            let w = self.state.apply_forced(&b, root)?;
            ballot_records.push(hex_encode(&ballot_record(b.election_id, &b.nullifier, ballot_field(&w), true)));
            let mut entry = op.clone();
            entry["op"] = json!("forced_accepted");
            accepted.push(entry);
            ballots.push(w);
        }
        // Ballots for an election that has not started at this batch's time wait for the next.
        let mut later = VecDeque::new();
        let mut drop_ballot = |b: &SignedBallot, reason: String| {
            dropped.push(json!({
                "election_id": b.election_id, "nullifier": b.nullifier,
                "commitment": hex_encode(&digest_bytes(b.commitment)), "reason": reason,
            }))
        };
        while ballots.len() < shape.max_ballots() {
            let Some(b) = self.pending_ballots.pop_front() else { break };
            if self.state.leaves.get(&b.election_id).is_some_and(|l| timestamp < l.start_time) {
                later.push_back(b);
                continue;
            }
            let claim = VoterClaim::of(&b.proof.public_inputs);
            let fits = self.state.leaves.get(&b.election_id).map(|l| {
                l.eligible_root == claim.eligible_root && l.election_key == claim.election_key
            });
            if fits != Some(true) {
                drop_ballot(&b, "roll or key changed".into());
                continue;
            }
            match self.state.apply_ballot(&b, timestamp) {
                Ok(w) => {
                    ballot_records.push(hex_encode(&ballot_record(b.election_id, &b.nullifier, b.commitment, false)));
                    accepted.push(json!({
                        "op": "ballot", "election_id": b.election_id, "nullifier": b.nullifier,
                        "ciphertexts": ciphertexts_json(&b.ciphertexts),
                        "commitment": hex_encode(&digest_bytes(b.commitment)), "timestamp": timestamp,
                    }));
                    ballots.push(w);
                }
                Err(e) => drop_ballot(&b, e.to_string()),
            }
        }

        later.append(&mut self.pending_ballots);
        self.pending_ballots = later;
        // Every ballot was dropped, or waits: a batch of nothing would only cost L1 gas.
        if priority.is_empty() && ballots.is_empty() && !(dropped.is_empty() && self.pending_ballots.is_empty()) {
            return Ok(json!({ "batch_number": null, "dropped": dropped }));
        }

        let sealed = self.pipeline.prove(
            self.chain_id,
            &self.rollup,
            batch_number,
            timestamp,
            prev,
            self.state.root(),
            &priority,
            &ballots,
            log,
        )?;
        let proof = match &out_dir {
            Some(dir) => self.pipeline.wrap.export(&sealed.proof, dir)?,
            None => self.pipeline.wrap.encode(&sealed.proof)?,
        };
        self.last_l1_proof = Some(sealed.proof);
        for op in &applied {
            self.append_log(op)?;
        }
        for b in &accepted {
            self.append_log(b)?;
        }
        self.append_log(&json!({ "op": "batch", "batch_number": batch_number }))?;
        self.batches = batch_number;
        Ok(json!({
            "batch_number": batch_number,
            "timestamp": timestamp,
            "prev_root": hex_encode(&digest_bytes(sealed.prev_root)),
            "new_root": hex_encode(&digest_bytes(sealed.new_root)),
            "ops": hex_encode(&sealed.ops),
            "commitment": hex_encode(&sealed.commitment),
            "proof": hex_encode(&proof),
            "priority_records": priority_records,
            "ballot_records": ballot_records,
            "dropped": dropped,
            "seconds": sealed.seconds,
            "out_dir": out_dir.map(|d| d.display().to_string()),
        }))
    }

    /// A forced ballot's L1 proof: the voter proof re-proved through `forced.rs` and the Keccak
    /// last layer, with the claim fields `ZkVotingRollup.forceBallot` takes.
    fn force_prove(&mut self, req: &Value, log: &dyn Fn(&str)) -> Result<Value> {
        let b = self.ballot_from(req)?;
        let claim = self.check_ballot(&b)?;
        let t = std::time::Instant::now();
        let (proof, value) = self.pipeline.forced.prove(&b.proof, self.chain_id, &self.rollup)?;
        log(&format!("forced ballot proved in {:.1?}", t.elapsed()));
        let encoded = self.pipeline.forced.wrap.encode(&proof)?;
        self.last_l1_proof = Some(proof);
        Ok(json!({
            "election_id": claim.election_id,
            "eligible_root": hex_encode(&digest_bytes(claim.eligible_root)),
            "nullifier": hex_encode(&claim.nullifier.iter().flat_map(|l| l.to_be_bytes()).collect::<Vec<_>>()),
            "commitment": hex_encode(&digest_bytes(claim.commitment)),
            "election_key": hex_encode(&digest_bytes(claim.election_key)),
            "nullifier_limbs": claim.nullifier,
            "ciphertexts": ciphertexts_json(&b.ciphertexts),
            "claim": hex_encode(&value),
            "proof": hex_encode(&encoded),
        }))
    }

    /// Test helper: what a voter's browser does. Find its roll entry, encrypt the choice, prove.
    /// The randomness comes from `seed`, so a test can repeat it; whoever knows the seed can
    /// read the vote. A real voter's device draws it from the system's secure generator.
    fn voter_prove(&self, v: &Value) -> Result<Value> {
        let id = field_u64(v, "election_id")? as u32;
        let t = u64s(&v["trapdoor"])?;
        let s = u64s(&v["secret"])?;
        let f = |v: &[u64]| -> Result<[F; 4]> { Ok([felt(v[0])?, felt(v[1])?, felt(v[2])?, felt(v[3])?]) };
        let (trapdoor, secret) = (f(&t)?, f(&s)?);
        let leaf = self.state.leaves.get(&id).ok_or_else(|| anyhow!("unknown election"))?;
        let commitment = identity_commitment(trapdoor, secret);
        let member = self.state.members[&id].get(&member_bits(commitment));
        ensure!(member.elements[0] == F::ONE, "not on the roll");
        let index = member.elements[1].to_canonical_u64() as u32;
        let (joint_key, option_count, question_starts) = self.state.keys[&id];
        let seed = field_u64(v, "seed")?;
        let randomness = (0..option_count).map(|i| test_randomness(seed, i as u64)).collect();
        let ballot = self.pipeline.voter.prove(
            &VoterSecret { trapdoor, secret, roll_index: index, roll_siblings: self.state.rolls[&id].siblings(&roll_bits(index)) },
            &VoterStatement {
                domain: self.domain(),
                election_id: id,
                eligible_root: leaf.eligible_root,
                joint_key,
                question_sizes: crate::voter::question_sizes(option_count, question_starts),
                choices: u64s(&v["choices"])?.into_iter().map(|c| c as usize).collect(),
                randomness,
            },
        )?;
        Ok(json!({
            "election_id": id,
            "nullifier": ballot.nullifier,
            "ciphertexts": ciphertexts_json(&ballot.ciphertexts),
            "commitment": hex_encode(&digest_bytes(ballot.commitment)),
            "proof": hex_encode(&ballot.proof.to_bytes()),
        }))
    }
}

/// Independent-looking randomness for one option of a test ballot: 64 bytes of SHA-256 output,
/// reduced. (Values that differ by a known amount would let anyone read the vote.)
fn test_randomness(seed: u64, option: u64) -> BigUint {
    let block = |n: u8| {
        let mut v = b"zk-voting test ballot randomness".to_vec();
        v.extend_from_slice(&seed.to_be_bytes());
        v.extend_from_slice(&option.to_be_bytes());
        v.push(n);
        sha256(&v)
    };
    BigUint::from_bytes_be(&[block(0), block(1)].concat()) % crate::ecgfp5::order()
}

fn panic_text(panic: &(dyn std::any::Any + Send)) -> String {
    let text = panic.downcast_ref::<String>().cloned().or_else(|| panic.downcast_ref::<&str>().map(|s| s.to_string()));
    text.unwrap_or_else(|| "internal error".into())
}

/// Apply one priority op request to a state, returning its witness.
pub fn apply_priority(state: &mut State, v: &Value) -> Result<PriorityWitness> {
    let id = field_u64(v, "election_id")? as u32;
    match v["op"].as_str() {
        Some("create") => state.create(
            id,
            hex32(&v["config"])?,
            point_from(&v["joint_key"])?,
            &u64s(&v["question_sizes"])?.into_iter().map(|q| q as usize).collect::<Vec<_>>(),
            field_u64(v, "start")?,
            field_u64(v, "cutoff")?,
        ),
        Some("register") => state.register(id, digest_from(&v["commitment"])?),
        Some("disqualify") => state.disqualify(id, digest_from(&v["commitment"])?, field_u64(v, "reason")? as u16),
        Some("close") => state.close(id),
        // A forced ballot that reaches the priority lane is a rejection.
        Some("forced") => state.forced_reject(
            id,
            nullifier_from(&v["nullifier"])?,
            crate::voter::ballot_commitment(&ciphertexts_from(&v["ciphertexts"])?),
            digest_from(&v["eligible_root"])?,
        ),
        other => bail!("unknown priority op {other:?}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_from_anyone_is_refused_without_a_panic() {
        assert_eq!(hex_decode("0x00ff10").unwrap(), [0, 255, 16]);
        assert_eq!(hex_decode("").unwrap(), Vec::<u8>::new());
        // Two characters of two and three bytes: slicing this text by index panics.
        for bad in ["€a", "0x€a", "ab€", "+1", "0x0", "zz", "é"] {
            assert!(hex_decode(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn nullifier_limbs_are_32_bits_or_refused() {
        assert_eq!(nullifier_from(&json!([1, 2, 3, 4, 5, 6, 7, 4_294_967_295u64])).unwrap()[7], u32::MAX);
        assert!(nullifier_from(&json!([1, 2, 3, 4, 5, 6, 7, 4_294_967_296u64])).is_err());
        assert!(nullifier_from(&json!([1, 2, 3])).is_err());
    }

    #[test]
    fn test_randomness_gives_unrelated_values() {
        let r: Vec<BigUint> = (0..3).map(|i| test_randomness(7, i)).collect();
        assert!(r.iter().all(|x| x.bits() > 300), "about the size of the group order");
        assert!(r[0] != r[1] && r[1] != r[2]);
        assert_eq!(r[0], test_randomness(7, 0));
    }
}
