# Prover of the v2 rollup

**NOT FOR PROFIT** - civic public good. Not a commercial product.

**Status: works end to end on test chains, not audited by anybody else.** What it proves and why is in
[ROLLUP-V2](../../docs/proposals/ROLLUP-V2.md); how an operator runs it in
[L2](../docs/L2.md#the-v2-rollup-zkvotingrollupv2).

Rust, Plonky2 1.1 over the Goldilocks field, ballots on ecGFp5. No trusted setup anywhere.

```bash
npm run prover:build      # from voting_node: the operator's prover, for this machine's processor
npm run prover:test       # all tests, about 2 minutes on 4 cores
npm run prover:measure    # what this machine can do
npm run ballot:build      # what voters and guardians run, as WebAssembly
npm run ballot:build -- --record                # … after a change to it: the hash that browsers demand
cargo run --release --bin l1_fixture            # after a change to a circuit: new keys and test proofs for L1
cargo run --release --bin l1_fixture -- --check # do the contracts have the keys of these circuits?
```

## From a ballot to L1

```
voter's device          operator, any number of machines                              L1
──────────────          ───────────────────────────────                               ──
ballot proof   ──►  step: 44 ballots  ─┐
                    step: 44 ballots  ─┼─ wrap ─┐
                    step: 44 ballots  ─┘        ├─ join ─ … ─ batch ─ last layer ──►  FriBatchVerifier
                    publish the count ── wrap ──┘                                     (two parts)
L1's requests  ──►  step: one request ── wrap ──┘
```

Every arrow is a proof that the next proof checks. A step says: "on this L2, at this time, the
running value goes from *before* to *after*"; joins check that they chain; the batch circuit turns
the first and last value into the one number that L1 rebuilds from its own data.

| File | What is in it |
| --- | --- |
| `src/config.rs` | Types, and **all security settings in one place** |
| `src/voter.rs` | The ballot proof: on the roll, one number per election, one choice per question, well encrypted. Zero-knowledge |
| `src/state.rs` | The L2 state and what each step does to it, computed natively; `L2State::replay` rebuilds it from L1's data |
| `src/steps.rs` | One circuit for each kind of step: ballots, publishing a count, and the four requests |
| `src/aggregate.rs` | Joins steps in any number, and the batch circuit |
| `src/forced.rs` | A ballot that goes to L1 past the operator |
| `src/guardian.rs`, `src/tally.rs` | Making the guardians' key, opening sums, and the proof of a result |
| `src/last.rs` | The last layer, with Keccak, for `FriVerifier.sol`; writes the contracts' verifying keys |
| `src/pipeline.rs` | A batch's work spread over workers, here or on other machines |
| `src/service.rs`, `src/bin/zkv_prover.rs` | The operator's service: state, waiting ballots, batches. JSON lines on stdin and stdout; `l2/rollup/prover.mjs` is its client |
| `src/gates/` | Four gates of our own: point addition and selection on ecGFp5, SHA-256, Poseidon in narrow rows |
| `src/fast/` | The two hot places of Plonky2's prover, rewritten for speed |
| `src/ecgfp5.rs`, `src/curve.rs`, `src/sha.rs`, `src/gadgets.rs`, `src/wire.rs` | The curve (natively and in circuits), hashes, helpers, JSON forms |
| `client/` | What voters and guardians run on their devices. Its only import is random numbers |

## What to know before changing something

- **Checks belong to exactly one side.** L1 checks a request before it takes it (key in the group,
  layout, times, a forced ballot's proof); the circuits check everything else. `state::Request` lists
  what they rely on. Every request must have a proof whatever is in it, or one could stop the L2.
- **Point addition is complete.** Coordinates are (x, u) of the group of ecGFp5's author, whose one
  formula has no exceptions. Do not bring in affine formulas with special cases: that is how a crafted
  ballot could freeze the old design.
- **A new circuit needs a test of what has no proof.** The tests change each input of each step and
  expect a refusal (`tests/steps.rs`), and each wire of our gates (`every_wire_counts`).
- **`src/fast` cannot make a wrong proof valid**: Plonky2's own verifier has the last word, in the
  tests and before anything leaves a worker. A mistake there costs time.
- **After any change to a circuit** the keys in `FriVerifyingKeys.sol` are others: run `l1_fixture`, then
  the contracts' tests. A deployed contract keeps its keys; an L2 moves by `adoptVersion`.
- The last layer may use only Plonky2's standard gates, the ones `Plonky2Gates.sol` has.

## Speed

Numbers and the machine they are from are in
[ROLLUP-V2 §9](../../docs/proposals/ROLLUP-V2.md#9-speed-and-cost-measured). What they come from, compared with
the first version (0.45 ballots a second on the same machine):

- ballots 2,410 rows each to check instead of 16,000: point addition in a gate of its own, two options
  in one ciphertext, narrow rows with few queries for the ballot proof, no update of single leaves
  (a batch's nullifiers go into the tree together);
- 8 bytes a ballot on L1 instead of 70, hashed once for a thousand ballots;
- Poseidon on 2 (WebAssembly), 4 (AVX2) or 8 (AVX-512) states at once, and constraints evaluated on whole
  vectors.

Build for the processor that runs it (`npm run prover:build` does): with AVX-512 it is 1.5 times as fast
as with AVX2, and without either it is slower again. What is left is mostly hashing (some 60% of a step);
other memory allocators made no difference.
