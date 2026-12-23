# Tally guardians

**NOT FOR PROFIT** — civic public good. Not a commercial product. See [`NOT_FOR_PROFIT.md`](./NOT_FOR_PROFIT.md).

Guardians hold the key to a result together. So many of them as was agreed open the total; fewer learn nothing, and neither does
the site. There are three kinds, and each has its own part here:

- [Civic votes](#civic-votes): every new one.
- [Votes on the first contract](#votes-on-the-first-contract), from before December 2026.
- [Polls with guardians](#poll-guardians-opens_ballots): an option for polls, not for a vote that matters.

## Civic votes

### What a guardian does

Everything happens in the browser, on `/guardian/<election id>`, on four visits. Guardians need no wallet and no ETH. An email says
when it is somebody's turn, and the page says what the others still have to do.

**The invitation.** The office invites by email. The link works once and for 14 days; a new one replaces it. Whoever signs in and opens
it has that seat.

1. **Make my key.** Choose a passphrase of 10 characters or more. The browser makes the key and saves it as a file. File and
   passphrase together open the key on any device. **Without them this part of the result is lost, and nobody can bring it back.**
2. **Make my part**, once the office has fixed the vote: this guardian's part of the key that ballots are encrypted to.
3. **Check everything and sign**, once all have made their part, **in the same browser as step 2** (or with a file that was downloaded again
   after step 2). The page shows the questions, the times, the guardians, and how many open the result. Read the **check code** to another
   guardian by telephone: if it differs, somebody has been shown something else. If the browser finds that a part does not fit, it does not
   sign, and tells the office.
4. **Open my part of the result**, after the end. The browser opens this guardian's share of the total, never of one ballot. The file from step 1
   is enough for it.

When the result is there, key and file can be deleted.

**Say in public that you are a guardian of this vote, with its check code,** and not only on this site. Why is [below](#why-nobody-can-slip-in-another-key).

### What the office does

On the page of the vote (`/office/votes/<id>`, or **Guardians and tally** in the back office):

- **Invite** 2 to 16 people who do not all depend on you. If the site cannot send email, the page shows the link.
- **Rules:** how many open the result (2 to 8; a majority if you say nothing), and how many ballots it takes (at least 5). If more guardians
  lose their key than can be spared, nobody ever sees the result.
- **Fix it and let the guardians sign.** After the last signature the vote goes to Ethereum by itself.
- **Deadlines** for each step, if you like. Guardians see them.
- **Changing something.** Until it is fixed, you can remove a guardian, invite others, and send an invitation again. After that press
  *Stop* first (`ROSTER_CLOSED` otherwise): the guardians keep their keys, and make their part and sign once more. When the vote is on L1
  nothing can change any more.

Every step is in the history of the vote, with who did it and why (`GET /api/elections/:id/rollup/guardians/roster`).

If too few open their part within 90 days after the end, there is no result.

### Why nobody can slip in another key

The contract takes a vote only with the signature of **every** guardian, over the questions, the times, the rules and the key. Each one's browser
signs only after it has checked every other part against what the others have published, and has found its own part unchanged. So a site
cannot put a key of its own in the place of a guardian who looks at their page.

**What it could do is to invite its own people, or to write a well-known name next to a key of its own.** The names are only what the office has
typed. That is why real guardians should say in public that they are guardians, with the check code: it is the same for everybody who sees the
same questions, times and guardians, and anybody can read the one of the site (`checkCode` in `GET /api/elections/:id/rollup`). `verify-vote`
([`AUDITOR.md`](./AUDITOR.md)) prints the names; the voters' pages say only how many guardians there are.

When the vote is over, a guardian's browser asks Ethereum which sums are the closed ones, and opens nothing else, whatever the operator says.

**What remains:** as many guardians as open the result, together with the data of the L2, could open single ballots. These still do not say
whose they are.

### For programmers

All of it is in [`packages/ballot/ceremony.js`](../packages/ballot/ceremony.js), the same for the page and for a terminal; the arithmetic is
in WebAssembly ([`prover/src/guardian.rs`](../prover/src/guardian.rs)).

| Step | What it makes |
| --- | --- |
| `join` | An Ethereum account made in the browser, only for this vote, and a key to receive values with, signed by that account for the *room* of the vote |
| `deal` | A random polynomial of degree k − 1 over ecGFp5: commitments to its coefficients, a proof of knowing the first one, and its value for every other guardian, encrypted (Pedersen's key generation, with Feldman's commitments) |
| `sign` | After checking every value: an EIP-712 signature over the election and the hash of the ceremony |
| `open` | A share of each closed sum, with a proof that it was made with this guardian's part of the key. The operator proves the totals from k of them, and L1 checks that |

The papers (`GET /api/elections/:id/rollup/papers`) hold no secret. The key in the browser and the file are locked with PBKDF2-SHA-256
(600,000 rounds) and AES-256-GCM. The invitation's token is in the part of the link after `#`, which browsers do not send; the site keeps its
SHA-256.

**From a terminal.** `npm run desk` does every step, with a site and without one ([L2](./L2.md#run-an-election)). For a vote on a site the office's page
shows the commands. The guardian sends the office what `join` prints, and later the files that `deal` and `sign` write; the office hands them in on that
page. They hold no secret. `open` needs nobody: the guardian's part of the result goes to the operator by itself.

## Votes on the first contract

> Only for votes that were on `ZkVotingRollup` when the site was updated. New ones are never made there. The protocol is in
> [`ROLLUP.md`](../../smart-contracts/docs/ROLLUP.md#key-ceremony-rules).

Guardians use the same page, or `npm run guardian:rollup` in `apps/node`, which has the same steps (`public/guardian-core.js`): key, `commit`,
`receive`, and `decrypt` after the end. Two things are different:

- **Download the file again after each step.** What is made in a step is needed later, and it is not in the first file.
- **Is the key on Ethereum really yours?** Here the site puts the keys on L1, and a site that took others could open every ballot. The page
  compares them with the roster and raises an alarm, but it is the site's page. To rely on nobody, ask Ethereum yourself, with an RPC that you
  choose and an address of the contract that you did not get from the site:

  ```bash
  npm run guardian:rollup -- check --me me.json --rpc https://… --rollup 0x… --l1-election 7 --index 1
  ```

  It prints the key of every seat, says whether yours is there, and exits with an error when it is not. `commit`, `receive` and `decrypt`
  do the same first with `--rpc` and `--rollup`. Compare the keys with the other guardians by telephone; `verify-rollup` in
  [`AUDITOR.md`](./AUDITOR.md) lists them too.

`backup` and `restore` (passphrase from `GUARDIAN_PASSPHRASE`) read and write the file of the page. The table of **L1 jurisdictions** in
`/admin` > **Jurisdictions** (`PUT /api/jurisdictions/:id/l1`, default `ROLLUP_JURISDICTION_ID`) concerns only these votes.

## Poll guardians (`opens_ballots`)

This ceremony is **NON-PRODUCTION**. It is not for a vote that matters, and nobody has audited it.

A poll with guardians has no key on the site: a Feldman **t-of-n** set of guardians holds it together. (A poll without guardians, `site_key`, uses the same scheme with one guardian, the site itself. Its operator could open a single ballot, but the ballot does not say whose it is.)

### How it works

- **Key generation** is distributed. Each guardian deals a polynomial of degree `t - 1` and publishes Feldman commitments `C_k = a_k·G` on P-256. There is no trusted dealer.
- **Every deal proves that its guardian knows their own part** of the key (a Schnorr proof for `C_0`, bound to the seat and to all commitments). Without it, in an n-of-n set, the last guardian to deal could choose numbers that cancel the others' and keep the whole key alone. The Node refuses a deal without the proof (`BAD_DEAL_PROOF`), and `finalize` checks everyone's again, so no guardian has to take the Node's word. A deal made by an older tool has to be made again.
- **Shares** travel encrypted to each guardian's transport public key (`RTv1` ECIES). The Node stores those ciphertexts and the commitments. A guardian finalizes only after every received share matches its commitments.
- **Ballots** are one ElGamal ciphertext per option (`AP` envelope, `public/poll-ballot.js`), encrypted to the joint public key `Y = Σ C_{i,0}`, with proofs that each option is 0 or 1 and that every question stays within its limit.
- **Only the sum is opened.** The Node adds the ciphertexts up, option by option. Guardian `i` publishes `P_i = x_i·R` for each sum and a Chaum-Pedersen proof that `log_G(Y_i) = log_R(P_i)`, where `Y_i` is the Feldman verification key for index `i`. Lagrange combination of `t` partials gives the totals. The joint scalar is never put together. The CLI and the Node refuse a partial for a single ballot (`PER_BALLOT_OPEN_DISABLED`).
- **Ranked questions are the exception.** Rankings cannot be added up, so guardians open each sealed ranking, listed under a random id. See [Secrets and production](./OPERATOR.md#secrets-and-production) in the operator's guide.
- **t - 1** partials open nothing. A partial whose proof fails is rejected (`BAD_PARTIAL`), including when other partials would have been enough.

### Admin flow

Create the poll with `tallyScheme: "opens_ballots"`, `threshold` (≥ 2), and `guardianCount` (2–16, and ≥ threshold). The back office at `/back-office#tally` enrolls guardians, accepts deal JSON, and accepts partial JSON.

| Step | Who | Call |
| --- | --- | --- |
| Enroll transport key | tally operator | `POST /api/elections/:id/guardians` |
| Publish deal | tally operator | `POST /api/elections/:id/guardians/deals` |
| Read encrypted shares | guardian | `GET /api/elections/:id/guardians/:index/inbox` |
| Public ceremony | anyone | `GET /api/elections/:id/tally-key` |
| Get the ballots, for the guardians | tally operator, after the end | `GET /api/elections/:id/envelopes` |
| Submit partials | tally operator, after the end | `POST /api/elections/:id/guardians/partials` |
| Post tally | tally operator | `POST /api/elections/:id/tally` |

Voting is rejected with `CEREMONY_INCOMPLETE` until every guardian has dealt and the joint key is on the election. Partials are checked against the Feldman verification key before they are stored, and checked again when the sums are opened.

### Guardian CLI

From `voting_node/`:

```bash
node apps/node/scripts/guardian.mjs init --index 1 --id alice --out alice.json
node apps/node/scripts/guardian.mjs deal --secret alice.json --threshold 2 --roster roster.json --out deal.json
node apps/node/scripts/guardian.mjs finalize --secret alice.json --deals deal1.json,deal2.json,deal3.json --threshold 2 --guardians 3 --out share.json
node apps/node/scripts/guardian.mjs partial --share share.json --election ELECTION_ID --envelopes envelopes.json --out partials.json
```

`alice.json` and `share.json` are secret. `deal.json` and `partials.json` are what the admin posts (`enroll`, `post-deal`, and `post-partials` subcommands take `--base` and `--cookie`). `verify` checks somebody else's partial.

`roster.json` is `[{ "index": 1, "transportPublicKey": "0x04..." }, ...]`.

### Honest limits

- The group is NIST P-256 via `@noble/curves`, with WebCrypto for the hybrid envelope and for transport encryption. This is not a formal proof of the implementation.
- `t` guardians who work together outside this software can open any single ballot they are given; the Node and the tally operator have them all. Threshold decryption removes the single operator key. It does not protect against a quorum. The ballot still does not say who cast it.
- The admin enters the roster. Guardians should compare the transport keys and the joint key with each other before the poll opens (`finalize` prints the joint key; `GET /api/elections/:id/tally-key` shows the one voters encrypt to).
- `sum_only` (an operator types the counts in) exists for the test suite only (`NODE_ENV=test`). Everywhere else the node refuses it.
