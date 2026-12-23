//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! zkv_prover --chain-id 11155111 --rollup 0x… [--state-log file] [--shape 4,8,4] [--test-helpers]
//!
//! The operator's prover service (see `service.rs` for the protocol): JSON requests on stdin,
//! one per line; JSON responses on stdout, one per line, after a first `{"ready": true, …}`.
//! Logs go to stderr.

use std::io::{BufRead, Write};
use std::path::PathBuf;

use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use zk_voting_prover::pipeline::Shape;
use zk_voting_prover::service::{hex_decode, Service};

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let arg = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let chain_id: u32 = arg("--chain-id").ok_or_else(|| anyhow!("--chain-id is required"))?.parse()?;
    let rollup: [u8; 20] = hex_decode(&arg("--rollup").ok_or_else(|| anyhow!("--rollup is required"))?)?
        .try_into()
        .map_err(|_| anyhow!("--rollup is a 20-byte address"))?;
    let shape = match arg("--shape") {
        Some(s) => {
            let v: Vec<usize> = s.split(',').map(|x| x.parse()).collect::<Result<_, _>>()?;
            Shape { priority_slots: v[0], ballot_slots: v[1], ballot_chunks: v[2] }
        }
        None => Shape::DEFAULT,
    };
    let log = |m: &str| eprintln!("[zkv_prover] {m}");
    let mut service = Service::new(shape, chain_id, rollup, arg("--state-log").map(PathBuf::from), &log)?;
    service.test_helpers = args.iter().any(|a| a == "--test-helpers");

    let stdout = std::io::stdout();
    let mut out = stdout.lock();
    writeln!(out, "{}", json!({ "ready": true, "shape": shape }))?;
    out.flush()?;
    for line in std::io::stdin().lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let response = match serde_json::from_str::<Value>(&line) {
            Ok(req) => {
                let id = req.get("id").cloned().unwrap_or(Value::Null);
                match service.handle(&req, &log) {
                    Ok(Value::Object(mut m)) => {
                        m.insert("id".into(), id);
                        m.insert("ok".into(), Value::Bool(true));
                        Value::Object(m)
                    }
                    Ok(other) => json!({ "id": id, "ok": true, "result": other }),
                    Err(e) => json!({ "id": id, "ok": false, "error": format!("{e:#}") }),
                }
            }
            Err(e) => json!({ "id": null, "ok": false, "error": format!("bad JSON: {e}") }),
        };
        writeln!(out, "{response}")?;
        out.flush()?;
    }
    Ok(())
}
