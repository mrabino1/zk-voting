# Batch validity prover (Plonky2)

**NOT FOR PROFIT** - civic public good. Not a commercial product.

**Status: experimental, not wired into the operator or L1 yet.** This is option B of
[`docs/proposals/batch-validity-circuit.md`](../../docs/proposals/batch-validity-circuit.md):
Lighter's approach, Plonky2 recursion over the Goldilocks field, **all Goldilocks** (chosen
2026-12-02):

- L2 state trees (elections, rolls, nullifiers) use Goldilocks Poseidon.
- Ballots are exponential ElGamal on **ecGFp5** (Pornin, ePrint 2022/274), a curve over
  GF(p^5) that is native to Plonky2. L1 will verify a tally proof rather than checking the
  guardians' decryption on Baby Jubjub itself (step 6).

## Pieces

| File | Job |
| --- | --- |
| `src/ecgfp5.rs` | Native curve: GF(p^5) square root, affine group law, the prime group order n (tested: prime, inside the Hasse bound, kills the generator and random points), a derived generator |
| `src/ecgfp5_gadget.rs` | In-circuit curve: GF(p^5) arithmetic, witnessed inverses, point add/double, comb tables for `k G`, a 4-bit windowed `k P` |
| `src/voter.rs` | The **voter proof** (zero-knowledge, made by the voter) and native ballot helpers |
| `src/state.rs` | Native state model and witness builder; every rule there is a rule the circuit proves |
| `src/circuit.rs` | Chunk circuit (ballots, each with its voter proof verified by recursion) and the aggregation circuit |

### Voter proof

Public: domain (chain and rollup), election id, eligible root, nullifier (eight 32-bit limbs),
ballot commitment, election key = Poseidon(joint key, option count).

It proves, without revealing who or what:

1. `Poseidon(trapdoor, secret)` is in the election's roll (depth 20).
2. The nullifier is the canonical 32-bit split of `Poseidon(secret, election id, domain)`.
3. For each option `i < count` (2 to 8): `c1 = r_i G`, `c2 = m_i G + r_i PK`, with `m` one-hot,
   and the joint key on the curve.
4. The commitment is `Poseidon(count, c1 and c2 of each option, zeros past the count)`.

### Chunk circuit

For each active slot: verify the voter proof and bind it to this deployment, this election, the
election's roll and its key; then the election is open, `start <= timestamp < cutoff`, the
nullifier's old value is proven in the election's nullifier tree (zero means a first ballot,
otherwise a revote), the commitment is written, the count updated, the leaf and state root
recomputed, and the op appended to the running ops hash. Inactive slots carry a valid dummy
voter proof and change nothing.

The slot also updates the election's **encrypted tally**. The accumulator holds one ElGamal sum
per option, starting at `(G, PK)` (an encryption of 0, so no sum is ever the identity). The
circuit checks the ballot's ciphertexts against the voter's commitment, and on a revote checks
the old ciphertexts against the commitment stored under the nullifier, then sets
`A_i := A_i - old_i + new_i` for each used option. Decryption gives `A2 - s A1 = (votes) G`.

### Aggregation circuit

Verifies two proofs of the level below and checks they chain (roots, ops hashes, timestamp,
domain). Folding pairwise gives one root proof per batch.

Public inputs of chunk and aggregation proofs: `prevRoot(4) newRoot(4) opsIn(4) opsOut(4)
timestamp domain(4)`.

## Measured (4-thread cloud container, 2026-12-02)

| Step | Rows | Time |
| --- | --- | --- |
| Voter proof, any option count up to 8 (zero-knowledge) | 2^16 | 7.3 s |
| Chunk of 8 ballots (voter proofs verified, tally updated) | 2^16 | 6.8 s (0.86 s per ballot) |
| Aggregation of two proofs | 2^14 | 1.5 s |

The voter proof is the browser's cost; phones will be slower than this container, so it is the
next thing to shrink (a circuit sized to the election's option count would roughly halve it for
2 to 4 options). On the operator side, verifying each voter proof is about 0.7 of the 0.8 s per
ballot. Chunks prove in parallel on separate machines, and the aggregation tree adds about 1.5 s
per level, so throughput grows with prover machines while latency stays a few seconds per level.

## Not yet proven (in order)

1. ~~Voter proof verification.~~ Done.
2. ~~Accumulator.~~ Done.
3. Priority ops: CREATE_ELECTION, REGISTER, DISQUALIFY, FORCED_BALLOT, CLOSE.
4. The L1 batch commitment instead of the Poseidon ops hash.
5. Groth16 wrap of the root proof so `ZkVotingRollup` can verify it.
6. Operator, browser, guardian tooling and contracts switched to Goldilocks Poseidon and ecGFp5,
   with L1 verifying a tally proof.

## Run

Needs the pinned nightly in `rust-toolchain.toml` (Plonky2 uses `#![feature(specialization)]`).

```bash
cargo test --release                      # 29 tests (curve, gadget, voter, batch)
cargo run --release --bin bench -- 8 4    # slots per chunk, chunks (power of two)
```
