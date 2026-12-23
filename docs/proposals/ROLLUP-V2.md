# ZkVotingRollup v2: many independent L2s, secret ballots, proofs without a trusted setup

**NOT FOR PROFIT** — civic public good, not a commercial product.

**Status, 2026-12-23: built and tested, not audited by anybody else, test chains only.** The
deploy script and the operator refuse other chains. The site's own pages use it for every new civic
vote. What is still open is in [§11](#11-what-is-still-open).

This describes what the code does. Where the code is:

| Part | Where |
|---|---|
| Contract | [`smart-contracts/src/v2/`](../../smart-contracts/src/v2/), verifiers in `src/verifiers/fri/` |
| Circuits, prover, service | [`voting_node/prover/`](../../voting_node/prover/) |
| Operator, desk tool for clerks and guardians | [`voting_node/l2/rollup/v2/`](../../voting_node/l2/rollup/v2/) |
| What a voter's device runs | [`voting_node/packages/ballot/`](../../voting_node/packages/ballot/), [`prover/client/`](../../voting_node/prover/client/) |
| Relay | [`voting_node/l2/relay/relay.mjs`](../../voting_node/l2/relay/relay.mjs) |

## 1. In short

One contract on Ethereum serves any number of L2s. Whoever wants one calls `registerL2`; nobody
has to be asked, and nothing that happens on one L2 can touch another. Each L2 has its own admin,
clerks, operators, queue and batches. The project maintains the contract and the prover, not the
L2s: people run and shape their own, and Ethereum enforces the rules.

A ballot is encrypted **and proved on the voter's own device**. The proof says: *I am on this
election's roll, this is my one number for this election, and this encrypted ballot has exactly
one choice per question.* It does not say who. The operator adds the encrypted ballots up and
proves that it did so correctly. Guardians open the sums, never a ballot, and that is proved too.

## 2. Who can do what

| | Can | Cannot, because no proof exists or L1 refuses |
|---|---|---|
| **Voter** | vote once per election; send the ballot to the operator, through a relay, or straight to L1 | vote twice, replace a ballot, vote for a question twice |
| **Operator** | refuse ballots (the voter then goes to L1); be slow | count anything that is not a valid ballot of somebody on the roll, change a ballot, leave out one that was sent to L1, learn who cast a ballot from the ballot itself |
| **Clerk** | create elections that every guardian has signed; write the roll until the start; call an election off before the start | change anything after the start |
| **Guardians, fewer than k** | nothing | learn anything about any ballot or sum |
| **Guardians, k together** | open an election's totals. If they also have the operator's data: open single ballots, which still do not say whose they are | open totals of fewer ballots than the election demands *in public*: L1 takes no such result |
| **Governor** | list new verifiers, 30 days ahead | anything else. No pause, no access to L2s, elections or results |
| **Anybody** | bring proofs, forced ballots and results; end an election; settle requests when an operator is gone; stop a verifier that is proven broken | |

The registrar decides who is a person, and k guardians together with the operator can read
ballots. Those two trusts remain in every system of this kind; here they are the only ones that
touch a vote.

## 3. An election

1. **Keys.** Each of up to 16 guardians makes a part of the key; any k of them (2 to 8) can open
   the result later. The ceremony is Pedersen's, with Feldman commitments and proofs that each
   knows their part (`guardian.rs`). It needs no chain: files go around, and every guardian's
   own program checks every value.
2. **Signatures.** Only after that does a guardian sign the election (EIP-712): questions, times,
   key, threshold, and the fingerprint of the ceremony. `createElection` needs **all** signatures.
   So no election can start whose key somebody slipped in, or whose ballots nobody can count.
3. **Roll.** `registerVoters` writes entries in pages of 256. An entry is the hash of a secret
   that only the voter's device has. The roll is public and fixed from the start on.
4. **Voting.** The device reads the election from L1, checks all it was shown (§4), makes the
   ballot and sends it.
5. **The end.** Anybody calls `closeElection`. Once that is in a final batch the guardians' programs
   read the closed sums from L1 and each makes a part of the opening.
6. **Result.** With k parts the operator, or anybody, proves the totals; `postResult` stores them.
   With fewer ballots than `leastBallots` (at least 5) the proof only says so, and the totals stay
   closed for good.

On a site all of this happens in the browser: `/office` for whoever runs votes, `/guardian/<id>` for guardians, the ballot
page for voters (`apps/node/src/rollup/civicVote.mjs`). `npm run desk` does the same from a terminal, and `openBooth` in
`packages/ballot` puts a ballot into any other page.

## 4. What keeps a vote secret

**The ballot does not say who.** What anybody sees of it is a nullifier, `Poseidon(secret,
Poseidon(L2, election))`: the same for the same voter in the same election, so it can be used once,
and unlinkable to the entry on the roll or to any other election. The rest is a zero-knowledge
proof and four ElGamal ciphertexts on ecGFp5.

**The device believes nobody but the page it runs in, and L1.** An operator that wants to know
who votes could give each voter a roll or a key of their own and recognise the ballot by it. So
the client refuses to make a ballot unless
- the key and the questions' layout are the ones in the election's leaf of the L2 state, checked
  with a Merkle path against the state root that the device reads from L1 itself;
- the roll it was given hashes to the roll in that leaf, and that is the roll as it was last
  written on L1 (`rollRequests`), not an earlier version made for a few people;
- the questions shown hash to what the guardians have signed;
- the L1 servers it asks, if there are several, agree.

It downloads the whole roll and finds its place itself; asking for it would tell who is about to
vote. Later it downloads all nullifiers and looks for its own.

**The network.** Whoever receives a ballot sees an address. A relay (`l2/relay`) run by *somebody
else* splits that knowledge: it gets boxes sealed to the operator (HPKE, RFC 9180), all of the
same size, holds them for a minute, shuffles them and passes them on. It also asks the operator for the
election and the roll, for everybody at once, so that a device talks only to the relay and to L1.
The relay sees addresses and no ballots, the operator ballots and no addresses. The operator's key for this is in the signed
questions, so it cannot be a different one for each voter. The relay keeps nothing on disk.

**The disk.** The operator writes no times, and rewrites the files of new ballots every minute, because
a disk remembers when a file was made. Ballots of a batch are sorted by nullifier. L1 gets
encrypted sums, not ballots, and the operator puts at least five ballots of an election into a
batch (`L2_BATCH_LEAST_BALLOTS`; its last ones may be fewer), so that the difference between two
sums is not one person's ballot. Encrypted ballots are deleted once their batch is final. So there
is no archive for whoever breaks the encryption in twenty years. A ballot that its voter sends to
L1 is the exception: it is public there, still encrypted.

**The sums.** Guardians' programs open a sum only if L1 has it as the closed total of the election
with enough ballots, whatever the operator tells them.

**The client is small and checkable.** One WebAssembly file whose only import is the device's
random numbers: it has no way to reach a network or a disk. The same source gives the same file,
byte for byte, when it is built with `npm run ballot:build` on Linux (checked on Ubuntu and in the
official Rust image); its hash is in the repository, and a browser runs no file with another one.

What this does **not** give: a voter can prove to a buyer how they voted (they have the secret);
a page that lies, or malware on the device, sees the vote; relay and operator together can match
times and addresses; the roll shows how many entries there are.

## 5. The state, batches and what goes to L1

The L2 state is a tree with a leaf for each election: status, times, number of ballots, key,
roll, nullifiers and the encrypted sums, hashed with Poseidon over the Goldilocks field.

A batch takes the next requests from the queue, in order, and then counts ballots, election by
election. For each count L1 gets a record: how many, the election, all its ballots so far, its
eight encrypted sums (40 bytes each), and the nullifiers, 8 bytes each. That is all it takes to
rebuild the L2 without its operator (`L2State::replay`, checked in the tests).

What a batch proof says is one number:

```
claim = sha256(chain id (8), contract (20), L2 id (4), batch number (8), time (4),
               state before (32), state after (32),
               queue before (32), queue after (32), data (32))      top three bits cleared

queue_{i+1} = sha256(queue_i, request_i)        L1 keeps the same chain
data_{i+1}  = sha256(data_i, record_i)          starts at zero for every batch
```

| Request | Words (4 bytes each, big-endian) |
|---|---|
| create | 1, election, start, end, options·256 + question starts, joint key (80 bytes) |
| page of the roll | 2, election, page, sha256 of its 256 entries |
| forced ballot | 3, election, nullifier (8), roll (32), key (32), commitment (32) |
| end | 4, election |

`commitBatch` stores the claim; `check` on the verifier takes the proof in two parts, from anybody;
`finalizeBatches` makes batches final whose claims are proven. A batch with ordinary ballots must
take every request older than an hour and reach L1 within 15 minutes of its time.

A nullifier has 64 bits. Two people of one election share one with a chance of 1 in 36 million when
a million vote; the second one's ballot would then be refused. Nobody ever gets two votes from it.

## 6. No request can stop an L2, and no operator can hold one

In the old design a single crafted ballot could freeze everything (R-01 of
[the review](../../voting_node/docs/audit/whole-repo/2026-12-23-WholeRepo-Audit-ClaudeCode.md)).
Now **every request has a proof, whatever is in it**: L1 checks a joint key (on the curve, in the
right group) and a forced ballot's proof before it takes them, the circuits' point addition is
complete, and a forced ballot that does not count (used nullifier, another roll or key) is proved
void.

- A request must be in a final batch after 3 days, plus 10 seconds for each one that waits before
  it, so that a large roll does not run into its own deadline.
- If one is overdue, **anybody** may take back unproved batches and settle batches of requests,
  proof first; an operator process with any funded key does it by itself. There is no freeze and no
  "desert mode": the L2 goes on, and its operator can come back at any time.
- `forceBallot` takes a ballot past the operator. It needs a proof made for L1 (some 30 seconds on
  4 cores and 10 GB of memory); any helper can make it and learns no more than the operator would.
  *Open in version 0.2.0:* a page or a command for it. The contract, the prover and the tests have it.

## 7. When a proof system breaks

Lighter could leave BN254 within days in December 2026 because its verifier can be replaced; it can
also be replaced by a few key holders. Here:

- The governor can only **list** new verifiers, 30 days ahead. Each L2's admin decides whether to
  move, and only between elections.
- Every verifier has a canary, the claim 0. Nobody knows data with that hash, so a sound verifier
  can never have it as proven. If it does, `reportBroken`, callable by anybody, stops the version:
  nothing more becomes final with it, and L2s may move at once, also during an election.

## 8. How secure

Hashes and the Goldilocks field only; no pairing curve, no trusted setup. What an attacker with an
ordinary computer has to overcome:

| | Bits |
|---|---|
| Forge a ballot, step or join (FRI queries and proof of work), against all known attacks | 100 to 101 |
| The same with only what is proven about FRI (Johnson bound) | 58 |
| The last layer, which L1 checks, with only what is proven | 128 |
| The argument that wires are connected, 3 challenges | 122 to 137 |
| Collisions in the hashes | 128 |
| Discrete logarithm on ecGFp5 (secrecy of ballots) | about 160 |

The 100 bits rest on the usual conjecture about FRI, as Plonky2's own standard settings do. The
alternative is one line in `config.rs`: twice as many queries give 100 *proven* bits,
for about 1.8 times the work a ballot and a longer wait on the voter's phone. Secrecy is not
affected by the choice; it does not rest on FRI.

A large quantum computer would break the encryption (as for every system on elliptic curves) but
not the counting. That is why encrypted ballots are not published and not kept.

## 9. Speed and cost, measured

On the review machine (4 virtual processors, that is 2 cores, of a cloud server with AVX-512; 15 GB),
2026-12-23. Its speed varies by a third with what its neighbours do; the first version of the
prover, measured in the same way, needed 17.8 s for a step of 8. `npm run prover:measure` gives the numbers
of any other machine.

| Work | Time |
|---|---|
| Checking a ballot, on one core | 2.3 to 3.0 ms |
| A step of 44 ballots | 9.0 to 12.0 s |
| Publishing the count of up to 1,012 ballots | 1.4 s |
| Wrapping three steps; joining three proofs | 1.4 s; 1.4 s |
| The batch circuit and the last layer, once a batch | 9 to 10 s |
| **A batch of 5,060 ballots, worked out from these at their slower end** | **1,485 s: 3.4 ballots a second** |
| The same without AVX-512 | 2,184 s: 2.3 ballots a second |
| The proof of a result | 4 s |

| On the voter's device | Time |
|---|---|
| In Chromium on that machine, 3 helper workers: getting ready while the voter reads | 6.5 to 7.5 s |
| … making the ballot | 8 to 10 s |
| Native, for comparison | 0.7 to 1.0 s |

A phone was not at hand. Expect 10 to 30 seconds; the page can show progress (`onProgress`).

| On L1 | Gas |
|---|---|
| A roll | 1,300 a voter |
| `commitBatch`, 1,012 / 5,060 / 14,168 ballots | 0.36 / 1.71 / 4.74 million |
| A batch's proof, whatever its size | 6.7 + 5.1 million |
| `finalizeBatches` | 47,000 |
| **A ballot, all in all, in a batch of 5,060 / 14,168** | **2,700 / 1,180** |

**What this means.** An operator *accepts* ballots as fast as it can check them, several hundred a
second for each core, and *proves* them in the background. Steps do not depend on each other, so proving
spreads over any number of machines, each an ordinary server, and twice the machines prove twice the
ballots. They come by themselves and may go at any time (Site admin > Civic votes: proofs,
[A machine for proofs](../../voting_node/docs/self-hosting/prover.md)). An election with a million voters over 12 hours
needs 23 ballots a second on average: 7 machines of this small size, or one large one. A run on many
machines has not been measured yet. A batch that only such a machine proved, over HTTPS, was final on L1 after
15 seconds for five ballots.

On L1 a proof costs the same for one ballot as for thousands. The old design took 340,000 gas a
ballot. One batch of 5,060 in every Ethereum block would be some 400 ballots a second, one of 14,168
some 1,200; that, and not proving, is the ceiling of this design.

## 10. Compared with Lighter

The same pattern: an application-specific rollup, Plonky2 inside, a queue on L1 that the operator
cannot ignore. Different on purpose:

- **One contract for everybody's L2s**, instead of one rollup run by one company.
- **No wrap into a pairing-based proof.** L1 checks Plonky2's last layer itself. That costs about 30
  times more gas a batch, needs no ceremony, and was not touched by the end of BN254.
- **What is proved is secret.** Lighter's orders are public to its operator by design; here each
  ballot comes with a zero-knowledge proof, and checking that proof inside the batch is nine tenths
  of the work. That, and not the rollup, is why a ballot costs more than a trade.
- **Nobody can swap the verifier under a running election**, and nobody can freeze an L2.

## 11. What is still open

1. **An audit by a professional firm**, of the circuits first. Nothing binding before that.
2. **Sepolia and Hoodi**: a site can start its own L2 there from `/setup`. That has been rehearsed on a local chain only.
3. **Rolls beyond about a million** are slow for phones (32 bytes an entry). Large countries should
   split elections by area, which they do anyway.
4. **Receipt-freeness**: protection against vote buying needs a design such as MACI on top.
5. **Contract wallets as guardians**: signatures are checked with `ecrecover`, so a guardian needs an
   ordinary account.
6. **Blobs** would make the nullifiers cheaper still; they are kept in calldata because it stays
   available for good, which an L2 without its operator depends on.
