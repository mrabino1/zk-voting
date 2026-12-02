// NOT FOR PROFIT - civic public good, not a commercial product.

package main

import (
	"math/big"
	"testing"

	"github.com/consensys/gnark-crypto/ecc"
	"github.com/consensys/gnark/test"

	gl "zk-voting/prover-wrapper/plonky2verifier/goldilocks"
)

// testdata/batch is a real batch proof from ../src/bin/wrap_fixture.rs (Plonky2 1.1).
func TestABatchProofSolvesTheCircuit(t *testing.T) {
	f := loadFixture("testdata/batch")
	if err := test.IsSolved(f.circuit(), f.assignment(), ecc.BN254.ScalarField()); err != nil {
		t.Fatal(err)
	}
}

func TestAWrongCommitmentIsRefused(t *testing.T) {
	f := loadFixture("testdata/batch")
	a := f.assignment()
	a.Commitment = new(big.Int).Add(f.Commitment, big.NewInt(1))
	if test.IsSolved(f.circuit(), a, ecc.BN254.ScalarField()) == nil {
		t.Fatal("a wrong commitment was accepted")
	}
}

func TestATamperedProofIsRefused(t *testing.T) {
	f := loadFixture("testdata/batch")
	a := f.assignment()
	a.Proof.OpeningProof.PowWitness = gl.NewVariable(uint64(12345))
	if test.IsSolved(f.circuit(), a, ecc.BN254.ScalarField()) == nil {
		t.Fatal("a tampered proof was accepted")
	}
}
