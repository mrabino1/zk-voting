# ARCHITECTURE

**NOT FOR PROFIT** — civic public good. Not a commercial product. See [`NOT_FOR_PROFIT.md`](./NOT_FOR_PROFIT.md).

The map of the system: its parts, how data flows, and where each rule is enforced. What it is for is in the
[README](../README.md); every rule of a civic vote, and why, in [ROLLUP-V2](../../docs/proposals/ROLLUP-V2.md). If this file
disagrees with the code, the code wins and this file is overdue. **Not audited; civic votes run on test networks only.**

---

## Components

```
 voters' and guardians' devices          this site                             Ethereum
 ──────────────────────────────          ─────────                             ────────
 an entry for the roll (passkey) ──────► Node (apps/node): accounts, rolls,    ZkVotingRollupV2
 a guardian's key, part, signature ────► office, polls, pages ───────────────► createElection, registerVoters

 a ballot with its proof ──► /l2/v2 ───► L2 operator (l2/rollup)
   or through a relay that               and its prover (prover/), here ─────► commitBatch, finalizeBatches,
   somebody else runs                    or on other machines                  postResult; its verifiers
 a guardian's share of the result ─────► L2 operator                           check every proof

 what they check for themselves: the vote, the roll, the state ◄────────────── any Ethereum server
```

| Component | What it is | What it keeps |
| --- | --- | --- |
| **Node** (`apps/node`) | Express 4 API and vanilla JS pages. Accounts, rolls, the office, polls, pages and texts, explorer, outcomes. For civic votes it invites the guardians and puts the vote and its roll on L1; every `ROLLUP_TICK_SECONDS` (default 15) it looks for what is to be done. It hands devices on to the operator (`/l2/v2/…`) without cookies and without a log. | Postgres, or JSON files under `DATA_DIR` |
| **ZkVotingRollupV2** (`../smart-contracts/src/v2`) | One contract for any number of L2s. Each L2 has its own admin, clerks, operators, queue and batches. It wants the signature of every guardian for a vote, and a proof for every batch, forced ballot and result (`src/verifiers/fri`). | L1 |
| **L2 operator** (`l2/rollup/v2`) | Follows the queue on L1, checks ballots, puts them into batches, and brings batches, proofs and results to L1. | `l2-data` |
| **Prover** (`prover/`) | Rust, Plonky2, no trusted setup. The service next to the operator holds the state of the L2 and the waiting ballots. Its workers, here or on [other machines](./self-hosting/prover.md), keep nothing. | `l2-data` |
| **On the devices** (`packages/ballot`, `prover/client`) | One WebAssembly file and a little JavaScript: a voter's entry, ballot and proof; a guardian's key, part, signature and share of the result. The browser refuses a file with another hash. | In the browser: receipts, and a guardian's key under a passphrase |
| **Relay** (`l2/relay`) | For somebody else to run. Passes sealed ballots on, so that the site does not see voters' addresses. | Nothing |
| **Packages** | `@zk-voting/chain-client` (ABIs, networks, what `/setup` saves), `proof-helpers` (hashes), `types`. | — |
| **First contract** (`../smart-contracts/src/ZkVotingRollup.sol`, `l2/rollup/*.mjs`, `apps/node/public/ballot-crypto.js`) | Only for votes that were on it before December 2026 ([below](#votes-on-the-first-contract)). | `rollup-operator.json` on `l2-data` |
| **Old circuits** (`circuits/`) | Circom and Groth16. Nothing that is counted rests on them ([below](#the-old-circuits)). | — |

---

## Civic vote: data flow

1. **Keys.** The office makes the vote and invites guardians by email. Each one's browser makes a key and gives the site its
   public half.
2. **Signatures.** The office fixes questions, times and guardians. Each guardian's browser makes its part of the vote's key,
   checks what the others have made, and signs all of it (EIP-712). The papers are public
   (`GET /api/elections/:id/rollup/papers`) and hold no secret.
3. **On L1.** After the last signature the Node sends `createElection` with all of them. From then on nobody can change the vote;
   until its start the site can call it off (`cancelElection`).
4. **Roll.** People register, and their device makes an entry that is only for this vote. The office admits them.
   `ROLL_CLOSES_BEFORE_SECONDS` before the start (an hour; 2 minutes on the practice chain) registration closes, and the Node
   writes the whole roll to L1 at once, sorted, so that nobody sees when each person was put on it. If somebody is taken off after
   that, it is written again; in the last third of that time the site refuses it (`ROLL_FINAL`).
5. **Ballot.** The device asks an Ethereum server for the vote, the hash of the roll and the state of the L2, and checks the
   questions, the guardians' key and the roll against them. It encrypts the ballot to the guardians and proves: *somebody on this
   roll makes it, once, with one choice for each question*. It goes to `/l2/v2/ballots`, or to a relay, with no cookie, session, PIN
   or voting pass. The operator checks the proof.
6. **Batches.** For each batch and vote L1 gets the number of ballots, the encrypted sums over all so far, and one nullifier for
   each ballot, with a proof that all of it is right. The ballots themselves do not go there; the operator deletes them when their
   batch is final.
7. **Result.** After the end the operator closes the vote on L1 (anybody may). Each guardian's browser checks the closed sums against
   L1 and opens its share. With enough shares the operator proves the totals (`postResult`). With fewer ballots than were required, the
   proof says only that, and the totals stay closed for good. Without enough guardians within 90 days there is no result.

**If the operator refuses a ballot, or is gone.** The contract takes a ballot also without it (`forceBallot`), and then it must be
counted. Version 0.2.0 has no page and no command for that yet. If a request waits for three days, anybody can settle it with an operator
of their own ([L2](./L2.md#when-something-goes-wrong)). **L1 takes the last ballots for a quarter of an hour after the end of the vote.**
What the operator has not brought there by then is lost.

### Votes on the first contract

Votes that were on `ZkVotingRollup` when a site was updated go on there until they are counted. What is different: the Node sends
registrations one by one until the start; a ballot needs a blind vote pass and goes through the Node to the operator
(`POST /api/elections/:id/vote`, `/v1/ballots`, with `L2_BALLOT_TOKEN`); guardians have a key on Baby Jubjub, and `finalizeResult` on
L1 checks their shares; nothing proves the batches, so the operator is trusted. Design:
[`ROLLUP.md`](../../smart-contracts/docs/ROLLUP.md); operator: [L2](./L2.md#the-first-rollup-zkvotingrollup).

A ballot that a batch has refused can be made again under the same nullifier, with the vote pass that is spent already and a secret
that only the voter's browser has (`recastSecret`; the Node stores its SHA-256, `recastTag`). Without the secret a spent pass cannot
take over somebody else's nullifier.

---

## Poll: data flow

Polls never touch L1. The browser encrypts the ballot to the poll's key, one ElGamal ciphertext on P-256 for each answer, with proofs
that each holds 0 or 1 and that no question has more choices than it allows (`public/poll-ballot.js`). A ranking goes along in a
sealed envelope. The ballot comes with a vote pass and without a session. The Node checks the pass and the proofs and keeps one ballot
for each nullifier. It publishes turnout, and the counts so far once enough have voted, hourly ([below](#hourly-disclosure-polls)),
and counts all after the end. It opens only sums (rankings one by one), with a key of its own (`site_key`) or with the shares of
guardians ([`opens_ballots`](./TALLY_GUARDIANS.md#poll-guardians-opens_ballots)). Anybody can check the proof of that
([`AUDITOR.md`](./AUDITOR.md)). Token polls are something else: public, and signed with a wallet ([`POLLS.md`](./POLLS.md)).

---

## Identity and privacy construction

```
passkey (WebAuthn)
    │
    ├─ PRF ─► 32 bytes ─► a secret for each vote ─┬► entry on the roll of that vote       civic votes
    │                                             └► nullifier of that vote
    │
    └─ PRF ─► HKDF ─► (identityTrapdoor, nullifierSecret)                                 polls, older votes
                          Poseidon(identityTrapdoor, nullifierSecret) = identityCommitment   → the roll
                          Poseidon(nullifierSecret, election)         = nullifier            → one ballot
```

- On the roll is a number that the device has made: never a name, a wallet address or a credential id. In civic votes it is
  another one for every vote, so nobody can tell from two rolls that the same person is on both.
- A civic ballot proves by itself that it comes from the roll, and does not say from whom.
- A poll's ballot shows a **vote pass**, an RSA blind signature (`votePass.mjs`, `public/vote-pass.js`): the Node checks on
  `POST /vote-pass` who somebody is, signs a blinded token, and later sees only the unblinded token on `POST /vote`. Spent passes and
  the **poll book** (who has taken one, `votePassIssued`) are separate hash sets with coarse times.
- Receipts cannot prove a choice.

Details: [`IDENTITY.md`](./IDENTITY.md), [`PASSKEYS.md`](./PASSKEYS.md),
[`OPERATOR.md` — Ballot unlinkability](./OPERATOR.md#ballot-unlinkability). For officials:
[`how_voters_privacy_is_protected.md`](./how_voters_privacy_is_protected.md).

### Hourly disclosure (polls)

Votes in polls are **accepted at once** and shown later, so that nobody can match a person who leaves a voting office with a number
that goes up. Turnout appears when the hour is over, half an hour more has passed (`DISCLOSURE_DELAY_SECONDS`) and at least ten
ballots are together (`DISCLOSURE_MIN_BLOCK_VOTES`); counts for each answer only once 100 people have voted, or after the end
(`RESULTS_MIN_VOTES`). The rules in full: [`BLOCK_EXPLORER.md`](./BLOCK_EXPLORER.md#hourly-disclosure-polls).

A civic vote has no counts before its end, for nobody. How many have voted is public on L1 with each batch.

---

## Identifiers

| Id | Where | Meaning |
| --- | --- | --- |
| `id` | Node | UUID v5 bound to (Node, jurisdiction, local sequence); old v4 ids still work. The API takes only this one in a path (`ID_NOT_UUID`) |
| `shortCode` | Node | 10-character code for `/v/:code` links |
| `localElectionId` | Node | A number, counted up on this site; the nullifiers of a poll are made for it |
| `rollupElectionId` | L1 | A civic vote's number on this site's L2 (on the first contract: on the whole contract). To name a vote to the world takes chain id, contract, L2 and this number |
| `jurisdictionId` | L1 | First contract only (`ROLLUP_JURISDICTION_ID`) |

---

## Eligible set (polls)

**`eligible = registered ∩ ¬currently-disqualified`**, in registration order. The Node rebuilds the eligible tree on register,
disqualify and revoke. When the roll is frozen (polls from the office: by itself at the start; others: `POST /api/elections/:id/freeze`)
it keeps the root (`frozenEligibleRoot`) together with that of the disqualification chain, and refuses later disqualifications unless
the poll allows late updates. Only somebody in that set gets a vote pass.

For a civic vote the roll is on L1, and fixed from the start on.

### The old circuits

`circuits/vote.circom` proves the same in zero knowledge: a leaf that is in the eligible tree and not in the disqualification chain.
**No ballot carries that proof any more.** It is Groth16 on the curve BN254, which counts as broken since December 2026
([advisory](../../docs/audit/2026-12-06-bn254-advisory.md)), and no trusted setup was ever held for it. The Node looks at such a proof
only in the test suite, where a ballot may come without a vote pass (`voteProof.mjs`).

What is left is the form of the disqualification chain, whose root the site still publishes (`disqualificationRoot`). It is an
indexed chain, not an event log. The sorted commitments that are disqualified now, `v0 < v1 < … < vLast`, become the leaves

```text
Hash(0, v0), Hash(v0, v1), …, Hash(vLast, 0)
```

and the empty set is the one leaf `Hash(0, 0)`. Whoever is not disqualified lies in exactly one gap; a disqualified leaf is a
boundary and lies in none. Reason codes are in the public record and not in the chain. The Node hashes with `keccak-dev-v1`, the circuit
with Poseidon, so their roots differ: do not mix them. More: [`circuits/README.md`](../circuits/README.md).

---

## Pages

| Path | Files in `apps/node/public` |
| --- | --- |
| `/`, `/me`, `/register`, `/profile` | `index.html` with `app.js`, `router.js`, `landing.js`, `register.js`, `voter-key.js`, `passkey-wallet.js` |
| `/vote/:id` | `vote.js`, with `device-vote.js` for civic votes, `poll-ballot.js` for polls, `rollup-vote.js` for the first contract |
| `/elections`, `/elections/:id/results`, `/elections/:id/info` | `results.js`, `rollup-results.js`, `info.js` |
| `/receipt`, `/outcomes`, `/outcomes/verify` | `receipt.js`, `outcomes.js`, `outcome-verify.js` |
| `/office`, `/office/new`, `/office/votes/:id` | `office-votes.js`: one vote, from its guardians to its result |
| `/office/pages`, `/office/site` | `cms.js`: pages with texts of your own |
| `/back-office` | `back-office.html`, `back-office.js`: every option, large rolls, disqualification, poll guardians |
| `/guardian/:id` | `guardian.html`, `guardian.js`, `guardian-v2.js` (`guardian-core.js` for the first contract) |
| `/setup` | `setup*.js`: the first start, and the network for civic votes |
| `/site-admin`, `/admin` | `site-admin.html`, `site-*.js`; `admin.html`, `admin.js` (accounts, jurisdictions, alerts, token polls) |
| `/explorer` | `explorer.html`, `explorer.js` (blocks of polls; `#/rollup` for batches) |
| `/polls`, `/delegates` | `polls.js`, `delegates.js`: token polls |
| `/docs`, `/api` | the [self-hosting guides](./self-hosting/README.md); the [bot API](./BOT_API.md) |

No bundler, no React. Every page footer carries **NOT FOR PROFIT**.

---

## Tooling

- Foundry (`forge test` in `../smart-contracts`), solc 0.8.24.
- Node.js 24.7+, npm workspaces. `npm test` runs the suites of the Node (with whole votes in a browser, if there is Chrome), the
  packages, the L2, the contracts, the auditor, the documents and the installer, and a whole vote on the first contract.
- Rust, for the prover and for what devices run: `npm run prover:build`, `prover:test`, `prover:measure`, `ballot:build`.
- What it costs: [`voting_cost_estimate.md`](./voting_cost_estimate.md).

---

## What not to do

- Do not put legal names, dates of birth or addresses on chain.
- Do not publish or log a choice, a ballot's ciphertext, a sum before the end, or who sent a ballot.
- Do not add fees, tokens or skimmable ETH.
- Do not make a contract for a city or a site where the network has one ([`networks.json`](../packages/chain-client/networks.json)).
  Every site starts an L2 of its own on it.
- Do not patch out the refusals: verifiers that believe everybody only on test chains, Anvil's keys only on chain 31337.
