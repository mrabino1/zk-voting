//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! zkv_prover serve --chain-id 1 --rollup 0x... --l2-id 7 --data DIR
//!                  [--workers "zkv_prover worker; ssh prover-2 zkv_prover worker"]
//!                  [--join SOCKET] [--batch-ballots 5100] [--no-proofs]
//!     The operator's service (`service.rs`): lines of JSON on stdin and stdout. Without
//!     --workers it starts one worker on this machine; `--workers none`: none. --join: more
//!     workers may come while it runs, each as a connection to this Unix socket.
//!
//! zkv_prover worker
//!     Proves what it is given on stdin (`pipeline.rs`). Keeps nothing.
//!
//! Logs go to stderr. Neither ever sees who a voter is or what they chose.

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixListener;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};

use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use zk_voting_prover::pipeline::{work, Circuits, Door, Line, Pool};
use zk_voting_prover::service::{Options, Service};
use zk_voting_prover::voter::VoterCircuit;
use zk_voting_prover::wire::unhex;

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("serve") => serve(&args[1..]),
        Some("worker") => {
            let circuits = Circuits::build()?;
            eprintln!("[zkv_prover] worker ready");
            work(&circuits, std::io::stdin().lock(), std::io::stdout().lock())
        }
        _ => bail!("zkv_prover serve | worker"),
    }
}

fn answer(service: &Service, line: &str) -> Value {
    let request: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => return json!({ "id": null, "ok": false, "error": format!("not JSON: {e}") }),
    };
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    let handled = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| service.handle(&request)));
    match handled.unwrap_or_else(|_| Err(anyhow!("this request failed"))) {
        Ok(mut v) => {
            v["id"] = id;
            v["ok"] = json!(true);
            v
        }
        Err(e) => json!({ "id": id, "ok": false, "error": format!("{e:#}") }),
    }
}

/// Workers on other machines. The operator (`l2/rollup/v2/machines.mjs`) knows who may; for each it
/// opens a connection here.
fn let_in(socket: &str, door: Door) -> Result<()> {
    let _ = std::fs::remove_file(socket);
    let listener = UnixListener::bind(socket).with_context(|| format!("--join {socket}"))?;
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            if let Ok(input) = stream.try_clone() {
                door.enter(Box::new(Line { input, output: BufReader::new(stream) }));
            }
        }
    });
    Ok(())
}

fn serve(args: &[String]) -> Result<()> {
    let arg = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let need = |name: &str| arg(name).ok_or_else(|| anyhow!("{name} is required"));
    let options = Options {
        chain_id: need("--chain-id")?.parse()?,
        rollup: unhex(&need("--rollup")?)?.try_into().map_err(|_| anyhow!("--rollup is a 20-byte address"))?,
        l2_id: need("--l2-id")?.parse()?,
        dir: need("--data")?.into(),
        batch_ballots: arg("--batch-ballots").map_or(Ok(5_100), |v| v.parse())?,
    };
    let pool = if args.iter().any(|a| a == "--no-proofs") {
        None
    } else {
        let commands: Vec<String> = match arg("--workers") {
            Some(none) if none.trim() == "none" => vec![],
            Some(list) => list.split(';').map(|c| c.trim().to_string()).filter(|c| !c.is_empty()).collect(),
            None => vec![format!("'{}' worker", std::env::current_exe()?.display())],
        };
        Some(Pool::processes(commands))
    };
    if let (Some(socket), Some(pool)) = (arg("--join"), &pool) {
        let_in(&socket, pool.door())?;
    }
    let out = Arc::new(Mutex::new(std::io::stdout()));
    let say = move |v: Value| {
        let mut out = out.lock().unwrap_or_else(|e| e.into_inner());
        let _ = writeln!(out, "{v}").and_then(|_| out.flush());
    };
    let service = Service::open(options, Arc::new(VoterCircuit::build()), pool, Arc::new(say.clone()))?;
    say(json!({ "ready": true }));

    // Ballots are checked side by side, everything else is done in the order it comes.
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    let (tx, rx) = channel::<String>();
    let rx = Arc::new(Mutex::new(rx));
    let start = |rx: Arc<Mutex<std::sync::mpsc::Receiver<String>>>, say: Arc<dyn Fn(Value) + Send + Sync>| {
        let service = service.clone();
        std::thread::spawn(move || loop {
            let line = rx.lock().unwrap_or_else(|e| e.into_inner()).recv();
            match line {
                Ok(line) => say(answer(&service, &line)),
                Err(_) => return,
            }
        })
    };
    for _ in 0..cores {
        start(rx.clone(), Arc::new(say.clone()));
    }
    let slow = |tx: &Sender<String>, line: String| tx.send(line).map_err(|_| anyhow!("no checker is left"));
    for line in std::io::stdin().lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let op = serde_json::from_str::<Value>(&line).ok().and_then(|v| v.get("op").and_then(Value::as_str).map(String::from));
        match op.as_deref() {
            Some("ballot") => slow(&tx, line)?,
            Some("open" | "force") => {
                let (service, say) = (service.clone(), say.clone());
                std::thread::spawn(move || say(answer(&service, &line)));
            }
            _ => say(answer(&service, &line)),
        }
    }
    Ok(())
}
