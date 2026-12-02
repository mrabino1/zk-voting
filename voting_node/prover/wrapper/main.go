// NOT FOR PROFIT - civic public good, not a commercial product.
//
// Groth16 wrapper for ZK-Voting batch proofs.
//
//	go run . check <fixture dir>              compile, count constraints, solve (and refuse a wrong commitment)
//	go run . setup <fixture dir> <keys dir>   UNTRUSTED local Groth16 setup + Solidity verifier (not a ceremony)
//	go run . prove <fixture dir> <keys dir>   Groth16 proof of a batch, verified, written as JSON
//
// A fixture dir holds the three JSON files ../src/wrap.rs exports.

package main

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"golang.org/x/crypto/sha3"
	"math/big"
	"os"
	"path/filepath"
	"time"

	"github.com/consensys/gnark-crypto/ecc"
	"github.com/consensys/gnark/backend"
	"github.com/consensys/gnark/backend/groth16"
	groth16bn254 "github.com/consensys/gnark/backend/groth16/bn254"
	"github.com/consensys/gnark/constraint"
	"github.com/consensys/gnark/frontend"
	"github.com/consensys/gnark/frontend/cs/r1cs"
	"github.com/consensys/gnark/test"

	gl "zk-voting/prover-wrapper/plonky2verifier/goldilocks"
)

func compile(f Fixture) constraint.ConstraintSystem {
	t := time.Now()
	cs, err := frontend.Compile(ecc.BN254.ScalarField(), r1cs.NewBuilder, f.circuit())
	must(err)
	fmt.Printf("compiled: %d constraints in %s\n", cs.GetNbConstraints(), time.Since(t).Round(time.Second))
	return cs
}

func must(err error) {
	if err != nil {
		panic(err)
	}
}

func check(dir string) {
	f := loadFixture(dir)
	fmt.Println("commitment:", f.Commitment)
	t := time.Now()
	must(test.IsSolved(f.circuit(), f.assignment(), ecc.BN254.ScalarField()))
	fmt.Println("solved in", time.Since(t).Round(time.Second))
	wrong := f.assignment()
	wrong.Commitment = new(big.Int).Add(f.Commitment, big.NewInt(1))
	if test.IsSolved(f.circuit(), wrong, ecc.BN254.ScalarField()) == nil {
		panic("a wrong commitment was accepted")
	}
	fmt.Println("a wrong commitment is refused")
	tampered := f.assignment()
	tampered.Proof.OpeningProof.PowWitness = gl.NewVariable(uint64(12345))
	if test.IsSolved(f.circuit(), tampered, ecc.BN254.ScalarField()) == nil {
		panic("a tampered proof was accepted")
	}
	fmt.Println("a tampered proof is refused")
}

func setup(dir, keys string) {
	f := loadFixture(dir)
	cs := compile(f)
	t := time.Now()
	pk, vk, err := groth16.Setup(cs)
	must(err)
	fmt.Println("UNTRUSTED setup (not a ceremony) in", time.Since(t).Round(time.Second))
	must(os.MkdirAll(keys, 0o755))
	pkf, err := os.Create(filepath.Join(keys, "batch.pk"))
	must(err)
	_, err = pk.WriteTo(pkf)
	must(err)
	pkf.Close()
	vkf, err := os.Create(filepath.Join(keys, "batch.vk"))
	must(err)
	_, err = vk.WriteTo(vkf)
	must(err)
	vkf.Close()
	sol, err := os.Create(filepath.Join(keys, "BatchGroth16Verifier.sol"))
	must(err)
	must(vk.ExportSolidity(sol))
	sol.Close()
	fmt.Println("wrote", keys)
}

type ProofJSON struct {
	Commitment    string    `json:"commitment"`
	Proof         [8]string `json:"proof"`
	Commitments   []string  `json:"commitments"`
	CommitmentPok [2]string `json:"commitmentPok"`
}

func prove(dir, keys string) {
	f := loadFixture(dir)
	w, err := frontend.NewWitness(f.assignment(), ecc.BN254.ScalarField())
	must(err)
	cs := compile(f)
	pk := groth16.NewProvingKey(ecc.BN254)
	pkf, err := os.Open(filepath.Join(keys, "batch.pk"))
	must(err)
	_, err = pk.ReadFrom(pkf)
	must(err)
	vk := groth16.NewVerifyingKey(ecc.BN254)
	vkf, err := os.Open(filepath.Join(keys, "batch.vk"))
	must(err)
	_, err = vk.ReadFrom(vkf)
	must(err)

	t := time.Now()
	// The exported Solidity verifier hashes the commitment to a field element with keccak256 mod r.
	proof, err := groth16.Prove(cs, pk, w, backend.WithProverHashToFieldFunction(sha3.NewLegacyKeccak256()))
	must(err)
	fmt.Println("Groth16 proof in", time.Since(t).Round(time.Second))
	pub, err := w.Public()
	must(err)
	must(groth16.Verify(proof, vk, pub, backend.WithVerifierHashToFieldFunction(sha3.NewLegacyKeccak256())))
	fmt.Println("verified against the commitment", f.Commitment)

	// gnark's own Solidity encoding: Ar, Bs, Krs (256 bytes), a 4-byte commitment count, the
	// commitment points (64 bytes each), then the commitments' proof of knowledge (64 bytes).
	raw := proof.(*groth16bn254.Proof).MarshalSolidity()
	word := func(b []byte) string { return new(big.Int).SetBytes(b).String() }
	out := ProofJSON{Commitment: f.Commitment.String()}
	for i := 0; i < 8; i++ {
		out.Proof[i] = word(raw[32*i : 32*i+32])
	}
	n := int(binary.BigEndian.Uint32(raw[256:260]))
	at := 260
	for i := 0; i < 2*n; i++ {
		out.Commitments = append(out.Commitments, word(raw[at:at+32]))
		at += 32
	}
	out.CommitmentPok = [2]string{word(raw[at : at+32]), word(raw[at+32 : at+64])}
	if at+64 != len(raw) {
		panic("unexpected Solidity proof encoding")
	}
	b, _ := json.MarshalIndent(out, "", "  ")
	must(os.WriteFile(filepath.Join(keys, "proof.json"), b, 0o644))
	fmt.Println("wrote", filepath.Join(keys, "proof.json"))
}

func main() {
	if len(os.Args) < 3 {
		fmt.Println("usage: check <fixture> | setup <fixture> <keys> | prove <fixture> <keys>")
		os.Exit(2)
	}
	switch os.Args[1] {
	case "check":
		check(os.Args[2])
	case "setup":
		setup(os.Args[2], os.Args[3])
	case "prove":
		prove(os.Args[2], os.Args[3])
	default:
		fmt.Println("unknown command", os.Args[1])
		os.Exit(2)
	}
}
