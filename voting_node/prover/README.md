# Batch validity prover (Plonky2)

**NOT FOR PROFIT** - civic public good. Not a commercial product.

**Status: experimental, not wired into the operator or L1.** This is the first piece of option B
in [`docs/proposals/batch-validity-circuit.md`](../../docs/proposals/batch-validity-circuit.md):
Lighter's approach, Plonky2 recursion over the Goldilocks field, with the **hybrid** state
chosen on 2026-12-02:

- L2 state trees (elections, nullifiers, later the roll) use **Goldilocks Poseidon**, which is
  native and cheap in Plonky2.
- Ballots and tallies stay **exponential ElGamal on Baby Jubjub**, so the guardian DKG and the L1
  result check (`BabyJub.sol`, `finalizeResult`) do not change.

## What it proves today

`ChunkCircuit(slots)` applies up to `slots` BALLOT ops to the state root, in order. For each:

1. The election leaf is in the state tree (depth 32, keyed by election id).
2. The election is open and `start <= timestamp < cutoff`.
3. The ballot commitment is non-zero.
4. The nullifier's current value is proven in the election's nullifier tree (depth 256, the
   254-bit nullifier as eight 32-bit limbs). Zero means a first ballot (count + 1); otherwise it
   is a revote (count unchanged).
5. The commitment is written, the leaf is updated, and the new state root is computed.
6. The op is appended to a running ops hash (the pubdata commitment).

`AggregationCircuit` verifies two proofs of the level below and checks they chain
(`left.newRoot == right.prevRoot`, `left.opsOut == right.opsIn`, same timestamp). Folding
pairwise gives one root proof for a batch.

Public inputs of every proof: `prevRoot(4) newRoot(4) opsIn(4) opsOut(4) timestamp`.

`src/state.rs` is the native model and witness builder; every rule there is a rule the circuit
proves.

## Not yet proven (in order)

1. **Voter proof verification.** Eligibility (roll membership without revealing which entry) and
   the one-hot ballot are the voter's proof, made in the browser and verified recursively here.
2. **Accumulator update.** Adding each ballot's Baby Jubjub ciphertexts to the election's sum
   (minus the old vector on a revote) needs non-native BN254 arithmetic in-circuit.
3. Priority ops: CREATE_ELECTION, REGISTER, DISQUALIFY, FORCED_BALLOT, CLOSE.
4. The L1 commitment (sha256 of pubdata, or blobs) instead of the Poseidon ops hash.
5. **Groth16 wrap** of the root proof (gnark) so `ZkVotingRollup` can verify it with the existing
   `IBatchVerifier` (one public input). This step needs a phase-2 ceremony for the wrapper circuit.
6. Switch the operator's trees (`l2/rollup/trees.mjs`) and `StateTree.sol` / `DesertVerifier` to
   Goldilocks Poseidon. That is a contract change for the maintainers.

## Measured (4-thread cloud container, 2026-12-02)

| Circuit | Rows | Prove |
| --- | --- | --- |
| Chunk, 16 ballots | 2^14 | 1.5 s |
| Chunk, 64 ballots | 2^16 | 6.6 s |
| Chunk, 128 ballots | 2^17 | 12.6 s |
| Aggregation (2 proofs) | 2^14 | 1.5 s |

About **100 ms of proving per ballot** on 4 threads, about 1,000 rows per ballot. Most of that is
the depth-256 nullifier path, proved twice (old and new). An indexed nullifier tree of depth ~32
would cut it about 4x. These figures leave out items 1 and 2 above, which will add to the
per-ballot cost.

Throughput grows with provers: chunks prove in parallel on separate machines, and the
aggregation tree adds about 1.5 s per level (log2 of the chunk count). Proof latency sets how
long until settlement, not how many ballots fit in a block.

## Run

Needs the pinned nightly in `rust-toolchain.toml` (Plonky2 uses `#![feature(specialization)]`).

```bash
cargo test --release                              # 9 tests
cargo run --release --bin bench -- 16 8           # slots per chunk, chunks (power of two)
```
