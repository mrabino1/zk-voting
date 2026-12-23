//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Joins the proofs of a batch's steps, in order and any number of them, into one.
//!
//! - `Wrap`: re-proves up to three consecutive steps of one kind, so that all kinds look alike.
//! - `Node`: checks up to three proofs, each a wrap or another node, and that each starts where
//!   the one before it ended, on the same L2 and at the same time.
//! - `BatchCircuit`: opens the one proof that is left, checks that the batch starts with no
//!   data and ends with all counts published, and gives L1 its commitment.
//!
//! A node cannot contain its own verifying key, so it says which key it trusts as a node's
//! (public input `node`) and demands the same of its children; `BatchCircuit` knows the real
//! one. So whatever the shape of the tree, every proof in it is by a circuit of this list.
//!
//! Public inputs of wraps and nodes (16): before, after, context (`steps.rs`), node.

use anyhow::{ensure, Result};
use plonky2::field::types::Field;
use plonky2::gates::noop::NoopGate;
use plonky2::hash::hash_types::HashOutTarget;
use plonky2::iop::target::{BoolTarget, Target};
use plonky2::iop::witness::{PartialWitness, WitnessWrite};
use plonky2::plonk::circuit_data::{CommonCircuitData, VerifierCircuitTarget, VerifierOnlyCircuitData};
use plonky2::plonk::proof::ProofWithPublicInputsTarget;
use serde::{Deserialize, Serialize};

use crate::config::{Builder, Circuit, Digest, Proof, C, D, F};
use crate::fast::prove::prove;
use crate::gadgets::*;
use crate::sha::{sha256, words};
use crate::state::{BatchClaim, Run, PUBLISHED, START, ZERO};
use crate::steps::{context_digest, inner_config, outer_config, set_words, step_claim, RunTargets, STEP_INPUTS};

type Common = CommonCircuitData<F, D>;
type VerifierKey = VerifierOnlyCircuitData<C, D>;

const NODE: usize = STEP_INPUTS;
const INPUTS: usize = STEP_INPUTS + 4;
/// How many proofs a wrap or a node checks. Three fit into the rows that two would need.
pub const FAN_IN: usize = 3;

/// The digest that stands for a verifying key.
pub fn key_digest(vk: &VerifierKey) -> Digest {
    let mut v: Vec<F> = vk.constants_sigmas_cap.0.iter().flat_map(|h| h.elements).collect();
    v.extend(vk.circuit_digest.elements);
    hash(&v)
}

fn key_digest_target(b: &mut Builder, vk: &VerifierCircuitTarget) -> HashOutTarget {
    let mut v: Vec<Target> = vk.constants_sigmas_cap.0.iter().flat_map(|h| h.elements).collect();
    v.extend(vk.circuit_digest.elements);
    hash_targets(b, v)
}

fn digest_at(pi: &[Target], at: usize) -> HashOutTarget {
    HashOutTarget { elements: pi[at..at + 4].try_into().unwrap() }
}

/// A proof by one of the listed circuits, with the key that says which.
struct Child {
    proof: ProofWithPublicInputsTarget<D>,
    vk: VerifierCircuitTarget,
    which: Vec<BoolTarget>,
}

impl Child {
    /// `keys` are the wraps' key digests; `node` is what counts as a node's.
    fn new(b: &mut Builder, common: &Common, keys: &[Digest], node: HashOutTarget) -> Self {
        let proof = b.add_virtual_proof_with_pis(common);
        let vk = b.add_virtual_verifier_data(common.config.fri_config.cap_height);
        b.verify_proof::<C>(&proof, &vk, common);
        let key = key_digest_target(b, &vk);
        let which: Vec<BoolTarget> = (0..=keys.len()).map(|_| b.add_virtual_bool_target_safe()).collect();
        let one = b.one();
        let sum = b.add_many(which.iter().map(|w| w.target));
        b.connect(sum, one);
        for i in 0..4 {
            let start = b.mul(which[0].target, node.elements[i]);
            let expected = keys.iter().zip(&which[1..]).fold(start, |acc, (k, w)| b.mul_const_add(k.elements[i], w.target, acc));
            b.connect(expected, key.elements[i]);
        }
        b.connect_hashes(digest_at(&proof.public_inputs, NODE), node);
        Self { proof, vk, which }
    }

    fn set(&self, pw: &mut PartialWitness<F>, p: &Part, keys: &[&VerifierKey]) -> Result<()> {
        pw.set_proof_with_pis_target(&self.proof, &p.proof)?;
        pw.set_verifier_data_target(&self.vk, keys[p.by])?;
        self.which.iter().enumerate().try_for_each(|(i, w)| pw.set_bool_target(*w, i == p.by))
    }

    fn part(&self, at: usize) -> HashOutTarget {
        digest_at(&self.proof.public_inputs, at)
    }
}

/// A proof of one or more consecutive steps. `by`: 0 for a node, 1 + i for the i-th wrap.
#[derive(Clone, Serialize, Deserialize)]
pub struct Part {
    pub by: usize,
    pub proof: Proof,
}

/// Adds every gate of the common shape, and rows up to its size.
fn shape_like(b: &mut Builder, common: &Common) {
    for g in &common.gates {
        b.add_gate_to_gate_set(g.clone());
    }
    while b.num_gates() < (1 << (common.degree_bits() - 1)) + 1 {
        b.add_gate(NoopGate, vec![]);
    }
}

/// Joins the claims of `FAN_IN` checked proofs and registers (before, after, context). The
/// first proof counts; each other one only if its flag, returned here, is set.
fn join_claims(b: &mut Builder, inputs: [&[Target]; FAN_IN]) -> [BoolTarget; FAN_IN - 1] {
    let context = digest_at(inputs[0], 8);
    let mut after = digest_at(inputs[0], 4);
    let used = std::array::from_fn(|i| {
        let pi = inputs[i + 1];
        let used = b.add_virtual_bool_target_safe();
        assert_digests_equal_if(b, used.target, digest_at(pi, 0), after);
        assert_digests_equal_if(b, used.target, digest_at(pi, 8), context);
        after = select_digest(b, used, digest_at(pi, 4), after);
        used
    });
    for d in [digest_at(inputs[0], 0), after, context] {
        b.register_public_inputs(&d.elements);
    }
    used
}

/// A flag per proof after the first, and a stand-in for each that is missing: the first proof
/// again, which counts once.
fn fill<'a, T>(pw: &mut PartialWitness<F>, used: &[BoolTarget; FAN_IN - 1], parts: &'a [T]) -> Result<[&'a T; FAN_IN]> {
    ensure!(!parts.is_empty() && parts.len() <= FAN_IN, "1 to {FAN_IN} proofs");
    for (i, u) in used.iter().enumerate() {
        pw.set_bool_target(*u, i + 1 < parts.len())?;
    }
    Ok(std::array::from_fn(|i| parts.get(i).unwrap_or(&parts[0])))
}

struct Wrap {
    data: Circuit,
    rows: usize,
    steps: [ProofWithPublicInputsTarget<D>; FAN_IN],
    used: [BoolTarget; FAN_IN - 1],
    node: HashOutTarget,
}

impl Wrap {
    fn build(step: &Circuit, common: Option<&Common>) -> Self {
        let mut b = Builder::new(inner_config());
        let vk = b.constant_verifier_data(&step.verifier_only);
        let steps = [(); FAN_IN].map(|_| {
            let p = b.add_virtual_proof_with_pis(&step.common);
            b.verify_proof::<C>(&p, &vk, &step.common);
            p
        });
        let used = join_claims(&mut b, std::array::from_fn(|i| &steps[i].public_inputs[..]));
        let node = b.add_virtual_hash();
        b.register_public_inputs(&node.elements);
        let rows = b.num_gates();
        if let Some(c) = common {
            shape_like(&mut b, c);
        }
        Self { data: b.build::<C>(), rows, steps, used, node }
    }
}

struct Node {
    data: Circuit,
    rows: usize,
    children: [Child; FAN_IN],
    used: [BoolTarget; FAN_IN - 1],
    node: HashOutTarget,
}

impl Node {
    fn build(common: &Common, keys: &[Digest]) -> Self {
        let mut b = Builder::new(inner_config());
        let node = b.add_virtual_hash();
        let children = [(); FAN_IN].map(|_| Child::new(&mut b, common, keys, node));
        let used = join_claims(&mut b, std::array::from_fn(|i| &children[i].proof.public_inputs[..]));
        b.register_public_inputs(&node.elements);
        let rows = b.num_gates();
        shape_like(&mut b, common);
        Self { data: b.build::<C>(), rows, children, used, node }
    }
}

pub struct Aggregator {
    wraps: Vec<Wrap>,
    node: Node,
    node_key: Digest,
}

impl Aggregator {
    /// `steps`: the step circuits, in the order by which `wrap` calls them.
    pub fn build(steps: &[&Circuit]) -> Result<Self> {
        // The shape that nodes and wraps share is one that checking two proofs of that same
        // shape has: start from any wrap and repeat until nothing changes.
        let mut common = Wrap::build(steps[0], None).data.common;
        let unknown = vec![Digest::ZERO; steps.len()];
        for round in 0.. {
            ensure!(round < 8, "no common shape");
            let mut next = Node::build(&common, &unknown).data.common;
            for s in steps {
                // Wraps of other steps may use a gate that nodes do not.
                for g in Wrap::build(s, Some(&next)).data.common.gates {
                    if !next.gates.contains(&g) {
                        next.gates.push(g);
                    }
                }
            }
            if next == common {
                break;
            }
            common = next;
        }
        let wraps: Vec<Wrap> = steps.iter().map(|s| Wrap::build(s, Some(&common))).collect();
        let keys: Vec<Digest> = wraps.iter().map(|w| key_digest(&w.data.verifier_only)).collect();
        let node = Node::build(&common, &keys);
        for (i, d) in wraps.iter().map(|w| &w.data).chain([&node.data]).enumerate() {
            ensure!(d.common == common, "circuit {i} of the tree has another shape");
        }
        let node_key = key_digest(&node.data.verifier_only);
        Ok(Self { wraps, node, node_key })
    }

    pub fn common(&self) -> &Common {
        &self.node.data.common
    }

    /// Rows that a node and each wrap need, of the 2^`degree_bits` they have.
    pub fn rows(&self) -> (usize, Vec<usize>) {
        (self.node.rows, self.wraps.iter().map(|w| w.rows).collect())
    }

    fn keys(&self) -> Vec<&VerifierKey> {
        [&self.node.data.verifier_only].into_iter().chain(self.wraps.iter().map(|w| &w.data.verifier_only)).collect()
    }

    /// Prepares up to `FAN_IN` consecutive steps, all proved by the `kind`-th step circuit.
    pub fn wrap(&self, kind: usize, steps: &[Proof]) -> Result<Part> {
        let w = &self.wraps[kind];
        let mut pw = PartialWitness::new();
        for (t, p) in w.steps.iter().zip(fill(&mut pw, &w.used, steps)?) {
            pw.set_proof_with_pis_target(t, p)?;
        }
        pw.set_hash_target(w.node, self.node_key)?;
        Ok(Part { by: kind + 1, proof: prove(&w.data, pw)? })
    }

    /// Joins up to `FAN_IN` consecutive parts.
    pub fn join(&self, parts: &[Part]) -> Result<Part> {
        let mut pw = PartialWitness::new();
        pw.set_hash_target(self.node.node, self.node_key)?;
        let keys = self.keys();
        for (c, p) in self.node.children.iter().zip(fill(&mut pw, &self.node.used, parts)?) {
            c.set(&mut pw, p, &keys)?;
        }
        Ok(Part { by: 0, proof: prove(&self.node.data, pw)? })
    }

    /// Joins neighbours until one is left.
    pub fn join_all(&self, mut parts: Vec<Part>) -> Result<Part> {
        ensure!(!parts.is_empty(), "a batch has at least one step");
        while parts.len() > 1 {
            parts = parts.chunks(FAN_IN).map(|p| if p.len() > 1 { self.join(p) } else { Ok(p[0].clone()) }).collect::<Result<_>>()?;
        }
        Ok(parts.remove(0))
    }

    pub fn verify(&self, p: &Part) -> Result<()> {
        ensure!(p.proof.public_inputs[NODE..INPUTS] == self.node_key.elements, "a tree of other circuits");
        let data = if p.by == 0 { &self.node.data } else { &self.wraps[p.by - 1].data };
        data.verify(p.proof.clone())
    }
}

/// The batch commitment, as `ZkVotingRollupV2.commitBatch` computes it, from a tree of steps.
/// Public inputs: its eight words.
pub struct BatchCircuit {
    pub data: Circuit,
    pub rows: usize,
    child: Child,
    before: RunTargets,
    after: RunTargets,
    /// Chain id (2), contract (5), L2 id, batch number (2), time.
    head: Vec<Target>,
}

/// SHA-256 of `message` with its top three bits cleared (`state::claim_hash`).
pub fn claim_words(b: &mut Builder, message: &[Target]) -> [Target; 8] {
    let mut h = sha256(b, message);
    let (low, _) = b.split_low_high(h[0], 29, 32);
    h[0] = low;
    h
}

/// Poseidon(chain id, contract, L2 id), from the eight words that every claim starts with.
pub fn domain_target(b: &mut Builder, place: &[Target]) -> HashOutTarget {
    assert_eq!(place.len(), 8);
    hash_targets(b, place.to_vec())
}

impl BatchCircuit {
    pub fn build(tree: &Aggregator) -> Self {
        let mut b = Builder::new(outer_config());
        let keys: Vec<Digest> = tree.wraps.iter().map(|w| key_digest(&w.data.verifier_only)).collect();
        let node = constant_digest(&mut b, tree.node_key);
        let child = Child::new(&mut b, tree.common(), &keys, node);
        let head = b.add_virtual_targets(11);
        let domain = domain_target(&mut b, &head[..8]);
        let context = context_digest(&mut b, domain, head[10]);
        b.connect_hashes(context, child.part(8));
        let (before, after) = (RunTargets::new(&mut b), RunTargets::new(&mut b));
        for (r, at) in [(&before, 0), (&after, 4)] {
            let d = r.digest(&mut b);
            b.connect_hashes(d, child.part(at));
        }
        // From the requests to the end, with every count published.
        for r in [&before, &after] {
            for e in r.counted.elements {
                b.assert_zero(e);
            }
        }
        b.assert_zero(before.phase);
        let not_published = b.add_const(after.phase, -F::from_canonical_u64(PUBLISHED));
        let open = b.mul(after.phase, not_published);
        b.assert_zero(open);
        for (t, w) in before.data.iter().zip(words(&START)) {
            let w = b.constant(F::from_canonical_u32(w));
            b.connect(*t, w);
        }
        let mut message = head.clone();
        for r in [&before, &after] {
            for e in r.state.elements {
                let w = split_words(&mut b, e);
                assert_canonical(&mut b, w);
                message.extend(w);
            }
        }
        for v in [&before.queue, &after.queue, &after.data] {
            message.extend(v);
        }
        let commitment = claim_words(&mut b, &message);
        b.register_public_inputs(&commitment);
        let rows = b.num_gates();
        Self { data: b.build::<C>(), rows, child, before, after, head }
    }

    pub fn prove(&self, tree: &Aggregator, top: &Part, claim: &BatchClaim) -> Result<Proof> {
        // A batch without records never left the requests.
        let end = if claim.data == START { 0 } else { PUBLISHED };
        let run = |i: usize, data, phase| Run { state: claim.state[i], data, queue: claim.queue[i], phase, counted: ZERO };
        let (before, after) = (run(0, START, 0), run(1, claim.data, end));
        let (b, a, _) = step_claim(&top.proof);
        ensure!(b == before.digest() && a == after.digest(), "these steps are not this batch");
        let mut pw = PartialWitness::new();
        self.child.set(&mut pw, top, &tree.keys())?;
        self.before.set(&mut pw, &before)?;
        self.after.set(&mut pw, &after)?;
        set_words(&mut pw, &self.head, &claim.bytes()[..44])?;
        prove(&self.data, pw)
    }
}
