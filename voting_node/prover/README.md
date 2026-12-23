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
| `src/circuit.rs` | Ballot chunk circuit (each ballot's voter proof verified by recursion) and the aggregation circuit (same circuit twice, or a priority lane joined to a ballot lane) |
| `src/priority.rs` | Priority circuit: CREATE_ELECTION, REGISTER, DISQUALIFY, CLOSE and rejected FORCED_BALLOT |
| `src/gadgets.rs` | Shared circuit helpers (trees, leaf hash, commitments, comparisons) |
| `src/sha256.rs` | SHA-256 in-circuit (bit-level), checked against the `sha2` crate |
| `src/commitment.rs` | The final circuit: verifies a batch proof and exposes the L1 commitment |
| `src/pipeline.rs` | The whole batch with a fixed shape (default: 4 priority ops, 4 chunks of 8 ballots), so one final circuit and one L1 verifying key cover every batch; it also builds the forced-ballot prover |
| `src/service.rs`, `src/bin/zkv_prover.rs` | The operator's **prover service**: state, queues and the pipeline behind a JSON-lines protocol on stdin/stdout; `l2/rollup/prover.mjs` is its Node client |
| `src/keccak_wrap.rs` | The **last layer L1 verifies**: re-proves a final proof with Keccak-256 trees and transcript at `johnson128-r8` (its queries give 128 bits without FRI's conjecture; the layers below it use Plonky2's defaults, about 100 bits with the conjecture and 58 without, see R-08 in [the review](../docs/audit/whole-repo/2026-12-23-WholeRepo-Audit-ClaudeCode.md#6-v2-rollup-and-prover)), encodes it for `FriVerifier.sol`, and generates the verifying keys |
| `src/forced.rs` | **Forced ballots**: re-proves a voter proof to expose one claim value (deployment, election, eligible root, nullifier, commitment, election key) and wraps it in a last layer of the batch's shape, for `FriForcedBallotVerifier.sol` |
| `src/bin/l1_fixture.rs` | Runs the prover service (default shape) through an election (four batches, one of them applying a forced ballot from L1), and writes `smart-contracts/test/fixtures/l1/` and `FriBatchVerifierConstants.sol`; `--check` only compares the verifying keys |
| `src/bin/l1_probe.rs` | Measures a Keccak last layer for direct L1 verification at several FRI settings (`docs/proposals/L1-PROOF-VERIFICATION.md`) |

### Voter proof

Public: domain (chain and rollup), election id, eligible root, nullifier (eight 32-bit limbs),
ballot commitment, election key = Poseidon(joint key, option count, question starts), where
the question-starts byte is the ballot layout (`BallotLayout.sol`: bit `i` set when option `i`
opens a question).

It proves, without revealing who or what:

1. `Poseidon(trapdoor, secret)` is in the election's roll (depth 20).
2. The nullifier is the canonical 32-bit split of `Poseidon(secret, election id, domain)`.
3. For each option `i < count` (2 to 8): `c1 = r_i G`, `c2 = m_i G + r_i PK`, with `m` 0 or 1,
   exactly one 1 **per question** (a running count reset at each question start, which must be
   1 at each question's last option), a well-formed layout (bit 0 set, every question at least
   two options, no start past the count), and the joint key on the curve.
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

### Priority circuit

Applies L1 queue ops in order, same public inputs as a ballot chunk:

- **CREATE_ELECTION**: the slot in the state tree is empty; the new leaf has the config, window
  (`start < cutoff`, 32-bit), key (on the curve, 2 to 8 options in a well-formed layout of
  1 to 4 questions, bound into the election key), an empty roll, members and
  nullifier tree, the accumulator at `(G, PK)`, no ballots, status open.
- **REGISTER**: each election also keeps a members tree keyed by commitment. A new commitment is
  appended to the roll at `rollSize` and marked registered; a known or disqualified one changes
  nothing, as the operator does today.
- **DISQUALIFY**: the commitment is marked disqualified; if it was registered, its roll entry
  becomes 0, so no voter proof can use it.
- **CLOSE**: status closed; the ops record carries the ballot count and the accumulator.
- **FORCED_BALLOT, rejected**: only when the election is not open (state unchanged). An accepted
  forced ballot goes through the ballot lane with its voter proof, recorded as forced.

**Open design issue.** A forced ballot whose voter proof is *invalid* can be neither applied nor
provably rejected (a proof cannot show that another proof is invalid). Today the operator just
reports it as rejected. Under validity proofs that request would block the queue, so L1 must
filter such requests before queueing them (for example a bond the operator can claim by showing
the payload hash, or the forced path checking something cheaper). This is part of step 6.

### Aggregation circuit

Verifies two proofs and checks they chain (roots, ops hashes, timestamp, domain). Folding
ballot chunks pairwise gives a ballot lane; `build_pair` joins the priority lane to it, so a
batch is one proof: priority ops first, then ballots.

Public inputs of chunk, priority and aggregation proofs: `prevRoot(4) newRoot(4) opsIn(8)
opsOut(8) timestamp domain(4)`; the ops chain is SHA-256, as eight 32-bit words.

### The L1 commitment (what `ZkVotingRollup` must compute in step 6)

Every op adds a fixed-layout record to a SHA-256 chain, `ops = sha256(ops || record)`, starting
at 32 zero bytes. L1 rebuilds the records from pubdata as it parses them. Integers are
big-endian; a Goldilocks element is 8 bytes; a digest is its 4 elements (32 bytes); a nullifier
is its 8 limbs as 4 bytes each; a point is its 10 elements (80 bytes).

| Record | Bytes | Layout |
| --- | --- | --- |
| BALLOT / accepted FORCED_BALLOT | 70 | `type(0x04 or 0x05) id(4) nullifier(32) commitment(32) forced(1)` |
| CREATE_ELECTION | 134 | `0x01 id(4) configHash(32) start(4) cutoff(4) options(1) questionStarts(1) jointKey(80)` and 7 zero bytes |
| REGISTER (one per commitment) | 134 | `0x02 id(4) commitment(32)` then zeros |
| DISQUALIFY | 134 | `0x03 id(4) commitment(32) reason(2)` then zeros |
| CLOSE | 134 | `0x06 id(4) ballotCount(4) accumulatorDigest(32)` then zeros |
| FORCED_BALLOT rejected | 134 | `0x05 id(4) nullifier(32) commitment(32) accepted(1)=0` then zeros |

Within a batch the priority ops come first, then the ballots. The final proof exposes, as eight
32-bit words,

```
commitment = sha256(prevRoot(32) newRoot(32) batchNumber(8) timestamp(8) chainId(8)
                    rollup(20) ops(32)) & (2^253 - 1)
```

and it checks the ops chain started at zero and the batch's domain is
`Poseidon(chainId, rollup as five 32-bit limbs)`, so a proof cannot be replayed on another
deployment. CLOSE records the accumulator's digest; the operator publishes the 16 points for
the guardians, and the tally proof (step 6) checks them against that digest.
`state::batch_commitment` is the reference implementation.

## Measured (4-thread cloud container, 2026-12-02)

| Step | Rows | Time |
| --- | --- | --- |
| Voter proof, any layout up to 8 options in 1 to 4 questions (zero-knowledge) | 2^16 | 7.3 s |
| Chunk of 8 ballots (voter proofs, tally, SHA-256 records) | 2^17 | 13.6 s (1.7 s per ballot) |
| Priority circuit, 4 ops | 2^16 | about 6 s |
| Aggregation of two proofs | 2^14 | 1.5 s |
| Final commitment circuit | 2^14 | about 2 s |

The SHA-256 records doubled the per-ballot cost (two compressions per ballot). Hashing a
chunk's records in one message, or posting pubdata as EIP-4844 blobs, would cut that. The
voter proof is the browser's cost; phones will be slower than this container, so it is the
next thing to shrink (a circuit sized to the election's option count would roughly halve it for
2 to 4 options). On the operator side, verifying each voter proof is about 0.7 of the 0.8 s per
ballot. Chunks prove in parallel on separate machines, and the aggregation tree adds about 1.5 s
per level, so throughput grows with prover machines while latency stays a few seconds per level.

## Not yet proven (in order)

1. ~~Voter proof verification.~~ Done.
2. ~~Accumulator.~~ Done.
3. ~~Priority ops.~~ Done (see the open design issue above).
4. ~~The L1 batch commitment.~~ Done (spec above; the contract adopts it in step 6).
5. ~~L1 proof.~~ Done: direct FRI verification on L1
   ([`docs/proposals/L1-PROOF-VERIFICATION.md`](../../docs/proposals/L1-PROOF-VERIFICATION.md),
   option A). The pipeline and the prover service end in the Keccak last layer
   (`src/keccak_wrap.rs`), which `FriBatchVerifier.sol` checks; forced ballots use the same
   verifier code with their own key (`src/forced.rs`, `FriForcedBallotVerifier.sol`). The
   BN254 Groth16 wrap that came before is deleted: **BN254 is insecure** (Ethereum Foundation,
   2026-12-06).
6. Operator, browser, guardian tooling and contracts switched to Goldilocks Poseidon and ecGFp5,
   with L1 verifying a tally proof.

## Prover service

`zkv_prover --chain-id <id> --rollup <0x address> [--state-log file] [--shape 4,8,4] [--test-helpers]` builds the
circuits (only the default shape matches the verifying key compiled into `FriBatchVerifier`), prints `{"ready": true}` and then answers one JSON request per line:

| Op | Does |
| --- | --- |
| `create`, `register`, `disqualify`, `close`, `forced_reject` | queue an L1 priority op (validated against the state plus the queue) |
| `ballot` | check a voter proof (valid, this deployment, this election, matching ciphertexts) and queue it |
| `seal` | apply up to one batch (priority ops first), prove it down to the Keccak last layer, return roots, ops chain, commitment, the op records and `proof` (the bytes `verifyBatch` takes, also written to `out_dir/proof.bin`) |
| `force_prove` | check a ballot as `ballot` does, then prove it for L1's forced-ballot path: returns the claim fields and `proof` |
| `status` | state root, batch count, queue sizes |
| `voter_prove`, `identity`, `test_key` | what a voter's browser and the guardians compute. They take a secret, so the service refuses them unless it was started with `--test-helpers` (tests only) |

Applied ops go to the state log (mode 0600), which a restart replays. A ballot that no longer fits
at seal time (window over, roll changed) is dropped and reported, and when nothing else is left
`seal` answers `"batch_number": null` instead of proving an empty batch. If proving a batch fails, the
service goes back to the state before it, so the same batch can be sealed again. One ballot waits
per nullifier: the last one.

**What the circuit cannot add, the service refuses.** The point-addition gadget has no case for
adding a point to itself or to its negative. A voter can aim for that by choosing the ElGamal
randomness. The service checks every sum before it accepts a ballot into a batch, drops one that
cannot be proved ("encrypt it again with fresh randomness") and carries on. It cannot do that for
a **forced** ballot: L1 has already queued it, and the queue is strict. Until the circuit covers
that case, one crafted forced ballot stops a v2 rollup. This is one of the reasons v2 is not for
deployment: see R-01 in
[the review](../docs/audit/whole-repo/2026-12-23-WholeRepo-Audit-ClaudeCode.md#6-v2-rollup-and-prover). `l2/rollup/test/prover.test.mjs`
runs an election through it (about 2 minutes with a small shape).

## Run

Needs the pinned nightly in `rust-toolchain.toml` (Plonky2 uses `#![feature(specialization)]`).

```bash
cargo test --release                              # fast tier: every rule and refusal (about 3 minutes on 4 cores)
cargo test --release -- --include-ignored         # full tier: adds aggregation, the lane join and the verifying-key check (about 6 minutes)
cargo run --release --bin l1_fixture -- --check   # are the committed L1 verifying keys current? (about 75 s, no proving)
cargo run --release --bin l1_fixture              # regenerate the L1 fixtures and verifying keys (about 10 minutes)
cargo run --release --bin bench -- 8 4            # slots per chunk, chunks (power of two)
```

**Tests in two tiers.** The default run covers every circuit rule and refusal. Tests that build
extra circuits (the aggregation levels, the priority/ballot join, the whole default pipeline)
are `#[ignore]`d and run with `--include-ignored`: run the full tier before merging a circuit
change.

**After any circuit change**, run `l1_fixture` and commit what it writes
(`smart-contracts/test/fixtures/l1/` and `FriBatchVerifierConstants.sol`): L1 verifies against
those keys. `l1_fixture -- --check` and the full tier's
`the_committed_verifying_keys_match_the_circuits` fail while they are stale.
