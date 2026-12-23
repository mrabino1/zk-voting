//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! `plonky2::plonk::prover::prove`, step by step the same (without lookups, which our circuits
//! do not have), for circuits over Poseidon: with `hash::merkle_tree`, and with the constraints
//! evaluated on whole vectors of points.

use std::ops::Range;

use anyhow::{ensure, Result};
use plonky2::field::extension::Extendable;
use plonky2::field::fft::{fft_root_table, FftRootTable};
use plonky2::field::packable::Packable;
use plonky2::field::packed::PackedField;
use plonky2::field::polynomial::{PolynomialCoeffs, PolynomialValues};
use plonky2::field::types::{Field, Sample};
use plonky2::field::zero_poly_coset::ZeroPolyOnCoset;
use plonky2::fri::oracle::{PolynomialBatch, SALT_SIZE};
use plonky2::fri::structure::{
    FriBatchInfo, FriInstanceInfo, FriOpeningBatch, FriOpenings, FriOracleInfo, FriPolynomialInfo,
};
use plonky2::gates::gate::Gate;
use plonky2::hash::hash_types::HashOut;
use plonky2::hash::merkle_tree::MerkleTree;
use plonky2::hash::poseidon::PoseidonHash;
use plonky2::iop::challenger::Challenger;
use plonky2::iop::generator::generate_partial_witness;
use plonky2::iop::witness::{MatrixWitness, PartialWitness, Witness};
use plonky2::plonk::circuit_data::{CircuitConfig, CircuitData, CommonCircuitData, ProverOnlyCircuitData};
use plonky2::plonk::config::{GenericConfig, Hasher};
use plonky2::plonk::proof::{OpeningSet, Proof, ProofWithPublicInputs};
use plonky2::plonk::vars::EvaluationVarsBaseBatch;
use plonky2::util::{log2_ceil, log2_strict, reverse_index_bits_in_place, transpose};
use plonky2_maybe_rayon::*;
use rand::rngs::OsRng;
use rand::SeedableRng;
use rand_chacha::ChaCha20Rng;

use super::hash::merkle_tree;
use crate::config::{Builder, D, F};
use crate::gates::poseidon::PoseidonWide;
use crate::gates::RuleGate;

type FE = <F as Extendable<D>>::Extension;
type P = <F as Packable>::Packing;
/// Points whose constraints are evaluated together; a multiple of every vector's width.
const POINTS: usize = 32;

/// A Plonky2 configuration that this prover can serve.
pub trait Config: GenericConfig<D, F = F, FE = FE, Hasher = PoseidonHash, InnerHasher = <Self as Config>::Inner> {
    type Inner: Hasher<F, Hash = HashOut<F>>;
}
impl<C, I> Config for C
where
    C: GenericConfig<D, F = F, FE = FE, Hasher = PoseidonHash, InnerHasher = I>,
    I: plonky2::plonk::config::AlgebraicHasher<F, Hash = HashOut<F>>,
{
    type Inner = I;
}

type Batch<C> = PolynomialBatch<F, C, D>;

/// Random elements, so that a leaf that is not opened says nothing. The library asks the
/// system for each one, which takes as long as the hashing; this asks once, for a key.
fn salt(n: usize) -> Vec<F> {
    let mut rng = ChaCha20Rng::from_rng(OsRng).expect("the system's randomness");
    (0..n).map(|_| F::sample(&mut rng)).collect()
}

/// The rows of a table that is to be committed, in the order of the tree's leaves, and what
/// belongs to them.
pub struct Rows {
    polynomials: Vec<PolynomialCoeffs<F>>,
    pub leaves: Vec<Vec<F>>,
    rate_bits: usize,
    blinding: bool,
}

/// The first half of `PolynomialBatch::from_coeffs`; hashing the leaves is the second.
fn rows(polynomials: Vec<PolynomialCoeffs<F>>, rate_bits: usize, blinding: bool, table: Option<&FftRootTable<F>>) -> Rows {
    let degree = polynomials[0].len();
    let mut columns: Vec<Vec<F>> = polynomials
        .par_iter()
        .map(|p| p.lde(rate_bits).coset_fft_with_options(F::coset_shift(), Some(rate_bits), table).values)
        .collect();
    if blinding {
        let salts: Vec<Vec<F>> = (0..SALT_SIZE).into_par_iter().map(|_| salt(degree << rate_bits)).collect();
        columns.extend(salts);
    }
    let mut leaves = transpose(&columns);
    drop(columns);
    reverse_index_bits_in_place(&mut leaves);
    Rows { polynomials, leaves, rate_bits, blinding }
}

pub type Tree = MerkleTree<F, PoseidonHash>;

impl Rows {
    fn commit<C: Config>(self, hash: impl FnOnce(Vec<Vec<F>>) -> Tree) -> Batch<C> {
        PolynomialBatch {
            degree_log: log2_strict(self.polynomials[0].len()),
            polynomials: self.polynomials,
            merkle_tree: hash(self.leaves),
            rate_bits: self.rate_bits,
            blinding: self.blinding,
        }
    }
}

/// Which selector column says whether a gate is on, and which gates share it.
struct Selectors {
    index: Vec<usize>,
    groups: Vec<Range<usize>>,
}

impl Selectors {
    /// The library keeps them to itself, but writes them out with the rest.
    fn of(common: &CommonCircuitData<F, D>) -> Result<Self> {
        let v = &serde_json::to_value(common)?["selectors_info"];
        Ok(Self {
            index: serde_json::from_value(v["selector_indices"].clone())?,
            groups: serde_json::from_value(v["groups"].clone())?,
        })
    }

    /// Zero unless gate `i` is on (`compute_filter`).
    fn filter(&self, i: usize, s: F) -> F {
        let none = (self.groups.len() > 1).then_some(u32::MAX as usize);
        let others = self.groups[self.index[i]].clone().filter(|&k| k != i).chain(none);
        others.map(|k| F::from_canonical_usize(k) - s).product()
    }
}

/// The permutation argument's Z and partial products, Z first, for each challenge.
fn partial_products<C: Config>(
    witness: &MatrixWitness<F>,
    betas: &[F],
    gammas: &[F],
    prover: &ProverOnlyCircuitData<F, C, D>,
    common: &CommonCircuitData<F, D>,
) -> Vec<PolynomialValues<F>> {
    let routed = common.config.num_routed_wires;
    let chunk = common.quotient_degree_factor;
    let chunks = common.num_partial_products + 1;
    let mut zs = Vec::new();
    let mut products = Vec::new();
    for (&beta, &gamma) in betas.iter().zip(gammas) {
        // For each row and chunk of wires: Π (w + β k x + γ) / Π (w + β σ + γ).
        let ratios: Vec<F> = prover
            .subgroup
            .par_chunks(POINTS)
            .enumerate()
            .flat_map_iter(|(block, xs)| {
                let (mut tops, mut bottoms) = (Vec::with_capacity(xs.len() * chunks), Vec::with_capacity(xs.len() * chunks));
                for (k, &x) in xs.iter().enumerate() {
                    let row = POINTS * block + k;
                    let (bx, sigmas) = (beta * x, &prover.sigmas[row]);
                    for from in (0..routed).step_by(chunk) {
                        let (mut top, mut bottom) = (F::ONE, F::ONE);
                        for j in from..(from + chunk).min(routed) {
                            let w = witness.get_wire(row, j) + gamma;
                            top *= w + bx * common.k_is[j];
                            bottom *= w + beta * sigmas[j];
                        }
                        tops.push(top);
                        bottoms.push(bottom);
                    }
                }
                let inverses = F::batch_multiplicative_inverse(&bottoms);
                tops.into_iter().zip(inverses).map(|(t, b)| t * b)
            })
            .collect();
        let n = prover.subgroup.len();
        let mut z = Vec::with_capacity(n);
        let mut partial = vec![Vec::with_capacity(n); chunks - 1];
        let mut acc = F::ONE;
        for row in ratios.chunks(chunks) {
            z.push(acc);
            for (p, r) in partial.iter_mut().zip(row) {
                acc *= *r;
                p.push(acc);
            }
            acc *= row[chunks - 1];
        }
        zs.push(PolynomialValues::new(z));
        products.extend(partial.into_iter().map(PolynomialValues::new));
    }
    zs.extend(products);
    zs
}

/// Column c of `POINTS` rows, as vectors.
fn column(batch: &[F], c: usize) -> [P; POINTS / <P as PackedField>::WIDTH] {
    std::array::from_fn(|g| *P::from_slice(&batch[c * POINTS + g * P::WIDTH..][..P::WIDTH]))
}

/// The quotient polynomials: for each alpha, Σ α^k (constraint k) / Z_H.
fn quotients<C: Config>(
    data: &CircuitData<F, C, D>,
    public_inputs_hash: &HashOut<F>,
    wires: &Batch<C>,
    zs: &Batch<C>,
    [betas, gammas, alphas]: [&[F]; 3],
) -> Result<Vec<PolynomialCoeffs<F>>> {
    let (prover, common) = (&data.prover_only, &data.common);
    let config = &common.config;
    let selectors = Selectors::of(common)?;
    let poseidon: Vec<bool> = common.gates.iter().map(|g| g.0.id().starts_with("PoseidonGate(")).collect();
    let quotient_bits = log2_ceil(common.quotient_degree_factor);
    ensure!(quotient_bits <= config.fri_config.rate_bits && common.luts.is_empty(), "not a circuit for this prover");
    let points = F::two_adic_subgroup(common.degree_bits() + quotient_bits);
    ensure!(points.len() % POINTS == 0, "too small a circuit for this prover");
    let z_h = ZeroPolyOnCoset::new(common.degree_bits(), quotient_bits);
    let (challenges, routed) = (config.num_challenges, config.num_routed_wires);
    let (chunk, products) = (common.quotient_degree_factor, common.num_partial_products);
    let num_selectors = selectors.groups.len();
    const G: usize = POINTS / <P as PackedField>::WIDTH;

    let values: Vec<[F; POINTS]> = points
        .par_chunks(POINTS)
        .enumerate()
        .flat_map_iter(|(block, xs)| {
            let first = block * POINTS;
            // Rows of the committed tables, turned into columns.
            let columns = |b: &Batch<C>, shift: usize| {
                let step = 1 << (b.rate_bits - quotient_bits);
                let rows: Vec<&[F]> = (0..POINTS).map(|k| b.get_lde_values((first + k + shift) % points.len(), step)).collect();
                let mut out = vec![F::ZERO; POINTS * rows[0].len()];
                for (c, out) in out.chunks_exact_mut(POINTS).enumerate() {
                    out.iter_mut().zip(&rows).for_each(|(o, r)| *o = r[c]);
                }
                out
            };
            let preprocessed = columns(&prover.constants_sigmas_commitment, 0);
            let (constants, sigmas) = preprocessed.split_at(common.num_constants * POINTS);
            let wire_values = columns(wires, 0);
            let (here, next) = (columns(zs, 0), columns(zs, 1 << quotient_bits));

            // The gates' constraints, each times its filter, summed by position.
            let mut gate_terms = vec![F::ZERO; common.num_gate_constraints * POINTS];
            let mut vars = EvaluationVarsBaseBatch::new(POINTS, constants, &wire_values, public_inputs_hash);
            vars.remove_prefix(num_selectors);
            for (i, gate) in common.gates.iter().enumerate() {
                let terms = if poseidon[i] {
                    RuleGate::<PoseidonWide>::new().eval_unfiltered_base_batch(vars)
                } else {
                    gate.0.eval_unfiltered_base_batch(vars)
                };
                let selector = &constants[selectors.index[i] * POINTS..][..POINTS];
                let filters: [F; POINTS] = std::array::from_fn(|k| selectors.filter(i, selector[k]));
                let filters = column(&filters, 0);
                for (sum, term) in gate_terms.chunks_exact_mut(POINTS).zip(terms.chunks_exact(POINTS)) {
                    let term = column(term, 0);
                    for (g, sum) in sum.chunks_exact_mut(P::WIDTH).enumerate() {
                        *P::from_slice_mut(sum) += term[g] * filters[g];
                    }
                }
            }

            let xs: [F; POINTS] = std::array::from_fn(|k| F::coset_shift() * xs[k]);
            // L_0(x) = Z_H(x) / (n (x - 1))
            let n = F::from_canonical_usize(common.degree());
            let l0 = F::batch_multiplicative_inverse(&xs.map(|x| n * (x - F::ONE)));
            let l0: [F; POINTS] = std::array::from_fn(|k| l0[k] * z_h.eval(first + k));
            let inverse: [F; POINTS] = std::array::from_fn(|k| z_h.eval_inverse(first + k));
            let (xs, l0, inverse) = (column(&xs, 0), column(&l0, 0), column(&inverse, 0));

            let mut out = vec![[F::ZERO; POINTS]; challenges];
            for g in 0..G {
                let at = |batch: &[F], c: usize| *P::from_slice(&batch[c * POINTS + g * P::WIDTH..][..P::WIDTH]);
                let mut permutation = Vec::with_capacity(challenges * (products + 1));
                for i in 0..challenges {
                    let bx = xs[g] * betas[i];
                    let mut acc = at(&here, i);
                    for (c, from) in (0..routed).step_by(chunk).enumerate() {
                        let (mut top, mut bottom) = (P::ONES, P::ONES);
                        for j in from..(from + chunk).min(routed) {
                            let w = at(&wire_values, j) + gammas[i];
                            top *= w + bx * common.k_is[j];
                            bottom *= w + at(sigmas, j) * betas[i];
                        }
                        let then = if c < products { at(&here, challenges + i * products + c) } else { at(&next, i) };
                        permutation.push(acc * top - then * bottom);
                        acc = then;
                    }
                }
                for (a, &alpha) in alphas.iter().enumerate() {
                    let mut sum = P::ZEROS;
                    for k in (0..common.num_gate_constraints).rev() {
                        sum = sum * alpha + at(&gate_terms, k);
                    }
                    for t in permutation.iter().rev() {
                        sum = sum * alpha + *t;
                    }
                    for i in (0..challenges).rev() {
                        sum = sum * alpha + l0[g] * (at(&here, i) - F::ONE);
                    }
                    out[a][g * P::WIDTH..][..P::WIDTH].copy_from_slice((sum * inverse[g]).as_slice());
                }
            }
            out
        })
        .collect();
    Ok((0..challenges)
        .into_par_iter()
        .map(|a| {
            let v: Vec<F> = values.iter().skip(a).step_by(challenges).flatten().copied().collect();
            PolynomialValues::new(v).coset_ifft(F::coset_shift())
        })
        .collect())
}

/// What is opened where: everything at zeta, the Zs also one row on.
fn fri_instance(common: &CommonCircuitData<F, D>, zeta: FE, g: FE) -> FriInstanceInfo<F, D> {
    let config = &common.config;
    let zs = config.num_challenges;
    let sizes = [
        common.num_constants + config.num_routed_wires,
        config.num_wires,
        zs * (1 + common.num_partial_products),
        zs * common.quotient_degree_factor,
    ];
    let oracles = sizes.iter().enumerate().map(|(i, &num_polys)| FriOracleInfo { num_polys, blinding: i > 0 }).collect();
    let polynomials = sizes.iter().enumerate().flat_map(|(i, &n)| FriPolynomialInfo::from_range(i, 0..n)).collect();
    let next = FriBatchInfo { point: g * zeta, polynomials: FriPolynomialInfo::from_range(2, 0..zs) };
    FriInstanceInfo { oracles, batches: vec![FriBatchInfo { point: zeta, polynomials }, next] }
}

/// A proof in the making. Its three tables are hashed by whoever drives it: `prove` does it
/// here, a browser hands the rows to several workers.
pub struct Proving<'a, C: Config> {
    data: &'a CircuitData<F, C, D>,
    public_inputs: Vec<F>,
    public_inputs_hash: HashOut<F>,
    witness: MatrixWitness<F>,
    challenger: Challenger<F, PoseidonHash>,
    /// The tables that are committed: wires, then Zs and partial products.
    done: Vec<Batch<C>>,
    challenges: Vec<Vec<F>>,
    next: Option<Rows>,
}

impl<'a, C: Config> Proving<'a, C> {
    pub fn new(data: &'a CircuitData<F, C, D>, inputs: PartialWitness<F>) -> Result<Self> {
        let (prover, common) = (&data.prover_only, &data.common);
        let partition = generate_partial_witness(inputs, prover, common)?;
        let public_inputs = partition.get_targets(&prover.public_inputs);
        let public_inputs_hash = C::Inner::hash_no_pad(&public_inputs);
        let witness = partition.full_witness();
        let mut challenger = Challenger::<F, PoseidonHash>::new();
        common.fri_params.observe(&mut challenger);
        challenger.observe_hash::<PoseidonHash>(prover.circuit_digest);
        challenger.observe_hash::<PoseidonHash>(public_inputs_hash);
        let mut me =
            Self { data, public_inputs, public_inputs_hash, witness, challenger, done: vec![], challenges: vec![], next: None };
        let column = |j: usize| PolynomialValues::new((0..common.degree()).map(|i| me.witness.get_wire(i, j)).collect());
        let wires = (0..common.config.num_wires).into_par_iter().map(column).collect();
        me.next = Some(me.rows_of(wires));
        Ok(me)
    }

    fn rows_of(&self, values: Vec<PolynomialValues<F>>) -> Rows {
        self.rows_of_coeffs(values.into_par_iter().map(|v| v.ifft()).collect())
    }

    fn rows_of_coeffs(&self, polynomials: Vec<PolynomialCoeffs<F>>) -> Rows {
        let config = &self.data.common.config;
        rows(polynomials, config.fri_config.rate_bits, config.zero_knowledge, self.data.prover_only.fft_root_table.as_ref())
    }

    /// The rows to hash next.
    pub fn rows(&self) -> &Rows {
        self.next.as_ref().expect("three tables")
    }

    fn challenges(&mut self) -> Vec<F> {
        self.challenger.get_n_challenges(self.data.common.config.num_challenges)
    }

    /// Goes on with the tree over `rows().leaves`, which `hash` makes. Gives the proof when it
    /// was the last one.
    pub fn go_on(&mut self, hash: impl FnOnce(Vec<Vec<F>>) -> Tree) -> Result<Option<ProofWithPublicInputs<F, C, D>>> {
        let batch = self.next.take().expect("three tables").commit::<C>(hash);
        self.challenger.observe_cap::<PoseidonHash>(&batch.merkle_tree.cap);
        self.done.push(batch);
        let (prover, common) = (&self.data.prover_only, &self.data.common);
        match self.done.len() {
            1 => {
                let (betas, gammas) = (self.challenges(), self.challenges());
                let zs = partial_products(&self.witness, &betas, &gammas, prover, common);
                self.next = Some(self.rows_of(zs));
                self.challenges = vec![betas, gammas];
                Ok(None)
            }
            2 => {
                let alphas = self.challenges();
                let [betas, gammas] = [&self.challenges[0][..], &self.challenges[1][..]];
                let all = [betas, gammas, &alphas];
                let quotients = quotients(self.data, &self.public_inputs_hash, &self.done[0], &self.done[1], all)?;
                let mut chunks = Vec::new();
                for mut q in quotients {
                    q.trim_to_len(common.quotient_degree()).map_err(|_| anyhow::anyhow!("the constraints do not hold"))?;
                    chunks.extend(q.chunks(common.degree()));
                }
                self.next = Some(self.rows_of_coeffs(chunks));
                Ok(None)
            }
            _ => self.finish().map(Some),
        }
    }

    fn finish(&mut self) -> Result<ProofWithPublicInputs<F, C, D>> {
        let common = &self.data.common;
        let constants = &self.data.prover_only.constants_sigmas_commitment;
        let [wires, zs, quotient] = &self.done[..] else { unreachable!("three tables") };
        let zeta = self.challenger.get_extension_challenge::<D>();
        ensure!(zeta.exp_power_of_2(common.degree_bits()) != FE::ONE, "the opening point is in the subgroup");
        let g = FE::primitive_root_of_unity(common.degree_bits());
        let o = OpeningSet::new(zeta, g, constants, wires, zs, quotient, common);
        let at_zeta = [&o.constants, &o.plonk_sigmas, &o.wires, &o.plonk_zs, &o.partial_products, &o.quotient_polys];
        let at_zeta = at_zeta.into_iter().flatten().copied().collect();
        let batches = [at_zeta, o.plonk_zs_next.clone()].map(|values| FriOpeningBatch::<F, D> { values }).into();
        self.challenger.observe_openings(&FriOpenings { batches });
        let opening_proof = Batch::<C>::prove_openings(
            &fri_instance(common, zeta, g),
            &[constants, wires, zs, quotient],
            &mut self.challenger,
            &common.fri_params,
            None,
            None,
            &mut Default::default(),
        );
        let proof = Proof {
            wires_cap: wires.merkle_tree.cap.clone(),
            plonk_zs_partial_products_cap: zs.merkle_tree.cap.clone(),
            quotient_polys_cap: quotient.merkle_tree.cap.clone(),
            openings: o,
            opening_proof,
        };
        Ok(ProofWithPublicInputs { proof, public_inputs: std::mem::take(&mut self.public_inputs) })
    }
}

/// Proves a circuit, as `CircuitData::prove`.
pub fn prove<C: Config>(data: &CircuitData<F, C, D>, inputs: PartialWitness<F>) -> Result<ProofWithPublicInputs<F, C, D>> {
    let cap_height = data.common.config.fri_config.cap_height;
    let mut proving = Proving::new(data, inputs)?;
    loop {
        if let Some(proof) = proving.go_on(|leaves| merkle_tree(leaves, cap_height))? {
            return Ok(proof);
        }
    }
}

/// A circuit whose constants are not hashed yet: `rows` is what is left to do.
pub struct Building<C: Config> {
    data: CircuitData<F, C, D>,
    rows: Rows,
}

impl<C: Config> Building<C> {
    /// Adds the circuit with `fill`. The library builds it at the lowest rate, with little to
    /// hash: the rate has no part in what a circuit looks like. Its constants are then
    /// committed again, at the real one.
    pub fn new<T>(config: CircuitConfig, fill: impl FnOnce(&mut Builder) -> T) -> (Self, T) {
        let fri = &config.fri_config;
        let mut quick = config.clone();
        quick.fri_config.rate_bits = log2_ceil(config.max_quotient_degree_factor);
        quick.security_bits = 0;
        let mut b = Builder::new(quick);
        let out = fill(&mut b);
        let mut data = b.build::<C>();
        data.common.fri_params.config = fri.clone();
        let table = fft_root_table(data.common.degree() << fri.rate_bits);
        let polynomials = std::mem::take(&mut data.prover_only.constants_sigmas_commitment.polynomials);
        let rows = rows(polynomials, fri.rate_bits, false, Some(&table));
        data.prover_only.fft_root_table = Some(table);
        data.common.config = config;
        (Self { data, rows }, out)
    }

    /// The rows to hash.
    pub fn rows(&self) -> &Rows {
        &self.rows
    }

    /// The circuit, with the tree over `rows().leaves`, which `hash` makes.
    pub fn finish(self, hash: impl FnOnce(Vec<Vec<F>>) -> Tree) -> CircuitData<F, C, D> {
        let mut data = self.data;
        let constants = self.rows.commit::<C>(hash);
        let cap = constants.merkle_tree.cap.clone();
        let mut parts = cap.flatten();
        let none: HashOut<F> = PoseidonHash::hash_pad(&[]);
        parts.extend(none.elements);
        parts.push(F::from_canonical_usize(data.common.degree_bits()));
        let digest = PoseidonHash::hash_no_pad(&parts);
        data.prover_only.circuit_digest = digest;
        data.prover_only.constants_sigmas_commitment = constants;
        data.verifier_only.circuit_digest = digest;
        data.verifier_only.constants_sigmas_cap = cap;
        data
    }
}

/// `builder.build()`, with the constants hashed by `hash::merkle_tree`. `fill` adds the circuit.
pub fn build<C: Config, T>(config: CircuitConfig, fill: impl FnOnce(&mut Builder) -> T) -> (CircuitData<F, C, D>, T) {
    let cap_height = config.fri_config.cap_height;
    let (building, out) = Building::new(config, fill);
    (building.finish(|leaves| merkle_tree(leaves, cap_height)), out)
}
