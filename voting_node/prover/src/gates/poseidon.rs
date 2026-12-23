//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Plonky2's Poseidon permutation over two rows of 80 wires instead of one of 135. The ballot
//! circuit hashes little; without the wide gate all its rows are 80 wires wide, which makes the
//! voter's device commit to 40% fewer values and the batch hash less for every query.
//!
//! `PoseidonTop` does the first 4 full rounds and 14 of the 22 partial ones, `PoseidonBottom`
//! the rest. Between them stands the state after round 18. The partial rounds are written with
//! one constant each (added after the S-box) and the plain matrix; `FAST_PARTIAL_*` are the
//! library's own constants for that form.

use anyhow::Result;
use plonky2::field::types::Field;
use plonky2::hash::hash_types::{HashOut, RichField};
use plonky2::hash::hashing::PlonkyPermutation;
use plonky2::hash::poseidon::{Poseidon, PoseidonHash, PoseidonPermutation, ALL_ROUND_CONSTANTS};
use plonky2::field::extension::Extendable;
use plonky2::iop::generator::{GeneratedValues, SimpleGenerator, WitnessGeneratorRef};
use plonky2::iop::target::{BoolTarget, Target};
use plonky2::iop::witness::{PartitionWitness, Witness, WitnessWrite};
use plonky2::plonk::circuit_builder::CircuitBuilder;
use plonky2::plonk::circuit_data::CommonCircuitData;
use plonky2::plonk::config::{AlgebraicHasher, GenericConfig, Hasher, PoseidonGoldilocksConfig};
use plonky2::util::serialization::{Buffer, IoResult, Read, Write};

use super::{Algebra, RuleGate, Rules, D, F};

const WIDTH: usize = 12;
const HALF_FULL: usize = 4;
const PARTIAL: usize = 22;
/// Partial rounds in the first row.
const SPLIT: usize = 14;

type State<A> = [<A as Algebra>::V; WIDTH];

fn add_constants<A: Algebra>(a: &mut A, s: &mut State<A>, c: impl Fn(usize) -> u64) {
    for (i, v) in s.iter_mut().enumerate() {
        let k = a.constant(c(i));
        *v = a.add(*v, k);
    }
}

fn sbox<A: Algebra>(a: &mut A, x: A::V) -> A::V {
    let x2 = a.mul(x, x);
    let x4 = a.mul(x2, x2);
    let x3 = a.mul(x2, x);
    a.mul(x3, x4)
}

/// One full round. `inputs`: the wires of its S-boxes' inputs, or `None` to go on with `s`.
fn full_round<A: Algebra>(a: &mut A, s: State<A>, round: usize, inputs: Option<State<A>>, emit: &mut dyn FnMut(A::V)) -> State<A> {
    let mut s = s;
    add_constants(a, &mut s, |i| ALL_ROUND_CONSTANTS[round * WIDTH + i]);
    if let Some(w) = inputs {
        for i in 0..WIDTH {
            let v = a.sub(s[i], w[i]);
            emit(v);
        }
        s = w;
    }
    let s = s.map(|x| sbox(a, x));
    a.poseidon_mds(&s)
}

/// Partial round r (0..22). `input`: the wire of its one S-box's input.
fn partial_round<A: Algebra>(a: &mut A, mut s: State<A>, r: usize, input: Option<A::V>, emit: &mut dyn FnMut(A::V)) -> State<A> {
    if let Some(w) = input {
        let v = a.sub(s[0], w);
        emit(v);
        s[0] = w;
    }
    s[0] = sbox(a, s[0]);
    if r + 1 < PARTIAL {
        let k = a.constant(<F as Poseidon>::FAST_PARTIAL_ROUND_CONSTANTS[r]);
        s[0] = a.add(s[0], k);
    }
    a.poseidon_mds(&s)
}

/// The inputs, with the first four and the next four changing places when `swap` is set.
fn swapped<A: Algebra>(a: &mut A, w: &dyn Fn(usize) -> A::V, emit: &mut dyn FnMut(A::V)) -> State<A> {
    let swap = w(top::SWAP);
    let v = a.mad(F::ONE, swap, swap, F::NEG_ONE, swap);
    emit(v);
    let mut s: State<A> = std::array::from_fn(w);
    for i in 0..4 {
        let delta = w(top::DELTA + i);
        let d = a.sub(s[i + 4], s[i]);
        let v = a.mad(F::ONE, swap, d, F::NEG_ONE, delta);
        emit(v);
        s[i] = a.add(s[i], delta);
        s[i + 4] = a.sub(s[i + 4], delta);
    }
    s
}

/// Inputs 12, outputs 12, swap, four deltas, then S-box inputs.
#[derive(Clone, Debug, Default)]
pub struct PoseidonTop;

mod top {
    use super::*;
    pub const OUT: usize = WIDTH;
    pub const SWAP: usize = 2 * WIDTH;
    pub const DELTA: usize = SWAP + 1;
    pub const FULL: usize = DELTA + 4;
    pub const PARTIAL: usize = FULL + WIDTH * (HALF_FULL - 1);
    pub const END: usize = PARTIAL + SPLIT;
}

impl Rules for PoseidonTop {
    const NAME: &'static str = "PoseidonTop";
    const WIRES: usize = top::END;
    const CONSTANTS: usize = 0;
    const DEGREE: usize = 7;
    const CONSTRAINTS: usize = 5 + WIDTH * (HALF_FULL - 1) + SPLIT + WIDTH;

    fn constraints<A: Algebra>(a: &mut A, _c: &dyn Fn(usize) -> A::V, w: &dyn Fn(usize) -> A::V, emit: &mut dyn FnMut(A::V)) {
        let mut s = swapped::<A>(a, w, emit);
        for r in 0..HALF_FULL {
            let inputs = (r > 0).then(|| std::array::from_fn(|i| w(top::FULL + WIDTH * (r - 1) + i)));
            s = full_round(a, s, r, inputs, emit);
        }
        add_constants(a, &mut s, |i| <F as Poseidon>::FAST_PARTIAL_FIRST_ROUND_CONSTANT[i]);
        for r in 0..SPLIT {
            s = partial_round(a, s, r, Some(w(top::PARTIAL + r)), emit);
        }
        for (i, v) in s.into_iter().enumerate() {
            let v = a.sub(v, w(top::OUT + i));
            emit(v);
        }
    }

    fn generators(row: usize, _constants: &[F]) -> Vec<WitnessGeneratorRef<F, D>> {
        vec![WitnessGeneratorRef::new(HalfGenerator { row, bottom: false }.adapter())]
    }
}

/// Inputs 12, outputs 12, then S-box inputs; that of the first round is an input itself.
#[derive(Clone, Debug, Default)]
pub struct PoseidonBottom;

mod bottom {
    use super::*;
    pub const OUT: usize = WIDTH;
    pub const PARTIAL: usize = 2 * WIDTH;
    pub const FULL: usize = PARTIAL + (super::PARTIAL - SPLIT - 1);
    pub const END: usize = FULL + WIDTH * HALF_FULL;
}

impl Rules for PoseidonBottom {
    const NAME: &'static str = "PoseidonBottom";
    const WIRES: usize = bottom::END;
    const CONSTANTS: usize = 0;
    const DEGREE: usize = 7;
    const CONSTRAINTS: usize = (PARTIAL - SPLIT - 1) + WIDTH * HALF_FULL + WIDTH;

    fn constraints<A: Algebra>(a: &mut A, _c: &dyn Fn(usize) -> A::V, w: &dyn Fn(usize) -> A::V, emit: &mut dyn FnMut(A::V)) {
        let mut s: State<A> = std::array::from_fn(w);
        for r in SPLIT..PARTIAL {
            let input = (r > SPLIT).then(|| w(bottom::PARTIAL + r - SPLIT - 1));
            s = partial_round(a, s, r, input, emit);
        }
        for r in 0..HALF_FULL {
            let inputs = std::array::from_fn(|i| w(bottom::FULL + WIDTH * r + i));
            s = full_round(a, s, HALF_FULL + PARTIAL + r, Some(inputs), emit);
        }
        for (i, v) in s.into_iter().enumerate() {
            let v = a.sub(v, w(bottom::OUT + i));
            emit(v);
        }
    }

    fn generators(row: usize, _constants: &[F]) -> Vec<WitnessGeneratorRef<F, D>> {
        vec![WitnessGeneratorRef::new(HalfGenerator { row, bottom: true }.adapter())]
    }
}

/// The constraints of Plonky2's own gate (one row of 135 wires), in its order, for
/// `fast/prove.rs`: evaluated on many points at once.
#[derive(Clone, Debug, Default)]
pub struct PoseidonWide;

impl Rules for PoseidonWide {
    const NAME: &'static str = "PoseidonWide";
    const WIRES: usize = 135;
    const CONSTANTS: usize = 0;
    const DEGREE: usize = 7;
    const CONSTRAINTS: usize = 5 + WIDTH * (2 * HALF_FULL - 1) + PARTIAL + WIDTH;

    fn constraints<A: Algebra>(a: &mut A, _c: &dyn Fn(usize) -> A::V, w: &dyn Fn(usize) -> A::V, emit: &mut dyn FnMut(A::V)) {
        let full = top::FULL;
        let partial = full + WIDTH * (HALF_FULL - 1);
        let second = partial + PARTIAL;
        let mut s = swapped::<A>(a, w, emit);
        for r in 0..HALF_FULL {
            let inputs = (r > 0).then(|| std::array::from_fn(|i| w(full + WIDTH * (r - 1) + i)));
            s = full_round(a, s, r, inputs, emit);
        }
        add_constants(a, &mut s, |i| <F as Poseidon>::FAST_PARTIAL_FIRST_ROUND_CONSTANT[i]);
        for r in 0..PARTIAL {
            s = partial_round(a, s, r, Some(w(partial + r)), emit);
        }
        for r in 0..HALF_FULL {
            let inputs = std::array::from_fn(|i| w(second + WIDTH * r + i));
            s = full_round(a, s, HALF_FULL + PARTIAL + r, Some(inputs), emit);
        }
        for (i, v) in s.into_iter().enumerate() {
            let v = a.sub(v, w(top::OUT + i));
            emit(v);
        }
    }

    fn generators(_row: usize, _constants: &[F]) -> Vec<WitnessGeneratorRef<F, D>> {
        unreachable!("only its constraints are used")
    }
}

/// Runs a row's rounds and writes what the row records of them.
#[derive(Clone, Debug, Default)]
pub struct HalfGenerator {
    row: usize,
    bottom: bool,
}

fn native_full(s: &mut [F; WIDTH], round: usize, mut record: impl FnMut(&[F; WIDTH]) -> Result<()>) -> Result<()> {
    <F as Poseidon>::constant_layer(s, round);
    record(s)?;
    <F as Poseidon>::sbox_layer(s);
    *s = <F as Poseidon>::mds_layer(s);
    Ok(())
}

fn native_partial(s: &mut [F; WIDTH], r: usize) {
    s[0] = <F as Poseidon>::sbox_monomial(s[0]);
    if r + 1 < PARTIAL {
        s[0] += F::from_canonical_u64(<F as Poseidon>::FAST_PARTIAL_ROUND_CONSTANTS[r]);
    }
    *s = <F as Poseidon>::mds_layer(s);
}

impl SimpleGenerator<F, D> for HalfGenerator {
    fn id(&self) -> String {
        "zk-voting Poseidon half".into()
    }

    fn dependencies(&self) -> Vec<Target> {
        let swap = (!self.bottom).then_some(top::SWAP);
        (0..WIDTH).chain(swap).map(|c| Target::wire(self.row, c)).collect()
    }

    fn run_once(&self, witness: &PartitionWitness<F>, out: &mut GeneratedValues<F>) -> Result<()> {
        let get = |c: usize| witness.get_target(Target::wire(self.row, c));
        let mut set = |c: usize, v: F| out.set_target(Target::wire(self.row, c), v);
        let mut s: [F; WIDTH] = std::array::from_fn(get);
        if self.bottom {
            for r in SPLIT..PARTIAL {
                if r > SPLIT {
                    set(bottom::PARTIAL + r - SPLIT - 1, s[0])?;
                }
                native_partial(&mut s, r);
            }
            for r in 0..HALF_FULL {
                native_full(&mut s, HALF_FULL + PARTIAL + r, |s| {
                    s.iter().enumerate().try_for_each(|(i, v)| set(bottom::FULL + WIDTH * r + i, *v))
                })?;
            }
            return s.iter().enumerate().try_for_each(|(i, v)| set(bottom::OUT + i, *v));
        }
        let swap = get(top::SWAP);
        for i in 0..4 {
            let delta = swap * (s[i + 4] - s[i]);
            set(top::DELTA + i, delta)?;
            s[i] += delta;
            s[i + 4] -= delta;
        }
        for r in 0..HALF_FULL {
            native_full(&mut s, r, |s| {
                if r == 0 {
                    return Ok(());
                }
                s.iter().enumerate().try_for_each(|(i, v)| set(top::FULL + WIDTH * (r - 1) + i, *v))
            })?;
        }
        for (i, v) in s.iter_mut().enumerate() {
            *v += F::from_canonical_u64(<F as Poseidon>::FAST_PARTIAL_FIRST_ROUND_CONSTANT[i]);
        }
        for r in 0..SPLIT {
            set(top::PARTIAL + r, s[0])?;
            native_partial(&mut s, r);
        }
        s.iter().enumerate().try_for_each(|(i, v)| set(top::OUT + i, *v))
    }

    fn serialize(&self, dst: &mut Vec<u8>, _common: &CommonCircuitData<F, D>) -> IoResult<()> {
        dst.write_usize(self.row)?;
        dst.write_bool(self.bottom)
    }

    fn deserialize(src: &mut Buffer, _common: &CommonCircuitData<F, D>) -> IoResult<Self> {
        Ok(Self { row: src.read_usize()?, bottom: src.read_bool()? })
    }
}

/// Poseidon, the same function as Plonky2's. In a circuit that is too narrow for Plonky2's gate
/// it uses the two gates above.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub struct NarrowPoseidon;

impl<T: RichField> Hasher<T> for NarrowPoseidon {
    const HASH_SIZE: usize = 32;
    type Hash = HashOut<T>;
    type Permutation = PoseidonPermutation<T>;

    fn hash_no_pad(input: &[T]) -> Self::Hash {
        PoseidonHash::hash_no_pad(input)
    }

    fn two_to_one(left: Self::Hash, right: Self::Hash) -> Self::Hash {
        PoseidonHash::two_to_one(left, right)
    }
}

impl AlgebraicHasher<F> for NarrowPoseidon {
    type AlgebraicPermutation = PoseidonPermutation<Target>;

    fn permute_swapped<const E: usize>(
        inputs: Self::AlgebraicPermutation,
        swap: BoolTarget,
        b: &mut CircuitBuilder<F, E>,
    ) -> Self::AlgebraicPermutation
    where
        F: RichField + Extendable<E>,
    {
        if b.config.num_wires >= 135 || E != D {
            return PoseidonHash::permute_swapped(inputs, swap, b);
        }
        // E is D here; the compiler cannot see that a gate for one is a gate for the other.
        let b: &mut CircuitBuilder<F, D> = (b as &mut dyn std::any::Any).downcast_mut().expect("E is D");
        let first = b.add_gate(RuleGate::<PoseidonTop>::new(), vec![]);
        b.connect(swap.target, Target::wire(first, top::SWAP));
        for (i, t) in inputs.as_ref().iter().enumerate() {
            b.connect(*t, Target::wire(first, i));
        }
        let second = b.add_gate(RuleGate::<PoseidonBottom>::new(), vec![]);
        for i in 0..WIDTH {
            b.connect(Target::wire(first, top::OUT + i), Target::wire(second, i));
        }
        PoseidonPermutation::new((0..WIDTH).map(|i| Target::wire(second, bottom::OUT + i)))
    }
}

/// Plonky2's Poseidon configuration, for narrow circuits. Its proofs are checked like others.
#[derive(Copy, Clone, Debug, Default, Eq, PartialEq)]
pub struct NarrowConfig;

impl GenericConfig<D> for NarrowConfig {
    type F = F;
    type FE = <PoseidonGoldilocksConfig as GenericConfig<D>>::FE;
    type Hasher = PoseidonHash;
    type InnerHasher = NarrowPoseidon;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gates::testing::{broken, check_gate};
    use plonky2::field::types::{PrimeField64, Sample};
    use plonky2::iop::witness::PartialWitness;

    #[test]
    fn the_rules_are_consistent() {
        check_gate::<PoseidonTop>();
        check_gate::<PoseidonBottom>();
    }

    /// The two rows compute Plonky2's permutation, swapped or not, and record nothing else:
    /// changing any wire of a right row is noticed.
    #[test]
    fn two_rows_are_poseidon() {
        let config = plonky2::plonk::circuit_data::CircuitConfig { num_wires: 80, ..Default::default() };
        for swap in [false, true] {
            let mut b = CircuitBuilder::<F, D>::new(config.clone());
            let x = b.add_virtual_targets(WIDTH);
            let s = b.add_virtual_bool_target_safe();
            let out = NarrowPoseidon::permute_swapped(PoseidonPermutation::new(x.iter().copied()), s, &mut b);
            b.register_public_inputs(out.as_ref());
            let data = b.build::<NarrowConfig>();
            let mut v: [F; WIDTH] = std::array::from_fn(|_| F::rand());
            let mut pw = PartialWitness::new();
            pw.set_target_arr(&x, &v).unwrap();
            pw.set_bool_target(s, swap).unwrap();
            let proof = data.prove(pw).unwrap();
            if swap {
                let (l, r) = v.split_at_mut(4);
                l.swap_with_slice(&mut r[..4]);
            }
            assert_eq!(proof.public_inputs, F::poseidon(v));
            data.verify(proof).unwrap();
        }
    }

    /// On any wires, right or wrong, the same values in the same order as Plonky2's gate.
    #[test]
    fn the_wide_rules_are_plonky2s() {
        use plonky2::gates::gate::Gate;
        use plonky2::gates::poseidon::PoseidonGate;
        use plonky2::plonk::vars::EvaluationVarsBaseBatch;
        let (n, h) = (24, HashOut::<F>::rand());
        let w = F::rand_vec(135 * n);
        let vars = EvaluationVarsBaseBatch::new(n, &[], &w, &h);
        let library = PoseidonGate::<F, D>::new().eval_unfiltered_base_batch(vars);
        assert_eq!(RuleGate::<PoseidonWide>::new().eval_unfiltered_base_batch(vars), library);
    }

    #[test]
    fn every_wire_counts() {
        fn check<R: Rules>(w: Vec<F>) {
            assert_eq!(broken::<R>(&[], &w), Vec::<usize>::new());
            for i in 0..R::WIRES {
                let mut bad = w.clone();
                bad[i] += F::ONE;
                assert!(!broken::<R>(&[], &bad).is_empty(), "{} wire {i}", R::NAME);
            }
        }
        // Work out both rows by the constraints themselves: each names one wire's right value.
        let mut first = vec![F::ZERO; PoseidonTop::WIRES];
        for (i, w) in first.iter_mut().enumerate().take(WIDTH) {
            *w = F::from_canonical_usize(i * i + 1);
        }
        first[top::SWAP] = F::ONE;
        let mut s: [F; WIDTH] = first[..WIDTH].try_into().unwrap();
        for i in 0..4 {
            first[top::DELTA + i] = s[i + 4] - s[i];
            s.swap(i, i + 4);
        }
        for r in 0..HALF_FULL {
            native_full(&mut s, r, |s| {
                if r > 0 {
                    let at = top::FULL + WIDTH * (r - 1);
                    first[at..at + WIDTH].copy_from_slice(s);
                }
                Ok(())
            })
            .unwrap();
        }
        for (i, v) in s.iter_mut().enumerate() {
            *v += F::from_canonical_u64(<F as Poseidon>::FAST_PARTIAL_FIRST_ROUND_CONSTANT[i]);
        }
        for r in 0..SPLIT {
            first[top::PARTIAL + r] = s[0];
            native_partial(&mut s, r);
        }
        first[top::OUT..top::OUT + WIDTH].copy_from_slice(&s);
        let mut second = vec![F::ZERO; PoseidonBottom::WIRES];
        second[..WIDTH].copy_from_slice(&s);
        for r in SPLIT..PARTIAL {
            if r > SPLIT {
                second[bottom::PARTIAL + r - SPLIT - 1] = s[0];
            }
            native_partial(&mut s, r);
        }
        for r in 0..HALF_FULL {
            native_full(&mut s, HALF_FULL + PARTIAL + r, |s| {
                let at = bottom::FULL + WIDTH * r;
                second[at..at + WIDTH].copy_from_slice(s);
                Ok(())
            })
            .unwrap();
        }
        second[bottom::OUT..bottom::OUT + WIDTH].copy_from_slice(&s);
        let mut x: [F; WIDTH] = first[..WIDTH].try_into().unwrap();
        (0..4).for_each(|i| x.swap(i, i + 4));
        assert_eq!(s.map(|v| v.to_canonical_u64()), F::poseidon(x).map(|v| v.to_canonical_u64()));
        check::<PoseidonTop>(first);
        check::<PoseidonBottom>(second);
    }
}
