# Groth16 wrapper (Go, gnark)

**NOT FOR PROFIT** - civic public good. Not a commercial product.

> **BN254 is insecure (Ethereum Foundation, 2026-12-06), including against classical attackers.**
> A Groth16 proof from this wrapper is forgeable, so it must not settle a real election. Keep it
> for tests only and do not run a ceremony for it. See
> [`docs/audit/2026-12-06-bn254-advisory.md`](../../../docs/audit/2026-12-06-bn254-advisory.md) and the replacement options in
> [`docs/proposals/L1-PROOF-VERIFICATION.md`](../../../docs/proposals/L1-PROOF-VERIFICATION.md).

Turns a batch's last Plonky2 proof into one BN254 Groth16 proof with **one public input**: the
253-bit commitment `ZkVotingRollup` gives its batch verifier (`../README.md`, "The L1
commitment").

```
batch proof ──► commitment circuit ──► BN254-Poseidon wrap (../src/wrap.rs) ──► this circuit (Groth16)
  (Plonky2,          (Plonky2,              (Plonky2 with BN254 Merkle            (BN254 R1CS,
   Goldilocks)        Goldilocks)            hashes, 2^13 rows)                     ~5.6M constraints)
```

The circuit verifies the wrap proof with a vendored copy of Succinct Labs'
[gnark-plonky2-verifier](https://github.com/succinctlabs/gnark-plonky2-verifier) v0.1.0
(`plonky2verifier/`, MIT, licence kept) and checks that the proof's eight 32-bit public words
recombine to the public commitment. The Plonky2 verifier key is a circuit constant, so no other
Plonky2 circuit's proof can satisfy it.

## Patches to the vendored verifier

That verifier targets Plonky2 0.1; this repository uses Plonky2 1.1. Three differences, each
marked `zk-voting patch` in the code:

1. **Transcript.** Plonky2 1.0 absorbs the FRI parameters before anything else
   (`FriParams::observe`). The Rust side exports the absorbed elements as
   `fri_params_transcript` in `common_circuit_data.json`; the challenger absorbs them first.
2. **Root of unity.** `plonky2_field` 1.0 uses `7277203076849721926` as the 2^32-th root of
   unity (0.1 used `1753635133440165772`).
3. **Coset generator.** `plonky2_field` 1.0 uses `14293326489335486720` (0.1 used `7`).

With these, the challenges and every gate's constraints match Plonky2 1.1 exactly (checked
gate by gate while porting), and `go test` solves the circuit for a real batch proof.

## Run

```bash
go test ./...                           # solves for testdata/batch; refuses a wrong commitment and a tampered proof
go run . check testdata/batch           # the same, with timings
go run . setup testdata/batch keys      # UNTRUSTED local Groth16 setup + BatchGroth16Verifier.sol
go run . prove testdata/batch keys      # Groth16 proof, verified, written to keys/proof.json
```

`testdata/batch` comes from `cargo run --release --bin wrap_fixture -- wrapper/testdata/batch`
in `..`.

`setup` is **not a ceremony**: whoever runs it knows the toxic waste and could forge proofs.
A deployment needs a phase-2 ceremony on this circuit (the repository's ceremony tooling is
for Circom/snarkjs; gnark has its own MPC setup). `keys/` is ignored by git; the proving key is
about 1.4 GB.

gnark's range checks use its commitment extension (BSB22), so a proof carries, besides the eight
Groth16 coordinates, one commitment point and its proof of knowledge (`proof.json`). The
exported Solidity verifier (gnark v0.11) takes all three:
`verifyProof(uint256[8] proof, uint256[2] commitments, uint256[2] commitmentPok, uint256[1] input)`.
gnark v0.9's template dropped them, which is why the wrapper pins v0.11. `IBatchVerifier`
(`uint256[8]`) therefore changes to take `bytes` in step 6.

## Measured (4-thread cloud container, 2026-12-02)

| Step | Time | Memory |
| --- | --- | --- |
| Compile (5.78M constraints) | 30 s | |
| Untrusted setup | 11.5 min (once per circuit) | about 10 GB peak; proving key 1.4 GB |
| Groth16 proof | 36 s | |
| On-chain `verifyProof` (Foundry, exported verifier, real batch proof) | 343,248 gas | |

The on-chain check deployed the exported `BatchGroth16Verifier.sol` and verified `keys/proof.json`;
a wrong commitment and a tampered proof both revert. The verifier hashes the commitment point
to a field element with keccak256 mod r, so `prove` uses Keccak-256 as gnark's hash-to-field
(gnark's own warning about SHA-256 does not match its v0.11 template). `proof.json` is gnark's
`MarshalSolidity` encoding split into the contract's arguments.
