//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! How values look in the JSON that the service, the guardians' tool and the browser exchange:
//! everything is hex with 0x, as L1 has it. A point is x then u, 80 bytes; a scalar 40 bytes,
//! high byte first; a digest 32 bytes; an encrypted ballot 640 bytes.

use anyhow::{anyhow, bail, ensure, Context, Result};
use num::bigint::BigUint;
use plonky2::field::types::{Field, Field64, PrimeField64};
use serde_json::{json, Value};

use crate::config::{Digest, F};
use crate::ecgfp5::Point;
use crate::guardian::{Dealing, DecryptionShare, Keys};
use crate::sha::element_bytes;
use crate::state::{digest_bytes, Election, Evidence, Status, ELECTION_DEPTH};
use crate::voter::{Ballot, CIPHERTEXTS};

pub fn hex(b: &[u8]) -> String {
    let mut s = String::with_capacity(2 + 2 * b.len());
    s.push_str("0x");
    for x in b {
        s.push(char::from_digit((x >> 4) as u32, 16).unwrap());
        s.push(char::from_digit((x & 15) as u32, 16).unwrap());
    }
    s
}

pub fn unhex(s: &str) -> Result<Vec<u8>> {
    let s = s.strip_prefix("0x").unwrap_or(s).as_bytes();
    ensure!(s.len() % 2 == 0, "an odd number of hex digits");
    let digit = |c: u8| (c as char).to_digit(16).ok_or_else(|| anyhow!("not hex"));
    s.chunks(2).map(|p| Ok((digit(p[0])? * 16 + digit(p[1])?) as u8)).collect()
}

/// `v[name]`, for reading requests.
pub fn text<'a>(v: &'a Value, name: &str) -> Result<&'a str> {
    v.get(name).and_then(Value::as_str).ok_or_else(|| anyhow!("{name} is missing"))
}

pub fn number(v: &Value, name: &str) -> Result<u64> {
    v.get(name).and_then(Value::as_u64).ok_or_else(|| anyhow!("{name} is not a number"))
}

pub fn small(v: &Value, name: &str) -> Result<u32> {
    u32::try_from(number(v, name)?).map_err(|_| anyhow!("{name} is too large"))
}

pub fn bytes<const N: usize>(v: &Value, name: &str) -> Result<[u8; N]> {
    unhex(text(v, name)?).with_context(|| name.to_string())?.try_into().map_err(|_| anyhow!("{name} has not {N} bytes"))
}

/// Elements from 8 bytes each, which must be below p: one value has one form.
pub fn elements(b: &[u8]) -> Result<Vec<F>> {
    ensure!(b.len() % 8 == 0, "not a whole number of elements");
    b.chunks(8)
        .map(|c| {
            let v = u64::from_be_bytes(c.try_into().unwrap());
            ensure!(v < F::ORDER, "a number is not below the modulus");
            Ok(F::from_canonical_u64(v))
        })
        .collect()
}

pub fn digest(v: &Value, name: &str) -> Result<Digest> {
    let e = elements(&bytes::<32>(v, name)?).with_context(|| name.to_string())?;
    Ok(Digest { elements: e.try_into().unwrap() })
}

pub fn digest_hex(d: Digest) -> String {
    hex(&digest_bytes(d))
}

pub fn point_hex(p: Point) -> String {
    hex(&p.limbs().map(element_bytes).concat())
}

/// A point that is in the group.
pub fn parse_point(s: &str) -> Result<Point> {
    let b = unhex(s)?;
    ensure!(b.len() == 80, "a point has 80 bytes");
    let p = Point::from_limbs(&elements(&b)?);
    ensure!(p.in_group(), "not a point of the group");
    Ok(p)
}

pub fn scalar_hex(k: &BigUint) -> String {
    let b = k.to_bytes_be();
    hex(&[vec![0; 40 - b.len()], b].concat())
}

pub fn parse_scalar(s: &str) -> Result<BigUint> {
    let b = unhex(s)?;
    ensure!(b.len() == 40, "a scalar has 40 bytes");
    let k = BigUint::from_bytes_be(&b);
    ensure!(k < *crate::ecgfp5::order(), "a scalar is too large");
    Ok(k)
}

pub fn parse_ballot(b: &[u8]) -> Result<Ballot> {
    ensure!(b.len() == 160 * CIPHERTEXTS, "an encrypted ballot has {} bytes", 160 * CIPHERTEXTS);
    let e = elements(b)?;
    let p = |i: usize| Point::from_limbs(&e[10 * i..10 * i + 10]);
    Ok(std::array::from_fn(|j| (p(2 * j), p(2 * j + 1))))
}

fn list<'a>(v: &'a Value, name: &str) -> Result<&'a Vec<Value>> {
    v.get(name).and_then(Value::as_array).ok_or_else(|| anyhow!("{name} is not a list"))
}

pub fn points(v: &Value, name: &str) -> Result<Vec<Point>> {
    list(v, name)?.iter().map(|p| parse_point(p.as_str().unwrap_or(""))).collect::<Result<_>>().with_context(|| name.to_string())
}

fn point(v: &Value, name: &str) -> Result<Point> {
    parse_point(text(v, name)?).with_context(|| name.to_string())
}

pub fn dealing_json(d: &Dealing) -> Value {
    json!({
        "from": d.from,
        "commitments": d.commitments.iter().map(|p| point_hex(*p)).collect::<Vec<_>>(),
        "knows": { "r": point_hex(d.knows.0), "z": scalar_hex(&d.knows.1) },
        "values": d.values.iter().map(|(e, v)| json!({ "ephemeral": point_hex(*e), "sealed": hex(v) })).collect::<Vec<_>>(),
    })
}

pub fn parse_dealing(v: &Value) -> Result<Dealing> {
    let knows = v.get("knows").ok_or_else(|| anyhow!("knows is missing"))?;
    Ok(Dealing {
        from: number(v, "from")? as usize,
        commitments: points(v, "commitments")?,
        knows: (point(knows, "r")?, parse_scalar(text(knows, "z")?)?),
        values: list(v, "values")?.iter().map(|x| Ok((point(x, "ephemeral")?, bytes(x, "sealed")?))).collect::<Result<_>>()?,
    })
}

pub fn share_json(s: &DecryptionShare) -> Value {
    json!({
        "guardian": s.guardian,
        "key": point_hex(s.key),
        "parts": s.parts.iter().map(|p| point_hex(*p)).collect::<Vec<_>>(),
        "e": hex(&s.proof.0.map(element_bytes).concat()),
        "z": scalar_hex(&s.proof.1),
    })
}

pub fn parse_share(v: &Value) -> Result<DecryptionShare> {
    let e = elements(&bytes::<16>(v, "e")?)?;
    Ok(DecryptionShare {
        guardian: number(v, "guardian")? as usize,
        key: point(v, "key")?,
        parts: points(v, "parts")?.try_into().map_err(|_| anyhow!("{CIPHERTEXTS} parts are needed"))?,
        proof: ([e[0], e[1]], parse_scalar(text(v, "z")?)?),
    })
}

pub fn keys_json(k: &Keys) -> Value {
    json!({
        "threshold": k.threshold,
        "jointKey": point_hex(k.joint_key),
        "shares": k.shares.iter().map(|p| point_hex(*p)).collect::<Vec<_>>(),
    })
}

pub fn parse_keys(v: &Value) -> Result<Keys> {
    Ok(Keys { threshold: number(v, "threshold")? as usize, joint_key: point(v, "jointKey")?, shares: points(v, "shares")? })
}

pub fn evidence_json(e: &Evidence) -> Value {
    let x = &e.election;
    json!({
        "election": e.id,
        "status": x.status as u8,
        "start": x.start,
        "end": x.end,
        "ballots": x.ballots,
        "key": digest_hex(x.key),
        "roll": digest_hex(x.roll),
        "nullifiers": digest_hex(x.nullifiers),
        "sums": x.sums.iter().map(|s| json!([point_hex(s.0), point_hex(s.1)])).collect::<Vec<_>>(),
        "siblings": e.siblings.iter().map(|d| digest_hex(*d)).collect::<Vec<_>>(),
    })
}

pub fn parse_evidence(v: &Value) -> Result<Evidence> {
    let status = match number(v, "status")? {
        n if n == Status::Open as u64 => Status::Open,
        n if n == Status::Closed as u64 => Status::Closed,
        n => bail!("no such status: {n}"),
    };
    let point = |v: Option<&Value>| parse_point(v.and_then(Value::as_str).unwrap_or(""));
    let sums: Vec<(Point, Point)> =
        list(v, "sums")?.iter().map(|s| Ok((point(s.get(0))?, point(s.get(1))?))).collect::<Result<_>>()?;
    let read = |d: &Value| -> Result<Digest> {
        let b: [u8; 32] = unhex(d.as_str().unwrap_or(""))?.try_into().map_err(|_| anyhow!("siblings: not 32 bytes"))?;
        Ok(Digest { elements: elements(&b)?.try_into().unwrap() })
    };
    let siblings: Vec<Digest> = list(v, "siblings")?.iter().map(read).collect::<Result<_>>()?;
    ensure!(siblings.len() == ELECTION_DEPTH, "a path has {ELECTION_DEPTH} steps");
    let election = Election {
        status,
        start: small(v, "start")?,
        end: small(v, "end")?,
        ballots: small(v, "ballots")?,
        key: digest(v, "key")?,
        roll: digest(v, "roll")?,
        nullifiers: digest(v, "nullifiers")?,
        sums: sums.try_into().map_err(|_| anyhow!("{CIPHERTEXTS} sums are needed"))?,
    };
    Ok(Evidence { id: small(v, "election")?, election, siblings })
}

pub fn nullifier_hex(n: u64) -> String {
    hex(&n.to_be_bytes())
}

/// Reads a field element's canonical value.
pub fn canonical(e: F) -> u64 {
    e.to_canonical_u64()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_come_back() {
        let g = Point::generator();
        assert_eq!(parse_point(&point_hex(g)).unwrap(), g);
        assert_eq!(unhex(&hex(&[0, 1, 0xff])).unwrap(), [0, 1, 0xff]);
        let k = crate::ecgfp5::order() - 5u32;
        assert_eq!(parse_scalar(&scalar_hex(&k)).unwrap(), k);
        assert!(parse_scalar(&hex(&[0xff; 40])).is_err());
        for bad in ["0x0", "0xzz", "é"] {
            assert!(unhex(bad).is_err());
        }
        // Not in the group, and a number written another way.
        let mut p = g.limbs().map(element_bytes).concat();
        p[79] ^= 1;
        assert!(parse_point(&hex(&p)).is_err());
        assert!(elements(&F::ORDER.to_be_bytes()).is_err());
    }
}
