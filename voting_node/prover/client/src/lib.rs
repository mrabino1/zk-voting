//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! What voters and guardians run on their own devices, as WebAssembly: in a browser, or with
//! Node for guardians who prefer a terminal. Secrets are made here and stay here; what leaves
//! the device is in the results of these functions.
//!
//! The door to JavaScript (`packages/ballot/wasm.js`) is small enough to read: `call` takes a
//! function's name, JSON and bytes, and gives JSON, `{"ok": ...}` or `{"error": "..."}`; `rows`
//! and `hash` move the numbers that several workers hash. Values are hex as in `wire.rs`.

use std::cell::RefCell;

use anyhow::{anyhow, bail, ensure, Result};
use num::BigUint;
use plonky2::field::types::Field;
use serde_json::{json, Value};
use sha2::{Digest as _, Sha256};
use zk_voting_prover::config::{Digest, VoterConfig, F};
use zk_voting_prover::ecgfp5::{scalar_from_bytes, Point};
use zk_voting_prover::fast::hash::{assemble, merkle_tree, part};
use zk_voting_prover::fast::prove::{Proving, Rows, Tree as HashTree};
use zk_voting_prover::forced::ballot_bytes;
use zk_voting_prover::guardian::{ceremony_digest, Dealing, DecryptionShare, Keys};
use zk_voting_prover::state::{digest_bytes, domain, page_root, page_siblings, Evidence, Status, Tree, PAGE, PAGE_DEPTH};
use zk_voting_prover::voter::*;
use zk_voting_prover::wire::*;

// ------------------------------------------------------------------ the door

thread_local! {
    /// What the last call gave. JavaScript copies it before the next one.
    static OUT: RefCell<Vec<u64>> = const { RefCell::new(vec![]) };
    static MAKER: RefCell<Maker> = const { RefCell::new(Maker::Nothing) };
}

fn give(bytes: &[u8]) -> usize {
    let mut words = vec![0u64; bytes.len().div_ceil(8)];
    for (w, c) in words.iter_mut().zip(bytes.chunks(8)) {
        let mut b = [0u8; 8];
        b[..c.len()].copy_from_slice(c);
        *w = u64::from_le_bytes(b);
    }
    OUT.with(|o| *o.borrow_mut() = words);
    bytes.len()
}

fn give_words(words: Vec<u64>) -> usize {
    let len = 8 * words.len();
    OUT.with(|o| *o.borrow_mut() = words);
    len
}

/// Where the last result is.
#[no_mangle]
pub extern "C" fn out() -> *const u64 {
    OUT.with(|o| o.borrow().as_ptr())
}

/// Room for `words` numbers of 64 bits, which the next call that is given it takes over.
#[no_mangle]
pub extern "C" fn room(words: usize) -> *mut u64 {
    Box::into_raw(vec![0u64; words].into_boxed_slice()) as *mut u64
}

/// # Safety
/// `at` is from `room(words)` and is not used again.
unsafe fn take(at: *mut u64, words: usize) -> Box<[u64]> {
    Box::from_raw(std::ptr::slice_from_raw_parts_mut(at, words))
}

/// # Safety
/// As `take`; `len` bytes of it are filled.
unsafe fn take_bytes(at: *mut u64, len: usize) -> Vec<u8> {
    let mut b: Vec<u8> = take(at, len.div_ceil(8)).iter().flat_map(|w| w.to_le_bytes()).collect();
    b.truncate(len);
    b
}

/// Runs the function called `name` on `input` (JSON) and `data`. Gives the length of its JSON.
///
/// # Safety
/// The three places are from `room`, for the lengths given here.
#[no_mangle]
pub unsafe extern "C" fn call(name: *mut u64, name_len: usize, input: *mut u64, input_len: usize, data: *mut u64, data_len: usize) -> usize {
    std::panic::set_hook(Box::new(|p| {
        give(json!({ "error": format!("{p}") }).to_string().as_bytes());
    }));
    let (name, input, data) = (take_bytes(name, name_len), take_bytes(input, input_len), take_bytes(data, data_len));
    let answer = String::from_utf8(name).map_err(Into::into).and_then(|n| {
        let v: Value = serde_json::from_slice(&input)?;
        run(&n, &v, &data)
    });
    let answer = match answer {
        Ok(v) => json!({ "ok": v }),
        Err(e) => json!({ "error": format!("{e:#}") }),
    };
    give(answer.to_string().as_bytes())
}

/// Part `i` of the rows that are to be hashed now.
#[no_mangle]
pub extern "C" fn rows(i: usize) -> usize {
    MAKER.with(|m| {
        let m = m.borrow();
        let leaves = &m.rows().expect("nothing to hash").leaves;
        let size = leaves.len() / PARTS;
        give_words(leaves[i * size..(i + 1) * size].iter().flat_map(|l| l.iter().map(|x| x.0)).collect())
    })
}

/// Hashes such a part: `width` numbers a row.
///
/// # Safety
/// `at` is from `room(words)`.
#[no_mangle]
pub unsafe extern "C" fn hash(at: *mut u64, words: usize, width: usize) -> usize {
    let rows: Vec<F> = take(at, words).iter().map(|x| F::from_noncanonical_u64(*x)).collect();
    let (mut digests, root) = part(&rows, width);
    digests.push(root);
    give_words(digests.iter().flat_map(|d| d.elements.map(|x| x.0)).collect())
}

fn run(name: &str, v: &Value, data: &[u8]) -> Result<Value> {
    match name {
        "newVoter" => new_voter(),
        "voterFromSeed" => voter_from_seed(v),
        "rollRoot" => roll_root(data),
        "build" => step(|_| Ok(Maker::Building(Box::new(VoterCircuit::start_build())))),
        "ballot" => step(|m| start_ballot(m, v, data)),
        "hashed" => hashed(data),
        "hashHere" => finish_step(|leaves| Ok(merkle_tree(leaves, PARTS.ilog2() as usize))),
        "guardianNew" => guardian_new(),
        "guardianDeal" => guardian_deal(v),
        "guardianKeys" => guardian_keys(v),
        "guardianOpen" => guardian_open(v),
        _ => bail!("there is no function {name}"),
    }
}

// ------------------------------------------------------------------ voters

fn secret_json(elements: [F; 4]) -> Value {
    json!({ "secret": digest_hex(Digest { elements }), "entry": digest_hex(identity(elements)) })
}

/// 128 bits to an element: as good as uniform below the modulus.
fn element(b: &[u8]) -> F {
    F::from_noncanonical_u128(u128::from_be_bytes(b[..16].try_into().unwrap()))
}

/// A voter's secret and the entry for the roll that belongs to it. The secret decides who can
/// vote with this entry: it must not leave the device, and a voter without it cannot vote.
fn new_voter() -> Result<Value> {
    Ok(secret_json(std::array::from_fn(|_| {
        let mut b = [0u8; 16];
        random_bytes(&mut b);
        element(&b)
    })))
}

/// `{seed, context}`: the same from 32 secret bytes that the device keeps anyway, such as what
/// a passkey derives. Another context gives entries that nobody can match with these.
fn voter_from_seed(v: &Value) -> Result<Value> {
    let seed = bytes::<32>(v, "seed")?;
    let context = text(v, "context")?;
    Ok(secret_json(std::array::from_fn(|i| {
        let h = Sha256::new().chain_update(b"zk-voting v2 voter").chain_update([i as u8]).chain_update(seed);
        element(&h.chain_update(context).finalize())
    })))
}

/// Where an entry is in a roll: its index, its path and the root.
fn place(roll: &[u8], entry: Digest) -> Result<(u32, Vec<Digest>, Digest)> {
    ensure!(!roll.is_empty() && roll.len() % 32 == 0, "the roll is not a list of entries");
    let mine = digest_bytes(entry);
    let index = roll.chunks(32).position(|e| e == mine).ok_or_else(|| anyhow!("this device's entry is not on the roll"))?;
    let mut pages = Tree::new(ROLL_DEPTH - PAGE_DEPTH, PAGE_DEPTH);
    let mut siblings = vec![];
    for (i, page) in roll.chunks(32 * PAGE).enumerate() {
        let entries: Vec<Digest> =
            elements(page)?.chunks(4).map(|e| Digest { elements: e.try_into().unwrap() }).collect();
        pages.set(i as u64, page_root(&entries));
        if i == index / PAGE {
            siblings = page_siblings(&entries, index % PAGE);
        }
    }
    siblings.extend(pages.siblings((index / PAGE) as u64));
    Ok((index as u32, siblings, pages.root()))
}

/// The root of a roll, to compare with the one on L1.
fn roll_root(roll: &[u8]) -> Result<Value> {
    ensure!(roll.len() >= 32, "an empty roll");
    let first = Digest { elements: elements(&roll[..32])?.try_into().unwrap() };
    Ok(json!({ "roll": digest_hex(place(roll, first)?.2) }))
}

/// Parts that a table's rows are hashed in: one for each entry of the tree's cap.
const PARTS: usize = 16;

/// Making ballots: first the circuit, which every ballot after it uses again, then ballots.
/// Each step ends with a table to hash. That is most of the work, and may be spread over
/// workers: `rows(i)` here, `hash` there, and all results back with `hashed`.
enum Maker {
    Nothing,
    Building(Box<VoterCircuitBuilding>),
    /// Never freed: the page needs it as long as it lives.
    Ready(&'static VoterCircuit),
    Proving(&'static VoterCircuit, Box<Proving<'static, VoterConfig>>, Box<Ballot>),
}

impl Maker {
    fn rows(&self) -> Option<&Rows> {
        match self {
            Self::Building(b) => Some(b.building.rows()),
            Self::Proving(_, p, _) => Some(p.rows()),
            _ => None,
        }
    }

    /// `{parts, width}`: what to hash now, if anything.
    fn work(&self) -> Value {
        match self.rows() {
            Some(r) => json!({ "parts": PARTS, "width": r.leaves[0].len() }),
            None => json!({ "parts": 0 }),
        }
    }
}

fn step(f: impl FnOnce(Maker) -> Result<Maker>) -> Result<Value> {
    MAKER.with(|m| {
        let mut m = m.borrow_mut();
        // A circuit stays when something is wrong with one ballot.
        let kept = match &*m {
            Maker::Ready(c) | Maker::Proving(c, ..) => Maker::Ready(c),
            _ => Maker::Nothing,
        };
        let next = f(std::mem::replace(&mut *m, kept))?;
        *m = next;
        Ok(m.work())
    })
}

/// `evidence`, checked against `state`: the 32 bytes that this device has read from L1 itself.
fn election(v: &Value) -> Result<Evidence> {
    let e = parse_evidence(v.get("evidence").ok_or_else(|| anyhow!("evidence is missing"))?)?;
    ensure!(e.id == small(v, "election")?, "evidence of another election");
    ensure!(e.state() == digest(v, "state")?, "this election is not what L1 has: somebody has altered it");
    Ok(e)
}

/// `{chainId, rollup, l2Id, election, jointKey, questionSizes, secret, choices, state, evidence}`
/// and the whole roll, 32 bytes an entry.
///
/// A ballot for a key of somebody's own could be read by them, and a ballot for a roll made for
/// one voter would say whose it is. So the device believes nobody here: key and roll must be
/// the ones in the state that L1 has. It looks its own place on the roll up; to ask a server
/// for it would tell who is about to vote.
fn start_ballot(m: Maker, v: &Value, roll: &[u8]) -> Result<Maker> {
    let (Maker::Ready(circuit) | Maker::Proving(circuit, ..)) = m else { bail!("the circuit is not built yet") };
    let list = |name: &str| -> Result<Vec<usize>> {
        let list = v.get(name).and_then(Value::as_array).ok_or_else(|| anyhow!("{name} is not a list"))?;
        list.iter().map(|n| n.as_u64().map(|n| n as usize).ok_or_else(|| anyhow!("{name}: not a number"))).collect()
    };
    let real = election(v)?.election;
    ensure!(real.status == Status::Open, "the election is over");
    let (joint_key, question_sizes) = (parse_point(text(v, "jointKey")?)?, list("questionSizes")?);
    let (options, starts) = layout(&question_sizes)?;
    ensure!(real.key == election_key(joint_key, options, starts), "the key or the questions are not those on L1");
    let secret = digest(v, "secret")?.elements;
    let (roll_index, roll_siblings, root) = place(roll, identity(secret))?;
    ensure!(real.roll == root, "the roll is not the one on L1");
    let what = Vote {
        domain: domain(number(v, "chainId")?, bytes(v, "rollup")?, small(v, "l2Id")?),
        election_id: small(v, "election")?,
        roll: root,
        joint_key,
        question_sizes,
        choices: list("choices")?,
        randomness: std::array::from_fn::<_, CIPHERTEXTS, _>(|_| random_scalar()),
    };
    let (ballot, proving) = circuit.start(&VoterSecret { secret, roll_index, roll_siblings }, &what)?;
    Ok(Maker::Proving(circuit, Box::new(proving), Box::new(ballot)))
}

/// The results of `hash` for all parts, one after another.
fn hashed(data: &[u8]) -> Result<Value> {
    ensure!(data.len() % (32 * PARTS) == 0 && !data.is_empty(), "not the hashes of {PARTS} parts");
    let words: Vec<F> = data.chunks(8).map(|c| F::from_noncanonical_u64(u64::from_le_bytes(c.try_into().unwrap()))).collect();
    let digests: Vec<Digest> = words.chunks(4).map(|e| Digest { elements: e.try_into().unwrap() }).collect();
    finish_step(|leaves| {
        let size = digests.len() / PARTS;
        ensure!(size == 2 * (leaves.len() / PARTS) - 1, "hashes of other rows");
        Ok(assemble(leaves, digests.chunks(size).map(|p| (p[..size - 1].to_vec(), p[size - 1])).collect()))
    })
}

/// Goes on with the hashed table. The last step of a ballot gives
/// `{ballot, proof, election, nullifier}`: what goes to the operator, or to L1.
fn finish_step(hash: impl FnOnce(Vec<Vec<F>>) -> Result<HashTree>) -> Result<Value> {
    let mut made = None;
    // A tree of the wrong size cannot be given back as an error from inside the prover.
    let mut wrong = None;
    let hash = |leaves: Vec<Vec<F>>| {
        let cap = PARTS.ilog2() as usize;
        let copy = leaves.first().cloned();
        hash(leaves).unwrap_or_else(|e| {
            wrong = Some(e);
            HashTree::new(vec![copy.unwrap_or_default(); PARTS], cap)
        })
    };
    let work = step(|m| match m {
        Maker::Building(b) => Ok(Maker::Ready(Box::leak(Box::new(b.finish(hash))))),
        Maker::Proving(circuit, mut proving, ballot) => match proving.go_on(hash)? {
            None => Ok(Maker::Proving(circuit, proving, ballot)),
            Some(proof) => {
                // So that a fault on this device shows here, not as a refusal later.
                circuit.data.verify(proof.clone())?;
                let claim = VoterClaim::of(&proof.public_inputs);
                made = Some(json!({
                    "ballot": hex(&ballot_bytes(&ballot)),
                    "proof": hex(&proof.to_bytes()),
                    "election": claim.election_id,
                    "nullifier": nullifier_hex(claim.nullifier),
                }));
                Ok(Maker::Ready(circuit))
            }
        },
        _ => bail!("there was nothing to hash"),
    });
    if let Some(e) = wrong {
        return Err(e);
    }
    Ok(match made {
        Some(ballot) => json!({ "parts": 0, "ballot": ballot }),
        None => work?,
    })
}

// ------------------------------------------------------------------ guardians

fn random_bytes(out: &mut [u8]) {
    getrandom::getrandom(out).expect("this device gives no randomness");
}

fn random_scalar() -> BigUint {
    let mut b = [0u8; 48];
    random_bytes(&mut b);
    scalar_from_bytes(&b)
}

/// A guardian's key pair for receiving values in a ceremony. The secret stays here.
fn guardian_new() -> Result<Value> {
    let s = random_scalar();
    Ok(json!({ "receive": scalar_hex(&s), "receiver": point_hex(Point::generator().mul(&s)) }))
}

/// `{ceremony, from, threshold, receivers}`: this guardian's dealing, for everybody to see.
fn guardian_deal(v: &Value) -> Result<Value> {
    let to = points(v, "receivers")?;
    let (from, threshold) = (number(v, "from")? as usize, number(v, "threshold")? as usize);
    Ok(dealing_json(&Dealing::new(&bytes(v, "ceremony")?, from, threshold, &to, &mut random_bytes)?))
}

/// `{ceremony, threshold, dealings}`: checks all dealings and gives the election's keys. With
/// `me` and `receive` also this guardian's own share, after checking every value they were
/// sent. A guardian signs the election only after this.
fn guardian_keys(v: &Value) -> Result<Value> {
    let ceremony = bytes(v, "ceremony")?;
    let list = v.get("dealings").and_then(Value::as_array).ok_or_else(|| anyhow!("dealings are missing"))?;
    let dealings: Vec<Dealing> = list.iter().map(parse_dealing).collect::<Result<_>>()?;
    let keys = Keys::from_dealings(&ceremony, number(v, "threshold")? as usize, &dealings)?;
    let threshold = number(v, "threshold")? as usize;
    let mut out = json!({ "keys": keys_json(&keys), "digest": hex(&ceremony_digest(&ceremony, threshold, &dealings)) });
    if v.get("receive").is_some() {
        let me = number(v, "me")? as usize;
        ensure!((1..=dealings.len()).contains(&me), "there is no guardian {me}");
        let share = keys.my_share(&ceremony, &dealings, me, &parse_scalar(text(v, "receive")?)?)?;
        out["share"] = json!(scalar_hex(&share));
    }
    Ok(out)
}

/// `{me, share, election, leastBallots, state, evidence}`: this guardian's part in opening a
/// result. `state` and `leastBallots` are from L1, read by this device. Whatever others say,
/// it opens only the sums of an election that is closed there, with enough ballots: the sums of
/// a few ballots, or of one, would show how people voted.
fn guardian_open(v: &Value) -> Result<Value> {
    let real = election(v)?.election;
    ensure!(real.status == Status::Closed, "the election is not over");
    let least = small(v, "leastBallots")?;
    ensure!(real.ballots >= least, "{} ballots are fewer than the {least} that must be there to open them", real.ballots);
    let share = parse_scalar(text(v, "share")?)?;
    let part = DecryptionShare::new(number(v, "me")? as usize, &share, &real.sums, &mut random_bytes);
    Ok(json!({ "ballots": real.ballots, "share": share_json(&part) }))
}
