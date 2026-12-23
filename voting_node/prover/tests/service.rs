//! NOT FOR PROFIT - civic public good, not a commercial product.
//! The operator's service: what it takes, what it refuses, and that nothing gets lost.

use std::os::unix::fs::MetadataExt;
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
    let early = |time: u32| [ballot(&made[1]), json!({ "time": time })].into_iter().fold(json!({}), |mut all, part| {
        all.as_object_mut().unwrap().extend(part.as_object().unwrap().clone());
        all
    });
    assert!(ask(&s, early(999)).unwrap_err().to_string().contains("not started"));
    assert!(ask(&s, early(2000)).unwrap_err().to_string().contains("is over"));
    ask(&s, early(1000)).unwrap();
    let find = |s: &Service, i: usize| ask(s, json!({ "op": "find", "election": 3, "nullifier": nullifier_hex(made[i].0.nullifier) })).unwrap();
    assert_eq!(find(&s, 1)["found"], "waiting");
    // Two ballots wait for a third, unless it is the last second (1999).
    let alone = |time: u32| ask(&s, json!({ "op": "seal", "time": time, "atLeast": 3 })).unwrap()["batch"].clone();
    assert_eq!(alone(1998), Value::Null);
    assert_eq!(alone(1999)["ballots"], 2);
    ask(&s, json!({ "op": "unseal", "number": 2 })).unwrap();
    let b = ask(&s, json!({ "op": "seal", "time": 1500, "atLeast": 2 })).unwrap()["batch"].clone();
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

    // When L1 takes nothing but requests any more, ballots stay behind.
    let none = ask(&s, json!({ "op": "seal", "time": 1500, "requestsOnly": true })).unwrap();
    assert_eq!(none["batch"], Value::Null);

    // The end comes while a ballot waits and a voter goes past the operator.
    ask(&s, ballot(&made[2])).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(1100));
    ask(&s, ballot(&made[3])).unwrap();
    // The disk does not say which of the two came first.
    let file = |i: usize| data.join("ballots").join(format!("3-{:016x}", made[i].0.nullifier));
    let made_at = |i: usize| std::fs::metadata(file(i)).unwrap().ctime();
    let content = std::fs::read(file(2)).unwrap();
    assert_ne!(made_at(2), made_at(3));
    ask(&s, json!({ "op": "blur" })).unwrap();
    assert!((made_at(2) - made_at(3)).abs() <= 1);
    assert_eq!(std::fs::read(file(2)).unwrap(), content);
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

    // Who has voted, the same for whoever asks.
    let voted = |s: &Service, number: u64| ask(s, json!({ "op": "nullifiers", "election": 3, "number": number })).unwrap()["nullifiers"].clone();
    let mut all: Vec<u64> = made.iter().map(|m| m.0.nullifier).collect();
    all.sort();
    assert_eq!(voted(&s, 4), hex(&all.iter().flat_map(|n| n.to_be_bytes()).collect::<Vec<_>>()));
    assert_eq!(voted(&s, 1), "0x");
    assert_eq!(ask(&s, json!({ "op": "batch", "number": 4 })).unwrap(), end["batch"]);

    // Anybody with the state from L1 can check what the election is.
    let evidence = |s: &Service, number: u64| ask(s, json!({ "op": "evidence", "election": 3, "number": number }));
    let shown = evidence(&s, 4).unwrap();
    assert_eq!(shown["state"], end["batch"]["state"][1]);
    let read = parse_evidence(&shown["evidence"]).unwrap();
    assert_eq!((digest_hex(read.state()), read.election.ballots), (shown["state"].as_str().unwrap().to_string(), 4));
    assert_eq!(evidence(&s, 1).unwrap()["evidence"]["ballots"], 0);
    let mut other_roll = shown["evidence"].clone();
    other_roll["roll"] = shown["evidence"]["key"].clone();
    assert_ne!(parse_evidence(&other_roll).unwrap().state(), read.state());
    assert!(evidence(&s, 5).is_err());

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
    assert_eq!(evidence(&s, 4).unwrap(), shown);
    assert!(evidence(&s, 3).is_err(), "only from the last settled batch on");
    assert_eq!(find(&s, 0)["found"], "counted");
    let _ = (std::fs::remove_dir_all(&data), std::fs::remove_dir_all(&other));
}
