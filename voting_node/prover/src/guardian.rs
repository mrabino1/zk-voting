//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! The guardians: n people of whom any k can open the sums of an election, and fewer than k
//! learn nothing (Pedersen's key generation with Feldman's commitments, over ecGFp5).
//!
//! 1. `Dealing::new`: each guardian makes a random polynomial, publishes commitments to its
//!    coefficients with a proof that they know the first one, and sends each other guardian
//!    their value of it, encrypted.
//! 2. `Keys::from_dealings`: each guardian checks every value they got against the
//!    commitments, and adds them up to their own share. The sum of the first commitments is the
//!    election's joint key; nobody ever has its secret.
//! 3. Each guardian signs the election with their Ethereum key only after step 2 went well, and
//!    `ZkVotingRollupV2.createElection` needs all n signatures. So a key that some guardian
//!    could not check never gets a ballot. If somebody fails, the ceremony starts again.
//! 4. After the end, `DecryptionShare::new` opens a guardian's part of the sums, with a proof
//!    that it was made with the share from step 2. The part says nothing about single ballots.

use anyhow::{ensure, Result};
use num::bigint::BigUint;
use num::{BigInt, Integer, One, Signed, Zero};
use plonky2::field::types::{Field, PrimeField64};
use plonky2::plonk::config::Hasher;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};

use crate::config::{F, H};
use crate::ecgfp5::{order, scalar_from_bytes, Point};
use crate::gadgets::hash;
use crate::sha::element_bytes;
use crate::state::Sums;
use crate::voter::CIPHERTEXTS;

pub const MAX_GUARDIANS: usize = 16;
/// The tally circuit has room for this many shares.
pub const MAX_THRESHOLD: usize = 8;
pub const MIN_THRESHOLD: usize = 2;

/// Separate the hashes of different proofs.
pub mod purpose {
    pub const KNOWS_KEY: u64 = 0x7a6b762d706f6b;
    pub const SHARE: u64 = 0x7a6b762d736872;
}

fn integer(e: &[F]) -> BigUint {
    e.iter().rev().fold(BigUint::zero(), |n, e| (n << 64u32) + e.to_canonical_u64())
}

/// 48 fresh random bytes a scalar.
pub type Randomness<'a> = &'a mut dyn FnMut(&mut [u8]);

fn random_scalar(r: Randomness) -> BigUint {
    let mut bytes = [0u8; 48];
    r(&mut bytes);
    scalar_from_bytes(&bytes)
}

// ------------------------------------------------------------------ making the key

/// What one guardian publishes to the others.
#[derive(Clone, Debug, PartialEq)]
pub struct Dealing {
    pub from: usize,
    /// Commitments to the coefficients, the constant one first: k of them.
    pub commitments: Vec<Point>,
    /// A Schnorr proof (R, z) that the dealer knows the constant coefficient.
    pub knows: (Point, BigUint),
    /// For guardian j = 1..=n: (an ephemeral key, the encrypted value at j).
    pub values: Vec<(Point, [u8; 40])>,
}

/// Binds a ceremony to one election, so that nothing in it can be used for another.
pub type Ceremony = [u8; 32];

fn know_challenge(ceremony: &Ceremony, from: usize, key: Point, r: Point) -> BigUint {
    let mut v = vec![F::from_canonical_u64(purpose::KNOWS_KEY), F::from_canonical_usize(from)];
    v.extend(crate::sha::words(ceremony).into_iter().map(F::from_canonical_u32));
    v.extend(key.limbs());
    v.extend(r.limbs());
    integer(&hash(&v).elements[..2])
}

fn mask(ceremony: &Ceremony, shared: Point, ephemeral: Point, from: usize, to: usize) -> [u8; 40] {
    let mut out = [0u8; 40];
    for (i, chunk) in out.chunks_mut(32).enumerate() {
        let mut h = Sha256::new();
        h.update(b"zk-voting guardian value");
        h.update(ceremony);
        for p in [shared, ephemeral] {
            h.update(p.limbs().map(element_bytes).concat());
        }
        h.update([from as u8, to as u8, i as u8]);
        chunk.copy_from_slice(&h.finalize()[..chunk.len()]);
    }
    out
}

fn to_40(k: &BigUint) -> [u8; 40] {
    let mut v = k.to_bytes_le();
    v.resize(40, 0);
    v.try_into().unwrap()
}

fn xor(a: [u8; 40], b: [u8; 40]) -> [u8; 40] {
    std::array::from_fn(|i| a[i] ^ b[i])
}

/// Σ_t x^t C_t: what the committed polynomial gives at x, times G.
fn at(commitments: &[Point], x: usize) -> Point {
    commitments.iter().rev().fold(Point::NEUTRAL, |acc, c| acc.mul(&BigUint::from(x)).add(*c))
}

impl Dealing {
    /// `receivers`: the guardians' keys for receiving values, in order (guardian j is j - 1).
    pub fn new(ceremony: &Ceremony, from: usize, threshold: usize, receivers: &[Point], r: Randomness) -> Result<Self> {
        let n = receivers.len();
        ensure!((MIN_THRESHOLD..=MAX_THRESHOLD).contains(&threshold) && threshold <= n, "threshold {threshold} of {n}");
        ensure!(n <= MAX_GUARDIANS && (1..=n).contains(&from), "guardian {from} of {n}");
        let g = Point::generator();
        let polynomial: Vec<BigUint> = (0..threshold).map(|_| random_scalar(r)).collect();
        let commitments: Vec<Point> = polynomial.iter().map(|a| g.mul(a)).collect();
        let w = random_scalar(r);
        let big_r = g.mul(&w);
        let e = know_challenge(ceremony, from, commitments[0], big_r);
        let knows = (big_r, (w + e * &polynomial[0]) % order());
        let mut values = Vec::with_capacity(n);
        for (j, to) in receivers.iter().enumerate() {
            ensure!(to.in_group() && *to != Point::NEUTRAL, "guardian {} has no valid key", j + 1);
            let value = polynomial.iter().rev().fold(BigUint::zero(), |acc, a| (acc * (j + 1) + a) % order());
            let t = random_scalar(r);
            let ephemeral = g.mul(&t);
            values.push((ephemeral, xor(to_40(&value), mask(ceremony, to.mul(&t), ephemeral, from, j + 1))));
        }
        Ok(Self { from, commitments, knows, values })
    }

    /// What everybody can check: the points, and that the dealer knows their part of the key.
    pub fn check(&self, ceremony: &Ceremony, threshold: usize, guardians: usize) -> Result<()> {
        ensure!(self.commitments.len() == threshold && self.values.len() == guardians, "wrong number of values");
        let points = self.commitments.iter().chain([&self.knows.0]).chain(self.values.iter().map(|v| &v.0));
        ensure!(points.into_iter().all(|p| p.in_group()), "guardian {}: not a point of the group", self.from);
        ensure!(self.commitments[0] != Point::NEUTRAL, "guardian {}: an empty key", self.from);
        let (r, z) = &self.knows;
        let e = know_challenge(ceremony, self.from, self.commitments[0], *r);
        let ok = Point::generator().mul(z) == r.add(self.commitments[0].mul(&e));
        ensure!(ok, "guardian {} does not prove that they know their part", self.from);
        Ok(())
    }

    /// Guardian `me`'s value, checked against the commitments.
    fn open(&self, ceremony: &Ceremony, me: usize, receive: &BigUint) -> Result<BigUint> {
        let (ephemeral, sealed) = &self.values[me - 1];
        let value = xor(*sealed, mask(ceremony, ephemeral.mul(receive), *ephemeral, self.from, me));
        let value = BigUint::from_bytes_le(&value);
        let fits = value < *order() && Point::generator().mul(&value) == at(&self.commitments, me);
        ensure!(fits, "guardian {} sent guardian {me} a value that does not fit", self.from);
        Ok(value)
    }
}

/// The outcome of a ceremony that everybody can work out from the dealings.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Keys {
    pub threshold: usize,
    pub joint_key: Point,
    /// s_j G for guardian j = 1..=n.
    pub shares: Vec<Point>,
}

/// The ceremony's fingerprint, which L1 keeps (`NewElection.ceremony`): with it anybody can
/// check later that dealings are the ones every guardian has signed for.
pub fn ceremony_digest(ceremony: &Ceremony, threshold: usize, dealings: &[Dealing]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"zk-voting ceremony");
    h.update(ceremony);
    h.update([threshold as u8, dealings.len() as u8]);
    let point = |p: &Point| p.limbs().map(element_bytes).concat();
    for d in dealings {
        h.update([d.from as u8, d.commitments.len() as u8, d.values.len() as u8]);
        d.commitments.iter().chain([&d.knows.0]).for_each(|p| h.update(point(p)));
        h.update(to_40(&d.knows.1));
        for (ephemeral, sealed) in &d.values {
            h.update(point(ephemeral));
            h.update(sealed);
        }
    }
    h.finalize().into()
}

impl Keys {
    pub fn from_dealings(ceremony: &Ceremony, threshold: usize, dealings: &[Dealing]) -> Result<Self> {
        let n = dealings.len();
        for (i, d) in dealings.iter().enumerate() {
            ensure!(d.from == i + 1, "the dealings of all {n} guardians, in order");
            d.check(ceremony, threshold, n)?;
        }
        let sum = |x: usize| dealings.iter().fold(Point::NEUTRAL, |acc, d| acc.add(at(&d.commitments, x)));
        let keys = Self { threshold, joint_key: sum(0), shares: (1..=n).map(sum).collect() };
        ensure!(keys.joint_key != Point::NEUTRAL, "an empty joint key");
        Ok(keys)
    }

    /// Guardian `me`'s share of the secret.
    pub fn my_share(&self, ceremony: &Ceremony, dealings: &[Dealing], me: usize, receive: &BigUint) -> Result<BigUint> {
        let mut s = BigUint::zero();
        for d in dealings {
            s += d.open(ceremony, me, receive)?;
        }
        s %= order();
        ensure!(Point::generator().mul(&s) == self.shares[me - 1], "the share does not fit the key");
        Ok(s)
    }
}

// ------------------------------------------------------------------ opening the sums

/// A guardian's part in opening an election: D_i = s C1_i for every sum, and a proof that the
/// s in it is the one in their public share S = s G.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DecryptionShare {
    pub guardian: usize,
    pub key: Point,
    pub parts: [Point; CIPHERTEXTS],
    /// (e, z): the challenge, and w + e s.
    pub proof: ([F; 2], BigUint),
}

/// The transcript of a share's proof: (coefficients that join the four statements, digest).
pub fn share_transcript(key: Point, sums: &Sums, parts: &[Point; CIPHERTEXTS]) -> ([BigUint; CIPHERTEXTS], [F; 4]) {
    let mut v = vec![F::from_canonical_u64(purpose::SHARE)];
    v.extend(key.limbs());
    v.extend(sums.iter().flat_map(|s| s.0.limbs()));
    v.extend(parts.iter().flat_map(|p| p.limbs()));
    let d = hash(&v).elements;
    let [a, b, c, e] = d;
    let first = H::hash_no_pad(&[a, b, c, e, F::ONE]).elements;
    let second = H::hash_no_pad(&[a, b, c, e, F::TWO]).elements;
    let all = [first, second].concat();
    (std::array::from_fn(|i| integer(&all[2 * i..2 * i + 2])), d)
}

pub fn share_challenge(transcript: [F; 4], r: Point, w: Point) -> [F; 2] {
    let mut v = transcript.to_vec();
    v.push(F::from_canonical_u64(3));
    v.extend(r.limbs());
    v.extend(w.limbs());
    let h = hash(&v).elements;
    [h[0], h[1]]
}

fn combine(points: impl Iterator<Item = Point>, k: &[BigUint]) -> Point {
    points.zip(k).fold(Point::NEUTRAL, |acc, (p, k)| acc.add(p.mul(k)))
}

impl DecryptionShare {
    pub fn new(guardian: usize, secret: &BigUint, sums: &Sums, r: Randomness) -> Self {
        let key = Point::generator().mul(secret);
        let parts = std::array::from_fn(|i| sums[i].0.mul(secret));
        let (rho, transcript) = share_transcript(key, sums, &parts);
        let w = random_scalar(r);
        let joined = combine(sums.iter().map(|s| s.0), &rho);
        let e = share_challenge(transcript, Point::generator().mul(&w), joined.mul(&w));
        let z = (w + integer(&e) * secret) % order();
        Self { guardian, key, parts, proof: (e, z) }
    }

    pub fn check(&self, sums: &Sums) -> Result<()> {
        ensure!([self.key].iter().chain(&self.parts).all(|p| p.in_group()), "not a point of the group");
        ensure!(self.proof.1 < *order(), "a response out of range");
        let (rho, transcript) = share_transcript(self.key, sums, &self.parts);
        let (e, z) = (integer(&self.proof.0), &self.proof.1);
        let r = Point::generator().mul(z).sub(self.key.mul(&e));
        let (c, d) = (combine(sums.iter().map(|s| s.0), &rho), combine(self.parts.iter().copied(), &rho));
        let w = c.mul(z).sub(d.mul(&e));
        ensure!(share_challenge(transcript, r, w) == self.proof.0, "guardian {}'s share is not proved", self.guardian);
        Ok(())
    }
}

/// Whole numbers (l, l_1, ..., l_k) with l f(0) = Σ l_i f(x_i) for every polynomial f of degree
/// below k: Lagrange's, times their common denominator.
pub fn interpolation(at: &[usize]) -> Result<(BigUint, Vec<BigInt>)> {
    let fractions: Vec<(BigInt, BigInt)> = at
        .iter()
        .map(|&i| {
            let others = at.iter().filter(|&&j| j != i);
            others.fold((BigInt::one(), BigInt::one()), |(n, d), &j| (n * j, d * (BigInt::from(j) - i)))
        })
        .collect();
    ensure!(fractions.iter().all(|(_, d)| !d.is_zero()), "a guardian is there twice");
    let l = fractions.iter().fold(BigInt::one(), |l, (n, d)| {
        let d = d / n.gcd(d);
        l.lcm(&d)
    });
    let k = fractions.into_iter().map(|(n, d)| n * &l / d).collect();
    Ok((l.to_biguint().unwrap(), k))
}

/// The election's totals, from the sums and k guardians' shares.
pub fn open(keys: &Keys, sums: &Sums, ballots: u32, shares: &[DecryptionShare]) -> Result<[u32; 2 * CIPHERTEXTS]> {
    ensure!(shares.len() == keys.threshold, "{} shares are needed", keys.threshold);
    for s in shares {
        ensure!(keys.shares.get(s.guardian.wrapping_sub(1)) == Some(&s.key), "guardian {} has another key", s.guardian);
        s.check(sums)?;
    }
    let (l, k) = interpolation(&shares.iter().map(|s| s.guardian).collect::<Vec<_>>())?;
    let inverse = l.modpow(&(order() - 2u32), order());
    let counts = Counts::new(ballots);
    let mut out = [0; 2 * CIPHERTEXTS];
    for i in 0..CIPHERTEXTS {
        let shared = shares.iter().zip(&k).fold(Point::NEUTRAL, |acc, (s, k)| {
            let p = s.parts[i].mul(k.magnitude());
            acc.add(if k.is_negative() { p.neg() } else { p })
        });
        let m = sums[i].1.sub(shared.mul(&inverse));
        let (a, b) = counts.find(m).ok_or_else(|| anyhow::anyhow!("the sums do not open to counts"))?;
        out[2 * i] = a;
        out[2 * i + 1] = b;
    }
    Ok(out)
}

/// Finds (a, b) from (a + 2^32 b) G for counts up to `max`.
struct Counts {
    max: u32,
    small: std::collections::HashMap<u64, u32>,
}

impl Counts {
    fn new(max: u32) -> Self {
        let g = Point::generator();
        let mut p = Point::NEUTRAL;
        let mut small = std::collections::HashMap::with_capacity(max as usize + 1);
        for a in 0..=max {
            small.insert(p.x.0[0].to_canonical_u64(), a);
            p = p.add(g);
        }
        Self { max, small }
    }

    fn find(&self, m: Point) -> Option<(u32, u32)> {
        let g = Point::generator();
        let step = g.mul(&(BigUint::one() << crate::voter::PAIR_SHIFT)).neg();
        let mut rest = m;
        for b in 0..=self.max {
            if let Some(&a) = self.small.get(&rest.x.0[0].to_canonical_u64()) {
                if g.mul(&BigUint::from(a)) == rest {
                    return Some((a, b));
                }
            }
            rest = rest.add(step);
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sample::Numbers;
    use crate::voter::{chosen, encrypt};

    fn randomness(seed: u64) -> impl FnMut(&mut [u8]) {
        let mut n = Numbers::new(seed);
        move |out| out.iter_mut().for_each(|b| *b = n.element().to_canonical_u64() as u8)
    }

    fn ceremony(k: usize, n: usize) -> (Ceremony, Keys, Vec<BigUint>, Vec<Dealing>, Vec<BigUint>) {
        let c = [7u8; 32];
        let mut r = randomness(5);
        let receive: Vec<BigUint> = (0..n).map(|_| random_scalar(&mut r)).collect();
        let to: Vec<Point> = receive.iter().map(|s| Point::generator().mul(s)).collect();
        let dealings: Vec<Dealing> = (1..=n).map(|i| Dealing::new(&c, i, k, &to, &mut r).unwrap()).collect();
        let keys = Keys::from_dealings(&c, k, &dealings).unwrap();
        let shares = (1..=n).map(|j| keys.my_share(&c, &dealings, j, &receive[j - 1]).unwrap()).collect();
        (c, keys, shares, dealings, receive)
    }

    #[test]
    fn any_k_guardians_open_the_sums_and_fewer_do_not() {
        let (_, keys, secrets, ..) = ceremony(3, 5);
        let mut r = randomness(9);
        let mut sums = crate::state::NO_BALLOTS;
        for choice in [[0, 1], [2, 1], [2, 0], [2, 1]] {
            let ballot = encrypt(keys.joint_key, &chosen(&[3, 2], &choice).unwrap(), &std::array::from_fn(|_| random_scalar(&mut r)));
            for (s, c) in sums.iter_mut().zip(ballot) {
                *s = (s.0.add(c.0), s.1.add(c.1));
            }
        }
        let share = |j: usize, r: &mut dyn FnMut(&mut [u8])| DecryptionShare::new(j, &secrets[j - 1], &sums, r);
        for who in [[1, 2, 3], [5, 1, 4], [2, 3, 5]] {
            let shares = who.map(|j| share(j, &mut r));
            assert_eq!(open(&keys, &sums, 4, &shares).unwrap(), [1, 0, 3, 1, 3, 0, 0, 0]);
        }
        let two = [share(1, &mut r), share(2, &mut r)];
        assert!(open(&keys, &sums, 4, &two).is_err());
        assert!(open(&keys, &sums, 4, &[two[0].clone(), two[1].clone(), two[1].clone()]).is_err());
        // A share made with another secret, or changed, is found out.
        let mut wrong = share(3, &mut r);
        wrong.parts[1] = wrong.parts[1].add(Point::generator());
        assert!(wrong.check(&sums).is_err());
        let other = DecryptionShare::new(3, &secrets[0], &sums, &mut r);
        assert!(open(&keys, &sums, 4, &[two[0].clone(), two[1].clone(), other]).is_err());
    }

    #[test]
    fn a_dishonest_dealer_is_found_out() {
        let (c, keys, _, dealings, receive) = ceremony(2, 3);
        let with = |f: &dyn Fn(&mut Dealing)| {
            let mut d = dealings.clone();
            f(&mut d[1]);
            d
        };
        // A value that does not fit the commitments is seen by the guardian who gets it.
        let d = with(&|d| d.values[0].1[3] ^= 1);
        let k = Keys::from_dealings(&c, 2, &d).unwrap();
        assert!(k.my_share(&c, &d, 1, &receive[0]).is_err());
        assert!(k.my_share(&c, &d, 3, &receive[2]).is_ok());
        // A key made up from the others' (to cancel them) comes without a proof.
        let d = with(&|d| d.commitments[0] = d.commitments[0].sub(dealings[0].commitments[0]));
        assert!(Keys::from_dealings(&c, 2, &d).is_err());
        // Points outside the group.
        let d = with(&|d| d.commitments[1].x = d.commitments[1].x + crate::ecgfp5::Fq5::ONE);
        assert!(Keys::from_dealings(&c, 2, &d).is_err());
        // Another election's ceremony.
        assert!(Keys::from_dealings(&[8; 32], 2, &dealings).is_err());
        assert_eq!(Keys::from_dealings(&c, 2, &dealings).unwrap(), keys);
    }

    /// The tally circuit holds these numbers in 64 bits, for every choice of guardians.
    #[test]
    fn interpolation_stays_small() {
        for k in MIN_THRESHOLD..=MAX_THRESHOLD {
            for set in 0u32..1 << MAX_GUARDIANS {
                if set.count_ones() as usize != k {
                    continue;
                }
                let at: Vec<usize> = (1..=MAX_GUARDIANS).filter(|i| set >> (i - 1) & 1 == 1).collect();
                let (l, v) = interpolation(&at).unwrap();
                assert!(l.bits() < 63 && v.iter().all(|x| x.bits() < 63));
                let sum: BigInt = v.iter().sum();
                assert_eq!(sum, l.into());
            }
        }
    }
}
