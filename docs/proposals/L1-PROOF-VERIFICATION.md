# Proposal: verifying batch proofs on L1 after BN254

**NOT FOR PROFIT** — civic public good, not a commercial product.

Status: **A chosen by the maintainer, 2026-12-08** (`johnson128-r8`), and built.
§5 (defence in depth) still needs a decision. It replaced the BN254 Groth16 verifier, withdrawn by
[the BN254 advisory](../audit/2026-12-06-bn254-advisory.md).

> **As built on 2026-12-23** ([ROLLUP-V2](./ROLLUP-V2.md)): the last layer has 2^12 rows and three
> challenges for the permutation argument. A proof has 158,232 bytes and comes **in two parts** of
> 83 KB (6.7 and 5.1 million gas), so that it fits public transactions; the private builder or the
> weaker proof that this document weighs for its size are not needed. The tables below are the
> measurements that the choice was made with.

## 1. The question

The prover's last proof is a Plonky2 proof (FRI over Goldilocks, hashes only). Until now it was
re-proved with BN254 Poseidon trees (`src/wrap.rs`) and wrapped in a BN254 Groth16 proof
(`wrapper/`) so that L1 paid 343,248 gas. BN254 is now insecure, so the wrap must change.
Two ways remain:

- **A. Direct.** L1 verifies the Plonky2 (FRI) proof itself, with Keccak-256 Merkle trees.
  Hashes only: secure against classical and (as far as hashes are) quantum attackers, no
  trusted setup.
- **B. BLS12-381 Groth16.** Keep the wrap and move it to BLS12-381 (128-bit classical
  security, EIP-2537 precompiles, live since Pectra). This is what Succinct is doing for SP1 as a
  short-term fix. Cheap on L1, but it still needs a ceremony and is not quantum-resistant.

## 2. Measured

Prover side: `cargo run --release --bin l1_probe` (`voting_node/prover/src/bin/l1_probe.rs`).
It proves a one-op batch through the commitment circuit, then re-proves the commitment proof in a
last layer with Keccak Merkle trees and transcript, at several FRI settings, and counts what a
verifier must hash and compute. Gas side:
`forge test --match-path "test/gas/*" --evm-version prague -vv`
(`smart-contracts/test/gas/L1VerificationGas.t.sol`). 4-thread cloud container, 2026-12-08.

### Unit costs (Foundry, Prague)

| Operation | Gas |
| --- | --- |
| Keccak Merkle compression (two 32-byte nodes) | 188 |
| Keccak over a 1080-byte opened leaf | 314 (0.29 per byte) |
| Goldilocks quadratic-extension multiply-add | 243 |
| BLS12-381 pairing check, 4 pairs / 2 pairs | 168,462 / 103,262 |
| BLS12-381 G1 MSM, 2 terms / 3 terms | 23,164 / 30,917 |

The pairing figures match EIP-2537's price (32,600 · k + 37,700) and pass with real generator
points, so the encodings are right.

### A. Direct verification, last layer (2^13 rows, 13 gates)

"Conjectured" bits are Plonky2's own count (`rate_bits × queries + pow_bits`), which relies on
FRI's proximity-gap conjecture up to capacity. "Johnson" bits count half a bit per rate bit per
query, which does not depend on that conjecture. Prove time is for this layer alone, added to
every batch.

| Setting | Digest | Rate bits | Queries | Bits (conj. / Johnson) | Proof | Prove | Merkle | FRI arithmetic | Calldata | Estimated total |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Plonky2 default | 25 B | 3 | 28 | 100 / 58 | 121 KB | 0.8 s | 0.32M | 5.2M | 1.9M | 8.5–10.5M |
| conj128-r3 | 32 B | 3 | 38 | 130 / 73 | 178 KB | 0.8 s | 0.43M | 7.1M | 2.8M | 11.4–13.4M |
| **conj128-r6** | 32 B | 6 | 19 | 130 / 73 | 103 KB | 3.1 s | 0.28M | 3.6M | 1.7M | **6.5–8.5M** |
| **conj128-r8** | 32 B | 8 | 14 | 128 / 72 | 84 KB | 22 s | 0.24M | 2.6M | 1.3M | **5.2–7.2M** |
| **johnson128-r8** | 32 B | 8 | 28 | 240 / 128 | 160 KB | 18 s | 0.47M | 5.2M | 2.6M | **9.3–11.3M** |

How the total is built (gas):

- **Measured:** Merkle = compressions × 188; leaves = bytes × 0.29; FRI arithmetic =
  (opened values + interpolation steps) × 243, counted from the real proof. That count is
  conservative: opened base-field values need a base × extension multiply (two `mulmod`s, not
  five), and interpolation can be done in O(arity) per step rather than arity².
- **Calldata:** 16 per nonzero byte (proof bytes are 99.5 % nonzero). For these sizes the
  standard price exceeds the EIP-7623 floor once execution is counted.
- **Not measured:** evaluating the 123 gate constraints and the permutation argument at ζ,
  the Keccak transcript, and decoding. Estimated at 1–3M gas, which gives the range.

Every setting fits under the 2^24 (16.7M) gas cap per transaction (EIP-7825), so one batch
verifies in one transaction. The cost does not grow with the batch: the last layer is the same
size whatever the batch holds, so a 1,024-ballot batch costs the same as a 32-ballot one.

### B. BLS12-381 Groth16

| | Gas |
| --- | --- |
| Precompiles, plain Groth16, one public input (MSM 2 + 4 pairs) | 191,626 |
| Precompiles, gnark with BSB22 commitment (MSM 3 + 4 pairs + 2 pairs) | 302,641 |
| Calldata (8 G1/G2 words become 512 bytes on BLS12-381, plus 256 for BSB22) | ~12,000 |
| Estimated total, with decoding and the hash-to-field | **~330–360k** |

Not built: the wrapper circuit on BLS12-381. Its in-circuit Goldilocks arithmetic does not
depend on the outer curve, but `wrap.rs`'s BN254 Poseidon becomes a Poseidon over BLS12-381's
scalar field, gnark-plonky2-verifier's BN254-specific parts must be ported, and gnark's Solidity
export targets BN254 only, as far as we know, so the verifier contract would be written by hand.
A phase-2 ceremony is still needed.

## 3. Comparison

| | A. Direct (FRI, Keccak) | B. BLS12-381 Groth16 |
| --- | --- | --- |
| L1 gas per batch | 5–11M (setting-dependent) | ~0.35M |
| Classical security of this layer | 128 bits (Johnson setting), or 128 conjectured with half the proof. The recursion layers below it are at about 100 conjectured, 58 Johnson, and bound the whole (R-08, [review of 2026-12-23](../../voting_node/docs/audit/whole-repo/2026-12-23-WholeRepo-Audit-ClaudeCode.md#6-v2-rollup-and-prover)) | ~128 bits |
| Quantum | Hash-based; no known break | Broken by Shor (discrete log, pairings) |
| Trusted setup | None | Phase-2 ceremony |
| Extra prover time per batch | 3–22 s | Groth16 prove (BN254 was 36 s) + setup 11 min once |
| New code | Solidity FRI verifier (~1–2k lines), Keccak last layer (done in `l1_probe`) | BLS12-381 port of the Go wrapper, hand-written verifier |
| Migrates again later | No | Yes, to reach the Ethereum Foundation's 2027 post-quantum target |
| Audit surface | One verifier, standard primitives | gnark + ported verifier + ceremony |

## 4. Recommendation

**A, with `johnson128-r8` as the default and `conj128-r8` as an option.**

- Elections are not latency-sensitive, so batches can be large and infrequent. At ~10M gas per
  batch, a 1,024-ballot batch is about 10k gas per ballot; the BN254 path paid 343k per batch.
- The Johnson setting does not lean on the proximity-gap conjecture. Since the risk being
  addressed is a cryptographic assumption failing, the parameters should not rest on another
  unproven one. `conj128-r8` halves the proof and the gas if that trade is wanted later; the
  verifier contract can take its FRI parameters as constructor constants.
- No ceremony, and nothing to migrate when Ethereum moves to post-quantum security.
- Keep **B** only as a fallback if a measured Solidity verifier comes in far above the 16.7M cap.

Forced ballots (ROLLUP-V2 §5) use the same verifier on the voter proof's last layer.

## 5. Defence in depth (needs a decision on the contract)

The BN254 advisory asks rollups to "re-examine their defence in depth", and Succinct recommends
"permissioned proof submission, challenge windows or multi-proving". `ZkVotingRollup` fixes its
verifiers at deployment with no upgrade path and no pause, so a broken proof system cannot be
swapped. Proposed, not implemented (contract changes need the maintainer's approval):

1. **Challenge window before results are final.** A proven TALLY becomes final only after a
   delay (for example 7 days). During it, a guardian quorum can freeze the result, which then
   needs a second, independent proof. Elections can afford the delay.
2. **Verifier migration plan.** A documented procedure to deploy a new rollup with a new
   verifier and carry state over from the last executed root, the same path as desert mode.
3. **Proof submission by the operator only** during the first deployments, as SP1 suggests.

## 6. Order of work

1. ~~Prover: a Keccak last layer with fixed FRI parameters and an export of the proof.~~ Done:
   `voting_node/prover/src/keccak_wrap.rs` (`johnson128-r8`, 32-byte Keccak digests), proof
   encoded as 159,528 bytes.
2. ~~Contracts: `FriBatchVerifier`.~~ Done: `smart-contracts/src/verifiers/fri/` (Plonky2 1.1's
   verifier for this one circuit shape, gates and FRI in Yul). `test/FriBatchVerifier.t.sol`
   checks the public-input hash, every Fiat-Shamir challenge and all 123 gate constraints
   against the prover's own values, accepts two real proofs, and rejects tampered ones.
   **Measured: about 7.5M gas of execution plus about 2.55M of calldata, about 10.1M per batch**,
   inside the estimate above and under the 16.7M transaction cap. By phase: public-input hash
   0.18M, transcript 1.3M, vanishing polynomial and gates 1.4M, FRI (28 queries) 4.2M.
3. ~~Switch the pipeline, the prover service and `ZkVotingRollup` to it.~~ Done:
   `IBatchVerifier.verifyProof(bytes, uint256)` and `ZkVotingRollup.verifyBatch(batch, bytes)`;
   the pipeline ends in the Keccak last layer and the service's `seal` returns the proof bytes
   (`l2/rollup/prover.mjs`); `script/Deploy.s.sol` deploys `FriBatchVerifier`. The fixtures now
   come from the service with the default shape, so the compiled-in key is the production one.
   What this does not do: the rollup still computes the v1 batch commitment, which is not the
   one the prover proves (ROLLUP-V2 §2), so no real batch can settle until the v2 contracts land
   (ROLLUP-V2 step 3). `Deploy.s.sol` is local-only until then.
4. ~~Forced ballots on the same verifier.~~ Done: `voting_node/prover/src/forced.rs` re-proves a
   voter proof to expose one claim value (ROLLUP-V2 §5, amended) and wraps it in a last layer of
   the batch's shape; `FriForcedBallotVerifier` is `FriVerifier` with that key and
   `ForcedBallotClaim.sol` rebuilds the claim on L1. Measured: about 7.7M gas of execution plus
   2.55M of calldata; the service's `force_prove` makes the proof in about 20 s. `forceBallot`
   itself is v1 (it queues a payload hash) and switches with the v2 contracts.
5. ~~Delete the BN254 wrapper, `bn254.rs`, `Groth16Verifier.sol`.~~ Done, with `wrap.rs`,
   `wrap_fixture` and the `ark-bn254` dependency. Not deleted: the v1 circom path. The running
   app still makes and checks v1 voter proofs with it (off chain); it goes when the browser
   moves to the Plonky2 voter proof (ROLLUP-V2 §1).
