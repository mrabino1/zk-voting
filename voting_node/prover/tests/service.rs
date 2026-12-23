//! NOT FOR PROFIT - civic public good, not a commercial product.
//! The operator's service: what it takes, what it refuses, and that nothing gets lost.

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use serde_json::{json, Value};
use zk_voting_prover::config::VoterProof;
use zk_voting_prover::forced::ballot_bytes;
use zk_voting_prover::sample::Sample;
use zk_voting_prover::service::{Options, Service};
use zk_voting_prover::state::*;
use zk_voting_prover::voter::VoterCircuit;
use zk_voting_prover::wire::*;

const PLACE: (u64, [u8; 20], u32) = (31337, [0xab; 20], 7);

fn voter() -> Arc<VoterCircuit> {
    static V: OnceLock<Arc<VoterCircuit>> = OnceLock::new();
    V.get_or_init(|| Arc::new(VoterCircuit::build())).clone()
}

fn open(dir: &Path) -> Service {
    let options = Options { chain_id: PLACE.0, rollup: PLACE.1, l2_id: PLACE.2, dir: dir.into(), batch_ballots: 100 };
    Service::open(options, voter(), None, Arc::new(|_| {})).unwrap()
}

fn dir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("zkv-service-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    d
}

fn request(index: usize, r: &Request) -> Value {
    let mut v = match r {
        Request::Create { start, end, joint_key, options, question_starts, .. } => json!({
            "kind": "create", "start": start, "end": end, "jointKey": point_hex(*joint_key),
            "options": options, "questionStarts": question_starts,
        }),
        Request::Page { page, entries, .. } => {
            json!({ "kind": "page", "page": page, "entries": hex(&entries.iter().flat_map(|e| digest_bytes(*e)).collect::<Vec<_>>()) })
        }
        Request::Forced { nullifier, roll, key, ballot, .. } => json!({
            "kind": "forced", "nullifier": nullifier_hex(*nullifier), "roll": digest_hex(*roll),
            "key": digest_hex(*key), "ballot": hex(&ballot_bytes(ballot)),
        }),
        Request::Close { .. } => json!({ "kind": "close" }),
    };
    v["op"] = json!("request");
    v["index"] = json!(index);
    v["election"] = json!(r.election());
    v
}

fn ballot(e: &(Entry, VoterProof)) -> Value {
    json!({ "op": "ballot", "ballot": hex(&ballot_bytes(&e.0.ballot)), "proof": hex(&e.1.to_bytes()) })
}

#[test]
fn nothing_is_lost_and_nobody_votes_twice() {
    let d = domain(PLACE.0, PLACE.1, PLACE.2);
    let mut e = Sample::new(1, d, 3, 5, &[3, 2]);
    let made: Vec<_> = (0..4).map(|i| e.ballot(&voter(), i, &[i % 3, i % 2]).unwrap()).collect();
    let (data, other) = (dir("one"), dir("two"));
    let ask = |s: &Service, v: Value| s.handle(&v);
    let s = open(&data);
    ask(&s, request(0, &e.create())).unwrap();
    // A ballot before the roll is there, then after.
    assert!(ask(&s, ballot(&made[0])).unwrap_err().to_string().contains("another roll"));
    assert!(ask(&s, request(2, &e.pages()[0])).is_err(), "a request is missing");
    ask(&s, request(1, &e.pages()[0])).unwrap();
    ask(&s, request(1, &e.pages()[0])).unwrap();
    assert!(ask(&s, request(1, &Request::Close { election: 3 })).is_err(), "known to be another one");
    let taken = ask(&s, ballot(&made[0])).unwrap();
    assert_eq!(taken["nullifier"], nullifier_hex(made[0].0.nullifier));
    assert!(ask(&s, ballot(&made[0])).unwrap_err().to_string().contains("has voted"));

    // Altered in any way: refused.
    let mut wrong = ballot(&made[1]);
    wrong["ballot"] = ballot(&made[2])["ballot"].clone();
    assert!(ask(&s, wrong).unwrap_err().to_string().contains("another ballot"));
    let mut bytes = made[1].1.to_bytes();
    let middle = bytes.len() / 2;
    bytes[middle] ^= 1;
    for bad in [hex(&bytes), hex(&bytes[..1000]), "0xzz".into(), "".into()] {
        let mut wrong = ballot(&made[1]);
        wrong["proof"] = json!(bad);
        assert!(ask(&s, wrong).is_err());
    }
    let elsewhere = Sample::new(1, domain(1, PLACE.1, 7), 3, 5, &[3, 2]).ballot(&voter(), 1, &[0, 0]).unwrap();
    assert!(ask(&s, ballot(&elsewhere)).unwrap_err().to_string().contains("another L2"));

    // Too early for the ballot: the batch has the requests only.
    let b = ask(&s, json!({ "op": "seal", "time": 900 })).unwrap();
    assert_eq!((b["batch"]["requests"].as_u64(), b["batch"]["ballots"].as_u64()), (Some(2), Some(0)));
    // The process ends; the ballot is still there.
    drop(s);
    let s = open(&data);
    assert_eq!(ask(&s, json!({ "op": "status" })).unwrap()["waiting"], 1);
    ask(&s, ballot(&made[1])).unwrap();
    let find = |s: &Service, i: usize| ask(s, json!({ "op": "find", "election": 3, "nullifier": nullifier_hex(made[i].0.nullifier) })).unwrap();
    assert_eq!(find(&s, 1)["found"], "waiting");
    let b = ask(&s, json!({ "op": "seal", "time": 1500 })).unwrap()["batch"].clone();
    assert_eq!(b["ballots"], 2);
    assert_eq!(find(&s, 1), json!({ "found": "counted", "batch": 2, "forced": false }));
    assert_eq!(find(&s, 2)["found"], Value::Null);
    assert!(ask(&s, ballot(&made[1])).unwrap_err().to_string().contains("has voted"));
    assert_eq!(ask(&s, json!({ "op": "seal", "time": 1500 })).unwrap()["batch"], Value::Null);

    // L1 does not take batch 2: its ballots wait again, and the same batch comes out later.
    ask(&s, json!({ "op": "unseal", "number": 2 })).unwrap();
    assert_eq!(find(&s, 1)["found"], "waiting");
    let again = ask(&s, json!({ "op": "seal", "time": 1500 })).unwrap()["batch"].clone();
    assert_eq!(again, b);

    // The end comes while a ballot waits and a voter goes past the operator.
    ask(&s, ballot(&made[2])).unwrap();
    ask(&s, ballot(&made[3])).unwrap();
    ask(&s, request(2, &e.forced(&made[3].0))).unwrap();
    ask(&s, request(3, &Request::Close { election: 3 })).unwrap();
    let last = ask(&s, json!({ "op": "seal", "time": 1999 })).unwrap();
    // The forced one counts, its twin is dropped, and the end waits for the other ballot.
    assert_eq!((last["batch"]["requests"].as_u64(), last["batch"]["ballots"].as_u64()), (Some(1), Some(1)));
    assert_eq!(last["dropped"][0]["nullifier"], nullifier_hex(made[3].0.nullifier));
    let end = ask(&s, json!({ "op": "seal", "time": 2100 })).unwrap();
    assert_eq!((end["batch"]["requests"].as_u64(), end["batch"]["ballots"].as_u64()), (Some(1), Some(0)));
    let election = ask(&s, json!({ "op": "election", "election": 3 })).unwrap();
    assert_eq!((election["ballots"].as_u64(), election["closed"].as_bool()), (Some(4), Some(true)));
    assert_eq!(find(&s, 3), json!({ "found": "counted", "batch": null, "forced": true }));

    // Somebody who has only what L1 has comes to the same state.
    let t = open(&other);
    for (i, r) in [e.create(), e.pages().remove(0), e.forced(&made[3].0), Request::Close { election: 3 }].iter().enumerate() {
        ask(&t, request(i, r)).unwrap();
    }
    let batches = [900u32, 1500, 1999, 2100].iter().zip(std::fs::read_to_string(data.join("batches")).unwrap().lines().map(|l| serde_json::from_str::<Value>(l).unwrap()).collect::<Vec<_>>());
    for (time, b) in batches.clone().map(|(t, b)| (*t, b)) {
        let got = ask(&t, json!({ "op": "import", "time": time, "requests": b["requests"], "records": b["records"] })).unwrap();
        assert_eq!(got["batch"]["commitment"], b["commitment"]);
    }
    let status = |s: &Service| ask(s, json!({ "op": "status" })).unwrap();
    assert_eq!(status(&t)["state"], status(&s)["state"]);

    // Once L1 has accepted the batches no ballot is left on this machine.
    ask(&s, json!({ "op": "settled", "number": 4 })).unwrap();
    assert_eq!(std::fs::read_dir(data.join("ballots")).unwrap().count(), 0);
    assert!(ask(&s, json!({ "op": "unseal", "number": 4 })).is_err());
    let before = status(&s);
    drop(s);
    let s = open(&data);
    assert_eq!(status(&s), before);
    assert_eq!(find(&s, 0)["found"], "counted");
    let _ = (std::fs::remove_dir_all(&data), std::fs::remove_dir_all(&other));
}
