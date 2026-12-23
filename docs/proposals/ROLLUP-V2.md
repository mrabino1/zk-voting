# Proposal: ZkVotingRollup v2 (Plonky2 validity proofs, ecGFp5 ballots)

**NOT FOR PROFIT** — civic public good, not a commercial product.

Status: **spec, 2026-12-02, approved direction; implementation in progress.** It turns the
prover in `voting_node/prover` (steps 1–6.1, merged) into a deployable rollup. It replaces
`smart-contracts/docs/ROLLUP.md` where they differ, once implemented. Decisions taken by the
maintainer on 2026-12-02: Lighter's approach (Plonky2, Groth16 wrap), all Goldilocks (ecGFp5
ballots), guardian checks proved in the batch, forced ballots checked on L1 when submitted.

> **Amended 2026-12-08: BN254 is insecure** (Ethereum Foundation, 2026-12-06), including against
> classical attackers. Every "Groth16" below meant Groth16 over BN254 and is withdrawn: the batch
> verifier and the forced-ballot verifier are chosen again in
> [`L1-PROOF-VERIFICATION.md`](./L1-PROOF-VERIFICATION.md). The rest of this spec (Goldilocks
> state, ecGFp5 ballots, the commitment, records, guardian ops) is unaffected. See
> [`docs/audit/2026-12-06-bn254-advisory.md`](../audit/2026-12-06-bn254-advisory.md).

## 1. What changes and why

| | v1 (today) | v2 |
| --- | --- | --- |
| State hash | Poseidon over BN254 | Goldilocks Poseidon (Plonky2's) |
| Ballot curve | Baby Jubjub | ecGFp5 (native to Plonky2) |
| Batch proof | `MockBatchVerifier` (none exists) | Plonky2 batch → Groth16, one public input |
| Guardian ceremony checks | on L1 (Baby Jubjub maths in Solidity) | in the batch proof; L1 keeps deadlines and bookkeeping |
| Result check | on L1 (`finalizeResult`, Chaum-Pedersen on Baby Jubjub) | in the batch proof (a TALLY op); L1 stores the proven counts |
| Forced ballot | payload hash queued; operator self-reports validity | voter proof checked on L1 (Groth16) before queueing |
| Guardian identity | Baby Jubjub key, Schnorr-signed calls | Ethereum address (`msg.sender`, or EIP-712 signature for relayed calls) |

ecGFp5 arithmetic costs millions of gas in the EVM, so nothing on L1 touches the curve. L1 keeps
everything that is time, money or authority (deadlines, roles, the queue, bonds, desert mode)
and checks one Groth16 proof per batch (343,248 gas measured).

## 2. Batch commitment

As implemented in `voting_node/prover/src/commitment.rs` and `state::batch_commitment`:

```
ops_0 = 0^32;  ops_{i+1} = sha256(ops_i || record_i)          (records in pubdata order)
commitment = sha256(prevRoot(32) newRoot(32) batchNumber(8) timestamp(8) chainId(8)
                    rollup(20) ops(32)) & (2^253 - 1)
```

State roots are Goldilocks digests: 4 canonical elements, 8 bytes each, big-endian (32 bytes).
`commitBatch` rebuilds every record from pubdata while parsing it (one sha256 precompile call
per record), checks priority records against the queue, and stores the commitment.
`verifyBatch(batch, bytes proof)` calls `IBatchVerifier.verifyProof(bytes proof, uint256 commitment)`;
the production verifier is `FriBatchVerifier`, which checks the prover's Keccak last layer
directly (159,528 bytes; [`L1-PROOF-VERIFICATION.md`](./L1-PROOF-VERIFICATION.md)). The gnark
Groth16 wrapper this paragraph first named was BN254 and is deleted.

## 3. Records

Integers big-endian; a digest 32 bytes; a nullifier 8 × 4 bytes; an ecGFp5 point 10 × 8 bytes.
Ballot records are 70 bytes; priority records 134 bytes (zero-padded body).

| Type | Record | Source |
| --- | --- | --- |
| `0x01` CREATE_ELECTION | `id(4) configHash(32) start(4) cutoff(4) options(1) questionStarts(1)` | priority (`createElection`) |
| `0x02` REGISTER | `id(4) commitment(32)` (one record per commitment) | priority |
| `0x03` DISQUALIFY | `id(4) commitment(32) reason(2)` | priority |
| `0x04` BALLOT | `id(4) nullifier(32) commitment(32) 0x00` | L2 |
| `0x05` FORCED_BALLOT | `id(4) nullifier(32) commitment(32) accepted(1)` | priority |
| `0x06` CLOSE | `id(4) ballotCount(4) accumulatorDigest(32)` | priority |
| `0x07` GUARDIAN_COMMIT | `id(4) guardian(1) commitmentsDigest(32)` | priority |
| `0x08` SHARE_REVEAL | `id(4) dealer(1) recipient(1) share(40) ok(1)` | priority |
| `0x09` KEY | `id(4) qualified(2) jointKey(80)` | priority |
| `0x0a` DECRYPT_SHARE | `id(4) guardian(1) sharesDigest(32)` | priority |
| `0x0b` TALLY | `id(4) subset(2) counts(4 × 8)` | priority |

CREATE no longer carries a key: the election leaf starts in status KEYGEN and KEY sets its
election key and opens it. (The prover's current CREATE record still carries the key; step 6.3
splits it. As built it is `type(1) id(4) config(32) start(4) cutoff(4) options(1)
questionStarts(1) jointKey(80)` and 7 zero bytes, 134 in all; the times are `uint32` on L1.)

`options` and `questionStarts` are the election's **ballot layout**, as in v1
(`smart-contracts/src/libraries/BallotLayout.sol`, ROLLUP.md "Ballot layout"): 1 to 4
choose-one questions of at least two options each, at most 8 options in all, stored as the
option count and a bitmask with bit `i` set when option `i` opens a question (bit 0 always).
`createElection(configHash, start, cutoff, questionSizes, jointKey)` takes the options per
question, checks them and emits them in `ElectionCreated`. The full ecGFp5 data of GUARDIAN_COMMIT and DECRYPT_SHARE travels in the L1
request's calldata; the record carries its Poseidon digest, which the circuit recomputes.

## 4. Guardian ceremony (k-of-n Feldman, as v1, checked in the batch)

1. **Commit.** Guardian `i` (an L1 address listed in the election config) calls
   `commitGuardian(id, C_{i,0..k-1}, pok)`. L1 checks the sender, the window and the sizes, and
   queues GUARDIAN_COMMIT with the points. The circuit checks each point is on the curve and
   in the prime-order subgroup (`n · P = O` is avoided by checking `P = 2 Q` for a witnessed
   `Q`), and the Schnorr proof of knowledge of `a_{i,0}` (Poseidon challenge), then folds the
   commitments into the leaf's committee digest.
2. **Shares** go off chain, encrypted to the recipient (ECDH on ecGFp5), as in v1.
3. **Disputes.** A recipient calls `openShareDispute(id, dealer)`; the dealer must call
   `revealShare(id, recipient, share)` within `REVEAL_WINDOW`, which queues SHARE_REVEAL. The
   circuit checks `share · G = Σ_t recipient^t · C_{dealer,t}` and records `ok`. A dealer who
   does not reveal in time, or whose reveal is not ok, is excluded on L1 (when the reveal record
   executes, or when the window expires).
4. **Key.** After the complaint window, `finalizeKey(id)` queues KEY with the qualified set
   (a bitmask L1 knows). The circuit computes `PK = Σ_{i qualified} C_{i,0}`, writes the
   election key `Poseidon(PK, options, questionStarts)` into the leaf and opens it. (As built
   today L1 computes the same key at CREATE from the 10 limbs of the joint key, the option
   count and the layout bitmask: 12 Goldilocks inputs. The voter proof exposes it, so a ballot
   proved for one layout is refused by an election with another.) The KEY record carries `PK`,
   so L1 and browsers learn it from the batch.
5. **Decryption.** After CLOSE executes, guardian `j` calls `postDecryptionShares(id, D_j, π_j)`
   with `D_{j,o} = s_j · A1_o` and Chaum-Pedersen proofs; L1 queues DECRYPT_SHARE. The circuit
   recomputes `PK_j = Σ_i Σ_t j^t C_{i,t}` from the committee digest's preimage, checks the
   proofs against the leaf's accumulator, and folds the shares into the leaf.
6. **Tally.** `finalizeResult(id, subset)` (anyone, once `k` shares are in) queues TALLY. The
   circuit uses witnessed `E_j = λ_j D_j` and checks `den_j · E_j = num_j · D_j` with the small
   integers `λ_j = num_j / den_j`, then `A2_o − Σ E_{j,o} = m_o · G` for 32-bit counts `m_o`,
   and, **for each question of the layout**, that its options' counts `m_o` sum to the ballot
   count (the voter proof makes every ballot choose exactly once per question, so this holds
   for honest totals and fails for any mis-assignment between questions). The question
   boundaries come from the leaf's `questionStarts` bits: a running sum that is checked against
   the ballot count and reset at each start bit, and checked once more after the last option. When the batch executes, L1 stores the counts and the result
   hash. Below `minBallots` L1 never queues TALLY (status `Withheld`), as in v1.

## 5. Forced ballots

> **Amended 2026-12-08:** the proof is no longer Groth16 (BN254 is insecure). As built
> (`voting_node/prover/src/forced.rs`, `FriForcedBallotVerifier.sol`, `ForcedBallotClaim.sol`):
> the voter proof is re-proved to expose `claim = sha256(chainId(8) rollup(20) electionId(4)
> eligibleRoot(32) nullifier(32) commitment(32) electionKey(32)) & (2^253 − 1)`, and wrapped in
> a Keccak last layer of the batch's shape. The circuit checks the voter proof's domain is
> Poseidon(chainId, rollup), so L1 rebuilds the claim from `block.chainid` and its own address
> instead of checking a domain. L1 verifies it with `FriVerifier`'s code under its own key
> (about 10M gas with calldata, paid by the caller). The prover service's `force_prove` makes
> the proof. The text below is otherwise unchanged.

`forceBallot(id, claim, ciphertexts, proof)`: the voter's Plonky2 proof wrapped so that its one
public value is `sha256(claim) & (2^253 − 1)`, where `claim` is the voter proof's public inputs
(domain, election, eligible root, nullifier, commitment, election key). L1 verifies it, checks
the domain is its own, and queues FORCED_BALLOT with the claim and a digest of the ciphertexts.
Only valid ballots reach the queue. ~~So none can block it.~~ **Not true** (found 2026-12-23): a
valid ballot whose first ciphertext is `±G` can be neither applied nor rejected, because the
circuit's point addition has no case for it, and then the queue stands still. See R-01 in
[the review](../../voting_node/docs/audit/whole-repo/2026-12-23-WholeRepo-Audit-ClaudeCode.md#6-v2-rollup-and-prover),
which also lists what else must change before v2 is deployed. The batch applies the ballot when the
election is open and the claim matches the leaf (roll, key); otherwise it records
`accepted = 0`, which the circuit proves from the leaf. Wrapping takes a desktop-class machine
for a minute or two: helpers or a public proving service can do it without learning anything
the voter proof hides.

**As built (2026-12-09).** The gap found on 2026-12-08 (a forced ballot for a stale roll
could be neither applied nor rejected, stalling the queue) is closed as follows:

- `forceBallot(id, eligibleRoot, nullifier, ciphertexts, proof)`, during the voting window
  only: L1 computes the ballot commitment from the ciphertexts (Goldilocks Poseidon,
  `GoldilocksPoseidon.sol`) and takes the election key it computed at CREATE, rebuilds the
  claim, and verifies the proof. It queues FORCED with `binding = Poseidon(commitment ||
  eligibleRoot)` and emits the ciphertexts for the operator. About 4M gas, plus the FRI check
  (about 10M) and the proof's calldata.
- The batch either applies the ballot in the ballot lane (record type 5, forced byte 1, the
  binding in the commitment field) or rejects it in the priority lane (type 5, accepted byte
  0, same binding). The priority circuit rejects only if the election is not open or the
  claimed root differs from the leaf's roll. The chunk circuit applies an accepted one
  without its voter proof (L1 checked it; the slot verifies the dummy proof), checks the
  claimed root against the leaf and the ciphertexts against the commitment, and skips the
  window check (L1 queued it inside the window).
- L1 consumes the queue in order: a forced request not rejected in place by the next
  priority record must appear, in order, in the ballot lane. The operator ends a batch before
  any priority op on an election with a forced ballot accepted in that batch, since the
  ballot lane runs after the priority lane.

**Transaction size.** A last-layer proof is 159,528 bytes, above the 128 KB limit geth and
reth put on transactions in their public pools. `verifyBatch` and `forceBallot` must go to a
builder directly (private submission) unless the proof shrinks: the `conj128-r8` FRI setting
roughly halves it at a higher proving cost.

## 6. Desert mode

> **Built 2026-12-09** as `ZkVotingRollupV2.desertExit(id, present, leaf, siblings)`: a
> Poseidon path from the election's leaf (or an empty slot) to `executedStateRoot`, about
> 6.4M gas. A present leaf closes the election with its ballot count and accumulator digest;
> an empty slot (its CREATE never ran) cancels it.

`DesertVerifier` checks an election leaf against `executedStateRoot` with Goldilocks Poseidon
in Solidity (width-12 permutation, about 30 rounds; a depth-32 path is a few million gas, paid
once per election by whoever closes it). As in v1, an open election can be closed from the last
proven state, but its result needs the operator's accumulator points, so it may stay `Halted`.

## 7. Contract layout

`ZkVotingRollup` is 22.5 KB today, close to the 24 KB limit. v2 splits it:

- `ZkVotingRollup`: roles, queue, batches, desert mode, election status and results.
- `Pubdata` (external library): record parsing, the sha256 ops chain, queue matching.
- `Committee` (external library): guardian deadlines, disputes, exclusions, the qualified set.
- `GoldilocksPoseidon` (library) and `DesertVerifier`.
- `FriBatchVerifier` for batches and `FriForcedBallotVerifier` for forced ballots (one
  `FriVerifier` code, two keys; built). The Groth16 verifiers first planned here were BN254.
- `MockBatchVerifier` stays for local chains and trusted testnets (`mockVerifierAllowed`).

## 8. Order of work

1. Prover: split CREATE/KEY; GUARDIAN_COMMIT, SHARE_REVEAL, KEY, DECRYPT_SHARE, TALLY ops in
   the priority circuit; native guardian helpers. Tests against native reference code.
2. ~~Prover: voter-proof wrapper (second key) for forced ballots.~~ Done as a Keccak last layer
   (`src/forced.rs`), not Groth16.
3. Contracts: the layout above, with Foundry tests that settle real proofs from the prover.
   **In progress.** `smart-contracts/src/v2/ZkVotingRollupV2.sol` (not for deployment yet):
   CREATE with the joint key, REGISTER and DISQUALIFY before the start, CLOSE after the
   cutoff, L2 ballots, forced ballots (§5), commit/verify/execute/revert, desert mode and
   desert exits (§6). L1 rebuilds the §2 commitment from the records alone.
   `test/v2/ZkVotingRollupV2EndToEnd.t.sol` replays an election the prover service ran
   (`l1_fixture`, `rollup_v2.json`), with a real forced ballot, and settles its four batches
   with their real proofs through `FriBatchVerifier` and `FriForcedBallotVerifier`. Not yet:
   the guardian ceremony and TALLY (waits on step 1), the library split (the contract is
   still well under 24 KB).
4. Operator: v2 mode on the prover service, posting v2 pubdata; full-stack test on Anvil.
   **In progress.** `smart-contracts/script/DeployV2.s.sol` deploys the rollup with both FRI
   verifiers (or `VERIFIER=mock`) on the local chain, Sepolia or Hoodi and writes a record with
   `rollupVersion: 2`. `voting_node/l2/rollup/v2/` is the operator's v2 mode (chosen by that
   record or `ROLLUP_VERSION=2`): it feeds the L1 queue and ballots to the prover service, seals,
   and commits, verifies and executes each batch. `l2/rollup/test/v2-operator.test.mjs` settles an
   election on Anvil with the prover mocked at its JSON boundary; `v2-real-prover.test.mjs`
   (opt-in, `ZKV_E2E_REAL_PROVER=1`) does it with the real prover and FRI proofs, a forced ballot
   included. Open: how `verifyBatch`'s 160 KB transaction reaches L1 (private builder or
   `conj128-r8`; `L1_SUBMIT_MODE` keeps both possible, voting_node/docs/L2.md), rolling back a
   sealed batch that missed L1's timestamp window, and the `l2` image shipping `zkv_prover`.
5. Node app and guardian tools on ecGFp5; browser voter proof (WASM).
6. Switch `test/unstable` deployments to v2; keep v1 only for existing local data.

~~Ceremonies still needed before any binding election: the batch Groth16 key and the voter
wrapper key (phase 2 on fixed circuits).~~ Withdrawn with BN254 (see the note at the top).
