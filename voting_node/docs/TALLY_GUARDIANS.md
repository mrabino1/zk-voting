# Tally guardians

NOT FOR PROFIT.

This page has two parts. **Civic votes on the rollup** (below, first) are what a civic deployment
uses. **Poll guardians (`opens_ballots`)** after it are the P-256 ceremony for polls on the Node.

## Civic votes on the rollup

Guardians of a civic vote hold the key that opens the final sum on L1. Nothing here changes the
protocol in `smart-contracts/docs/ROLLUP.md`: Baby Jubjub identity keys, Feldman commitments,
sealed shares through the Node mailbox, disputes, Chaum-Pedersen decryption shares.

### Invites, deadlines and the guardian role

1. In `/back-office#tally` the election admin (tally operator) sets the **guardian deadlines**
   (make key, commit, check shares, open the count) and **invites each guardian by email**. The
   invite link is `/guardian/<election id>#invite=<token>`. The token is in the URL fragment, so
   it never reaches the server in a request line, proxy log or Referer. The Node keeps only its
   SHA-256. It is single-use and expires after 14 days; **Send a new invite** replaces it.
2. The guardian signs in and opens the link. Accepting binds their account to that one seat. From
   then on they hold the per-election **`election_guardian`** role for that seat
   ([`roles.md`](./roles.md)). The ceremony routes accept the guardian of the seat in question
   or a tally operator; a guardian cannot act for someone else's seat.
3. Guardians see the deadlines on their page. While a step is still open, the Node's tick posts an
   in-app reminder a day before its deadline, once per step (`remindGuardians()` in
   `src/rollup/guardianInvites.mjs`; it takes a `notify` hook so email can be added).

### Removing or replacing a guardian

Until the vote is published to L1 (and so before anyone commits), the admin can:

- **Remove** a guardian. Later guardians move up one number, and k is lowered if it would exceed
  the roster.
- **Replace** who holds a seat, with a new identity key or a new email invite. The previous
  holder loses the seat and their invite link stops working.

Every enrolment, invite, acceptance, key registration, removal, replacement and deadline change
is kept in the election's roster history (`GET /api/elections/:id/rollup/guardians/roster`, shown
as **Roster history** in the back office), with who did it and the reason given. After publish the
roster is fixed on L1 (`ROSTER_CLOSED`).

### The guardian page

`/guardian/<election id>` walks a guardian through every step in plain language and shows where
things stand from the Node's public view: "waiting for other guardians: 2 of 3", "your turn".

- **Make my key.** The browser makes the identity key and registers only the public half. The
  secret is kept in the browser encrypted under the guardian's passphrase (PBKDF2-SHA-256,
  600,000 rounds, AES-256-GCM) and downloaded as an encrypted backup file. The page asks for a new
  backup after each step, because the polynomial (after commit) and the decryption share (after
  receive) are needed later. **Import a backup file** restores it on another device.
- **Take part in the key ceremony**, **Check my shares**, **Open my part of the count** do what
  `guardian:rollup commit`, `receive` and `decrypt` do.

**Is the key on Ethereum really yours?** The guardians in the L1 contract are the ones who can open
the count, not the ones on the site's roster. A site that published other keys could open every
ballot, and its own pages would not say so. So:

- Once the vote is published, the page and the CLI use the keys L1 holds (`l1Key` in the Node's
  public view), and stop with an alarm when one differs from the roster. That catches a mistake,
  or an administrator who changed only one side.
- To rely on nobody, ask Ethereum yourself, from the command line, with an RPC you choose and a
  rollup address you did not get from the site:

  ```bash
  npm run guardian:rollup -- check --me me.json --rpc https://… --rollup 0x… --l1-election 7 --index 1
  ```

  It prints the key of every seat, says whether yours is there, and exits with an error when it is
  not. `commit`, `receive` and `decrypt` do the same check first when you add `--rpc` and
  `--rollup`, and compare it with what the site shows.
- Compare the printed keys with the other guardians (a call is enough). `verify-rollup` in
  [`AUDITOR.md`](./AUDITOR.md) lists the same keys, so observers can compare them too.

The browser page and the CLI run the same module, `public/guardian-core.js`. The CLI's
`backup` and `restore` commands (passphrase from `GUARDIAN_PASSPHRASE`) read and write the same
backup format, so a guardian can move between them. The curve work takes well under a second, so
it runs on the page without a Web Worker.

**Curve suites.** `guardian-core.js` takes its group operations from a suite recorded in the
guardian file (`"suite": "babyjub-v1"`). The planned move of guardian keys to ecGFp5 (Goldilocks)
and the Plonky2 TALLY proof are protocol work not done here; when they land, the new suite
registers with `registerSuite()` and the steps above stay the same.

### Several L1 jurisdictions

Every civic vote publishes under an L1 jurisdiction. A platform admin maps each local
jurisdiction to its L1 jurisdiction id in `/admin` > **Jurisdictions**
(`PUT /api/jurisdictions/:id/l1`). Unmapped jurisdictions use `ROLLUP_JURISDICTION_ID`. The
id used is stored on the vote at publish and shown in the back office.

## Poll guardians (`opens_ballots`)

This ceremony is **NON-PRODUCTION**. It is not a Groth16 tally, not a binding-election key, and not an audit.

A poll with guardians has no key on the Node: a Feldman **t-of-n** set of guardians holds it together. (A poll without guardians, `site_key`, uses the same scheme with one guardian, the Node itself. Its operator could open a single ballot, but the ballot does not say whose it is.)

### How it works

- **Key generation** is distributed. Each guardian deals a polynomial of degree `t - 1` and publishes Feldman commitments `C_k = a_k·G` on P-256. There is no trusted dealer.
- **Every deal proves that its guardian knows their own part** of the key (a Schnorr proof for `C_0`, bound to the seat and to all commitments). Without it, in an n-of-n set, the last guardian to deal could choose numbers that cancel the others' and keep the whole key alone. The Node refuses a deal without the proof (`BAD_DEAL_PROOF`), and `finalize` checks everyone's again, so no guardian has to take the Node's word. A deal made by an older tool has to be made again.
- **Shares** travel encrypted to each guardian's transport public key (`RTv1` ECIES). The Node stores those ciphertexts and the commitments. A guardian finalizes only after every received share matches its commitments.
- **Ballots** are one ElGamal ciphertext per option (`AG` envelope), encrypted to the joint public key `Y = Σ C_{i,0}`, with proofs that each option is 0 or 1 and that every question stays within its limit.
- **Only the sum is opened.** The Node adds the ciphertexts up, option by option. Guardian `i` publishes `P_i = x_i·R` for each sum and a Chaum-Pedersen proof that `log_G(Y_i) = log_R(P_i)`, where `Y_i` is the Feldman verification key for index `i`. Lagrange combination of `t` partials gives the totals. The joint scalar is never put together. The CLI and the Node refuse a partial for a single ballot (`PER_BALLOT_OPEN_DISABLED`).
- **Ranked questions are the exception.** Rankings cannot be added up, so guardians open each sealed ranking, listed under a random id. See "Ballot unlinkability" in [`OPERATOR.md`](./OPERATOR.md).
- **t - 1** partials open nothing. A partial whose proof fails is rejected (`BAD_PARTIAL`), including when other partials would have been enough.

The public ceremony record still says `"aggregation": "undecided"`, a value kept from before the sum was chosen. The result itself says `"homomorphic"`.

### Admin flow

Create the election with `tallyScheme: "opens_ballots"`, `threshold` (≥ 2), and `guardianCount` (2–16, and ≥ threshold). The back office at `/back-office#tally` enrolls guardians, accepts deal JSON, and accepts partial JSON.

| Step | Who | Call |
| --- | --- | --- |
| Enroll transport key | tally operator | `POST /api/elections/:id/guardians` |
| Publish deal | tally operator | `POST /api/elections/:id/guardians/deals` |
| Read encrypted shares | guardian | `GET /api/elections/:id/guardians/:index/inbox` |
| Public ceremony | anyone | `GET /api/elections/:id/tally-key` |
| Submit partials | tally operator, after cutoff | `POST /api/elections/:id/guardians/partials` |
| Post tally | tally operator | `POST /api/elections/:id/tally` |

Voting is rejected with `CEREMONY_INCOMPLETE` until every guardian has dealt and the joint key is on the election. Partials are checked against the Feldman verification key before they are stored, and checked again when the tally opens envelopes.

### Guardian CLI

From the repository root:

```bash
node apps/node/scripts/guardian.mjs init --index 1 --id alice --out alice.json
node apps/node/scripts/guardian.mjs deal --secret alice.json --threshold 2 --roster roster.json --out deal.json
node apps/node/scripts/guardian.mjs finalize --secret alice.json --deals deal1.json,deal2.json,deal3.json --threshold 2 --guardians 3 --out share.json
node apps/node/scripts/guardian.mjs partial --share share.json --election ELECTION_ID --envelopes envelopes.json --out partials.json
node apps/node/scripts/guardian.mjs verify --partial partials.json --ceremony ceremony.json --envelope 0x... --ballot-hash 0x... --election ELECTION_ID --index 1
```

`alice.json` and `share.json` are secret. `deal.json` and `partials.json` are what the admin posts (`enroll`, `post-deal`, and `post-partials` subcommands take `--base` and `--cookie`).

`roster.json` is `[{ "index": 1, "transportPublicKey": "0x04..." }, ...]`.

### Honest limits

- The group is NIST P-256 via `@noble/curves`, with WebCrypto for the hybrid envelope and for transport encryption. This is not a formal proof of the implementation.
- `t` guardians who work together outside this software can open any single ballot they are given; the Node and the tally operator have them all. Threshold decryption removes the single operator key. It does not protect against a quorum. The ballot still does not say who cast it.
- The admin enters the roster. Guardians should compare the transport keys and the joint key with each other before the poll opens (`finalize` prints the joint key; `GET /api/elections/:id/tally-key` shows the one voters encrypt to).
- `sum_only` (an operator types the counts in) exists for the test suite only (`NODE_ENV=test`). Everywhere else the node refuses it.
- MockVerifier and the missing Groth16 ceremony are unchanged.
- English UI copy matches this ceremony. Other locale catalogs may still describe the old threshold-1 demo key until they are translated.
