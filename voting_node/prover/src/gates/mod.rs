//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Custom gates. A gate's rules are written once, over any `Algebra`: the prover evaluates them
//! on packed base-field values, the verifier on extension values, and a recursive verifier as
//! circuit targets, so the three can never disagree.
//!
//! None of these gates may appear in a circuit that L1 verifies directly: `Plonky2Gates.sol`
//! knows Plonky2's standard gates only. `keccak_wrap.rs` checks its gate set.

pub mod ec;
pub mod poseidon;
pub mod sha;

use std::fmt::Debug;
use std::marker::PhantomData;
use std::simd::Simd;

use plonky2::field::extension::Extendable;

use plonky2::field::goldilocks_field::GoldilocksField;
use plonky2::field::packed::PackedField;
use plonky2::field::types::Field;
use plonky2::gates::gate::Gate;
use plonky2::gates::packed_util::PackedEvaluableBase;
use plonky2::gates::util::StridedConstraintConsumer;
use plonky2::hash::poseidon::Poseidon;
use plonky2::iop::ext_target::ExtensionTarget;
use plonky2::iop::generator::WitnessGeneratorRef;
use plonky2::plonk::circuit_builder::CircuitBuilder;
use plonky2::plonk::circuit_data::CommonCircuitData;
use plonky2::plonk::vars::{EvaluationTargets, EvaluationVars, EvaluationVarsBaseBatch, EvaluationVarsBasePacked};
use plonky2::util::serialization::{Buffer, IoResult};

pub use crate::config::{D, F};
type FE = <F as Extendable<D>>::Extension;

/// What a gate's rules are written over.
pub trait Algebra {
    type V: Copy;
    fn constant(&mut self, c: u64) -> Self::V;
    /// c0 a b + c1 c
    fn mad(&mut self, c0: F, a: Self::V, b: Self::V, c1: F, c: Self::V) -> Self::V;
    /// c0 a + b
    fn scale_add(&mut self, c0: F, a: Self::V, b: Self::V) -> Self::V;

    fn add(&mut self, a: Self::V, b: Self::V) -> Self::V {
        self.scale_add(F::ONE, a, b)
    }
    /// a - b
    fn sub(&mut self, a: Self::V, b: Self::V) -> Self::V {
        self.scale_add(F::NEG_ONE, b, a)
    }
    fn mul(&mut self, a: Self::V, b: Self::V) -> Self::V;
    /// a b + c
    fn mul_add(&mut self, a: Self::V, b: Self::V, c: Self::V) -> Self::V {
        self.mad(F::ONE, a, b, F::ONE, c)
    }
    /// Poseidon's matrix.
    fn poseidon_mds(&mut self, s: &[Self::V; 12]) -> [Self::V; 12] {
        std::array::from_fn(|r| {
            let start = self.constant(0);
            (0..12).fold(start, |acc, i| {
                let diagonal = if i == 0 { <F as Poseidon>::MDS_MATRIX_DIAG[r] } else { 0 };
                let c = F::from_canonical_u64(<F as Poseidon>::MDS_MATRIX_CIRC[i] + diagonal);
                self.scale_add(c, s[(i + r) % 12], acc)
            })
        })
    }
}

pub struct Native<T>(PhantomData<T>);
impl<T: Field + From<F>> Algebra for Native<T> {
    type V = T;
    fn constant(&mut self, c: u64) -> T {
        T::from(F::from_canonical_u64(c))
    }
    fn mad(&mut self, c0: F, a: T, b: T, c1: F, c: T) -> T {
        T::from(c0) * a * b + T::from(c1) * c
    }
    fn scale_add(&mut self, c0: F, a: T, b: T) -> T {
        T::from(c0) * a + b
    }
    fn mul(&mut self, a: T, b: T) -> T {
        a * b
    }
}

pub struct Packed<P>(PhantomData<P>);
impl<P: PackedField<Scalar = F>> Algebra for Packed<P> {
    type V = P;
    #[inline(always)]
    fn constant(&mut self, c: u64) -> P {
        P::from(F::from_canonical_u64(c))
    }
    #[inline(always)]
    fn mad(&mut self, c0: F, a: P, b: P, c1: F, c: P) -> P {
        let ab = a * b;
        let ab = if c0 == F::ONE { ab } else { ab * c0 };
        if c1 == F::ONE {
            ab + c
        } else if c1 == F::NEG_ONE {
            ab - c
        } else {
            ab + c * c1
        }
    }
    #[inline(always)]
    fn scale_add(&mut self, c0: F, a: P, b: P) -> P {
        if c0 == F::ONE {
            a + b
        } else if c0 == F::NEG_ONE {
            b - a
        } else {
            a * c0 + b
        }
    }
    #[inline(always)]
    fn mul(&mut self, a: P, b: P) -> P {
        a * b
    }
    #[inline(always)]
    fn poseidon_mds(&mut self, s: &[P; 12]) -> [P; 12] {
        match P::WIDTH {
            8 => mds_lanes::<P, 8>(s),
            4 => mds_lanes::<P, 4>(s),
            _ => mds_lanes::<P, 1>(s),
        }
    }
}

/// `fast::hash::mds` on packed values of N elements.
#[inline(always)]
fn mds_lanes<P: PackedField<Scalar = F>, const N: usize>(s: &[P; 12]) -> [P; 12] {
    let lanes = s.map(|v| Simd::from_array(std::array::from_fn(|k| v.as_slice()[k].0)));
    crate::fast::hash::mds::<N>(&lanes).map(|v| *P::from_slice(&v.to_array().map(GoldilocksField)))
}

pub struct InCircuit<'a>(pub &'a mut CircuitBuilder<F, D>);
impl Algebra for InCircuit<'_> {
    type V = ExtensionTarget<D>;
    fn constant(&mut self, c: u64) -> Self::V {
        self.0.constant_extension(FE::from(F::from_canonical_u64(c)))
    }
    fn mad(&mut self, c0: F, a: Self::V, b: Self::V, c1: F, c: Self::V) -> Self::V {
        self.0.arithmetic_extension(c0, c1, a, b, c)
    }
    fn scale_add(&mut self, c0: F, a: Self::V, b: Self::V) -> Self::V {
        let one = self.0.one_extension();
        self.0.arithmetic_extension(c0, F::ONE, a, one, b)
    }
    fn mul(&mut self, a: Self::V, b: Self::V) -> Self::V {
        self.0.mul_extension(a, b)
    }
    /// One row of Plonky2's gate for it.
    fn poseidon_mds(&mut self, s: &[Self::V; 12]) -> [Self::V; 12] {
        <F as Poseidon>::mds_layer_circuit(self.0, s)
    }
}

/// A gate given by its rules.
pub trait Rules: Clone + Debug + Default + Send + Sync + 'static {
    const NAME: &'static str;
    const WIRES: usize;
    const CONSTANTS: usize;
    const DEGREE: usize;
    const CONSTRAINTS: usize;
    /// Independent operations in one row (`CircuitBuilder::find_slot`).
    const OPS: usize = 1;

    /// Emit every constraint (zero when the row is right). `c` and `w` read constants and wires.
    fn constraints<A: Algebra>(a: &mut A, c: &dyn Fn(usize) -> A::V, w: &dyn Fn(usize) -> A::V, emit: &mut dyn FnMut(A::V));

    /// One generator per operation, in order.
    fn generators(row: usize, constants: &[F]) -> Vec<WitnessGeneratorRef<F, D>>;
}

#[derive(Clone, Debug, Default)]
pub struct RuleGate<R>(PhantomData<R>);

impl<R: Rules> RuleGate<R> {
    pub fn new() -> Self {
        Self(PhantomData)
    }
}

impl<R: Rules> Gate<F, D> for RuleGate<R> {
    fn id(&self) -> String {
        format!("zk-voting {}", R::NAME)
    }

    fn serialize(&self, _dst: &mut Vec<u8>, _common: &CommonCircuitData<F, D>) -> IoResult<()> {
        Ok(())
    }

    fn deserialize(_src: &mut Buffer, _common: &CommonCircuitData<F, D>) -> IoResult<Self> {
        Ok(Self::new())
    }

    fn eval_unfiltered(&self, vars: EvaluationVars<F, D>) -> Vec<FE> {
        let mut out = Vec::with_capacity(R::CONSTRAINTS);
        R::constraints(
            &mut Native::<FE>(PhantomData),
            &|i| vars.local_constants[i],
            &|i| vars.local_wires[i],
            &mut |v| out.push(v),
        );
        out
    }

    fn eval_unfiltered_base_batch(&self, vars: EvaluationVarsBaseBatch<F>) -> Vec<F> {
        self.eval_unfiltered_base_batch_packed(vars)
    }

    fn eval_unfiltered_circuit(&self, b: &mut CircuitBuilder<F, D>, vars: EvaluationTargets<D>) -> Vec<ExtensionTarget<D>> {
        let mut out = Vec::with_capacity(R::CONSTRAINTS);
        R::constraints(
            &mut InCircuit(b),
            &|i| vars.local_constants[i],
            &|i| vars.local_wires[i],
            &mut |v| out.push(v),
        );
        out
    }

    fn generators(&self, row: usize, constants: &[F]) -> Vec<WitnessGeneratorRef<F, D>> {
        R::generators(row, constants)
    }

    fn num_wires(&self) -> usize {
        R::WIRES
    }
    fn num_constants(&self) -> usize {
        R::CONSTANTS
    }
    fn degree(&self) -> usize {
        R::DEGREE
    }
    fn num_constraints(&self) -> usize {
        R::CONSTRAINTS
    }
    fn num_ops(&self) -> usize {
        R::OPS
    }
}

impl<R: Rules> PackedEvaluableBase<F, D> for RuleGate<R> {
    fn eval_unfiltered_base_packed<P: PackedField<Scalar = F>>(
        &self,
        vars: EvaluationVarsBasePacked<P>,
        mut yield_constr: StridedConstraintConsumer<P>,
    ) {
        R::constraints(
            &mut Packed::<P>(PhantomData),
            &|i| vars.local_constants[i],
            &|i| vars.local_wires[i],
            &mut |v| yield_constr.one(v),
        );
    }
}

#[cfg(test)]
pub(crate) mod testing {
    use super::*;
    use plonky2::field::types::Sample;
    use plonky2::gates::gate_testing::{test_eval_fns, test_low_degree};
    use plonky2::hash::hash_types::HashOut;
    use plonky2::plonk::config::PoseidonGoldilocksConfig;

    /// Plonky2's own gate tests: the rules have the stated degree and count, and the prover's,
    /// the verifier's and the recursive verifier's evaluations agree.
    pub fn check_gate<R: Rules>() {
        test_low_degree::<F, _, D>(RuleGate::<R>::new());
        test_eval_fns::<F, PoseidonGoldilocksConfig, _, D>(RuleGate::<R>::new()).unwrap();
        // The packed path on more points than one vector holds.
        let g = RuleGate::<R>::new();
        let n = 19;
        let (w, c) = (F::rand_vec(n * R::WIRES), F::rand_vec(n * R::CONSTANTS));
        let h = HashOut::rand();
        let batch = g.eval_unfiltered_base_batch(EvaluationVarsBaseBatch::new(n, &c, &w, &h));
        for i in 0..n {
            let pick = |v: &[F], k: usize| (0..k).map(|j| FE::from(v[j * n + i])).collect::<Vec<_>>();
            let (wires, consts) = (pick(&w, R::WIRES), pick(&c, R::CONSTANTS));
            let one = g.eval_unfiltered(EvaluationVars { local_constants: &consts, local_wires: &wires, public_inputs_hash: &h });
            for (j, v) in one.iter().enumerate() {
                assert_eq!(FE::from(batch[j * n + i]), *v);
            }
        }
    }

    /// Which constraints a row of wires breaks.
    pub fn broken<R: Rules>(constants: &[F], wires: &[F]) -> Vec<usize> {
        let mut out = Vec::new();
        let mut i = 0;
        R::constraints(&mut Native::<F>(PhantomData), &|k| constants[k], &|k| wires[k], &mut |v: F| {
            if v != F::ZERO {
                out.push(i);
            }
            i += 1;
        });
        assert_eq!(i, R::CONSTRAINTS);
        out
    }
}
