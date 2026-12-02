// NOT FOR PROFIT - civic public good, not a commercial product.
//
// The Groth16 batch circuit over BN254. It verifies the last Plonky2 proof of a batch (the
// BN254-Poseidon wrap of the commitment proof, see ../src/wrap.rs) and has exactly one public
// input: the 253-bit commitment ZkVotingRollup passes to IBatchVerifier, recombined from the
// Plonky2 proof's eight 32-bit public words (big-endian word order).
//
// The Plonky2 verifier key is a constant of this circuit, not a witness, so a proof of any
// other Plonky2 circuit cannot satisfy it.

package main

import (
	"math/big"

	"github.com/consensys/gnark/frontend"
	"github.com/consensys/gnark/std/rangecheck"

	gl "zk-voting/prover-wrapper/plonky2verifier/goldilocks"
	"zk-voting/prover-wrapper/plonky2verifier/types"
	"zk-voting/prover-wrapper/plonky2verifier/variables"
	"zk-voting/prover-wrapper/plonky2verifier/verifier"
)

type BatchCircuit struct {
	Proof        variables.Proof
	PublicInputs []gl.Variable
	Commitment   frontend.Variable `gnark:",public"`

	verifierData variables.VerifierOnlyCircuitData `gnark:"-"`
	common       types.CommonCircuitData           `gnark:"-"`
}

func (c *BatchCircuit) Define(api frontend.API) error {
	v := verifier.NewVerifierChip(api, c.common)
	v.Verify(c.Proof, c.PublicInputs, c.verifierData)

	// commitment = sum of word_i * 2^(32 (7 - i)), each word below 2^32.
	rc := rangecheck.New(api)
	two32 := new(big.Int).Lsh(big.NewInt(1), 32)
	acc := frontend.Variable(0)
	for i := 0; i < 8; i++ {
		rc.Check(c.PublicInputs[i].Limb, 32)
		acc = api.Add(api.Mul(acc, two32), c.PublicInputs[i].Limb)
	}
	api.AssertIsEqual(acc, c.Commitment)
	return nil
}

type Fixture struct {
	Common       types.CommonCircuitData
	VerifierData variables.VerifierOnlyCircuitData
	Proof        variables.ProofWithPublicInputs
	Commitment   *big.Int
}

func loadFixture(dir string) Fixture {
	common := types.ReadCommonCircuitData(dir + "/common_circuit_data.json")
	vd := variables.DeserializeVerifierOnlyCircuitData(types.ReadVerifierOnlyCircuitData(dir + "/verifier_only_circuit_data.json"))
	p := variables.DeserializeProofWithPublicInputs(types.ReadProofWithPublicInputs(dir + "/proof_with_public_inputs.json"))
	commitment := new(big.Int)
	for _, w := range p.PublicInputs[:8] {
		commitment.Lsh(commitment, 32)
		commitment.Add(commitment, toBig(w.Limb))
	}
	return Fixture{Common: common, VerifierData: vd, Proof: p, Commitment: commitment}
}

// The circuit shape, with the verifier key baked in.
func (f Fixture) circuit() *BatchCircuit {
	return &BatchCircuit{
		Proof:        f.Proof.Proof,
		PublicInputs: f.Proof.PublicInputs,
		verifierData: f.VerifierData,
		common:       f.Common,
	}
}

func (f Fixture) assignment() *BatchCircuit {
	return &BatchCircuit{Proof: f.Proof.Proof, PublicInputs: f.Proof.PublicInputs, Commitment: f.Commitment}
}

func toBig(v frontend.Variable) *big.Int {
	switch x := v.(type) {
	case *big.Int:
		return x
	case big.Int:
		return &x
	case uint64:
		return new(big.Int).SetUint64(x)
	case int:
		return big.NewInt(int64(x))
	default:
		panic("unexpected public input type")
	}
}
