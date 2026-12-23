# ZK-Voting

**NOT FOR PROFIT** — civic public good. Not a commercial product. See [`NOT_FOR_PROFIT.md`](./docs/NOT_FOR_PROFIT.md).

> **Monorepo layout:** this folder (`voting_node/`) holds the app. The Solidity package lives at the
> repository root in [`../smart-contracts/`](../smart-contracts) and the landing page in
> [`../site/`](../site). Commands in this README run from `voting_node/`.

A **zero-knowledge, Ethereum-settled voting and polling system** that anyone can self-host, fork
and rebrand, the way a community runs its own Discourse.

## Quickstart

You need Docker. On your own server, or on your computer to try it out:

```bash
git clone https://github.com/mrabino1/zk-voting.git
cd zk-voting/voting_node
./setup.sh
```

It asks for the site's address (leave it empty to try it out), makes the passwords, starts everything and prints a
link. Open it: name, looks, languages, texts, email and civic votes are all chosen in the browser, on `/setup` first and
in **Site admin** later. `./update.sh` brings newer versions and leaves your choices alone.

**On Coolify** there is nothing to type at all: deploy your fork with Base Directory `/voting_node` and Docker Compose
Location `/docker-compose.coolify.yml`, and open the site.

Guides: [your own server](./docs/self-hosting/docker-compose.md), [Coolify](./docs/self-hosting/coolify.md),
[first launch](./docs/self-hosting/first-launch.md), [a machine for proofs](./docs/self-hosting/prover.md). For a site that only your own
tailnet reaches there is [`docker-compose.tailscale.yml`](./docker-compose.tailscale.yml).

## Self-hosting docs

The same guides are served by every node at **`/docs`** and live in
[`docs/self-hosting/`](./docs/self-hosting/README.md).

| Install | Run and upgrade |
| --- | --- |
| [Overview](./docs/self-hosting/README.md) | [Upgrading](./docs/self-hosting/upgrading.md) |
| [Requirements](./docs/self-hosting/requirements.md) | [Backups](./docs/self-hosting/backups.md) |
| [Docker Compose quickstart](./docs/self-hosting/docker-compose.md) | [Rollback](./docs/self-hosting/rollback.md) |
| [Coolify](./docs/self-hosting/coolify.md) | [Rolling updates](./docs/self-hosting/rolling-updates.md) |
| [Dokploy, CapRover, plain Compose](./docs/self-hosting/other-platforms.md) | [Forking and staying current](./docs/self-hosting/forking.md) |
| [Tailscale sidecar](./docs/self-hosting/tailscale.md) | [Health checks](./docs/self-hosting/health-checks.md) |
| [Configuration reference](./docs/self-hosting/configuration.md) | [Community forum (Discourse)](./docs/self-hosting/discourse.md) |
| [First launch](./docs/self-hosting/first-launch.md) | [Customizing](./docs/self-hosting/customizing.md) |
| [A machine for proofs](./docs/self-hosting/prover.md) | |

Day-two operations, guardians and keys: [`docs/OPERATOR.md`](./docs/OPERATOR.md).

---

## Not for profit

This software is **not a commercial product**. A city, county, union, cooperative or school should
be able to run a binding election with **public verifiability** and **private ballots**.

- There is **no token**, **no paid tier** and **no vendor lock-in**.
- Jurisdictions may run it **at cost** (hosting, L1 gas). Voters never pay.
- Voter data is not a product.

License: AGPL-3.0-or-later. Full charter: [`NOT_FOR_PROFIT.md`](./docs/NOT_FOR_PROFIT.md).

---

## Contents

- [Two kinds of contest](#two-kinds-of-contest)
- [Current status and known limits](#current-status-and-known-limits)
- [Repository layout](#repository-layout)
- [How to run and test](#how-to-run-and-test)
- [How a civic vote works](#how-a-civic-vote-works)
- [How a poll works](#how-a-poll-works)
- [Identity, registration and eligibility](#identity-registration-and-eligibility)
- [Disqualification and due process](#disqualification-and-due-process)
- [Ballots and aspects](#ballots-and-aspects)
- [Roles](#roles)
- [Privacy, coercion and verifiability](#privacy-coercion-and-verifiability)
- [Forking](#forking)
- [Voting subdomain](#voting-subdomain)
- [Community discussion (optional Discourse)](#community-discussion-optional-discourse)
- [What this system will not do](#what-this-system-will-not-do)
- [Development](#development)
- [Glossary](#glossary)
- [Related work](#related-work)
- [Legal and policy note](#legal-and-policy-note)

---

## Two kinds of contest

Whoever makes a contest picks one:

| | **Civic vote** | **Poll** |
| --- | --- | --- |
| Where it is counted | **ZkVotingRollupV2** on Ethereum, on this site's own L2 | On your server |
| What is ever opened | **Only the total**, by k of n guardians, with a proof that Ethereum checks | Only sums, with a proof: by the site (`site_key`) or by t of n guardians. Orders of choice are opened one by one, without a name |
| Interim results | None. No partial sum can be opened | Hourly, after a minimum of votes |
| Questions | Choose exactly one answer per question, at most 8 answers in all; an Abstain answer lets voters skip one | One or several answers, order of choice (IRV); token polls also approval and weighted |
| Too few ballots | Below a number that is fixed before the start (at least 5) the total stays closed for good | `RESULTS_MIN_VOTES` for the numbers per answer |
| Token weighting | No | ERC-20 token polls (`POLLS_ENABLED`) |
| Privacy | The strongest that this software offers | Weaker, and the pages say so |

![ZK-Voting civic vote workflow: identity is not the ballot; publish, register, vote, close, decrypt the sum, results; Node, L2 operator and Ethereum L1](./docs/images/election-workflow.png)

Diagram source: [`docs/diagrams/election-workflow.mmd`](./docs/diagrams/election-workflow.mmd) (`npm run docs:workflow`).
Design of the civic path: [`smart-contracts/docs/ROLLUP.md`](../smart-contracts/docs/ROLLUP.md).
Polls: [`docs/POLLS.md`](./docs/POLLS.md).

---

## Current status and known limits

| Area | State |
| --- | --- |
| **Audit** | **None yet by anybody outside the project.** Nothing binding before that. Ethereum mainnet cannot be chosen. |
| `ZkVotingRollupV2` and its verifiers (L1) | In the repository, tested: independent L2s, elections that every guardian has signed, batches and results that are proved, forced ballots, replaceable verifiers. **Not on a public chain yet.** Design: [ROLLUP-V2](../docs/proposals/ROLLUP-V2.md) |
| Prover (`prover`, Rust, Plonky2) | Proves every ballot on the voter's device, every batch, and every result, with 100 bits of security (on the usual assumption about FRI) and no trusted setup. 3.4 ballots a second on 4 processors ([more machines](./docs/self-hosting/prover.md)) |
| L2 operator (`l2/rollup`) | Takes ballots, makes and settles batches. Also the operator of the first contract, for votes that are still on it |
| Site (`apps/node`) | Everything for voters, guardians and the office in the browser; `/setup`, Site admin; Postgres |
| Practice chain | Part of every installation (service `l1`). Its contract believes this server, and the pages say so |
| Sepolia, Hoodi | Can be chosen on `/setup`. Rehearsed on a local chain with the same contracts and real proofs, not on those networks themselves |
| Polls | Counted by the site: several answers, order of choice, hourly publication, a proved count, ERC-20 token polls. Polls with guardians are **not for production** |
| Languages | Ten on the pages and in the emails. In English only: Site admin, the back office, the explorer, the documentation, and the PDFs (receipts of polls, official results) |
| Accessibility | Checks with axe for WCAG 2.2 AA on the main pages ([`docs/ACCESSIBILITY.md`](./docs/ACCESSIBILITY.md)) |
| Bot API | Public `/api` docs, OpenAPI and `llms.txt`; personal API keys on `/me` ([`docs/BOT_API.md`](./docs/BOT_API.md)) |
| Independent check | `tools/auditor` checks a civic vote with an Ethereum server of your choice, without believing the site ([`docs/AUDITOR.md`](./docs/AUDITOR.md)) |

Also know:

- How many ballots an election has is public on L1 after each batch. No ballot of a civic vote is there, only encrypted
  sums and one number for each ballot that says nothing about its voter.
- Enough guardians together with the operator's data could open single ballots, which still do not say whose they are.
- One ballot per person and civic vote, and it is final. Polls can allow voting again (`ALLOW_REVOTE`).
- Voters can show a buyer how they voted if they want to. Nothing here prevents that.
- Votes that were made on the first contract, `ZkVotingRollup`, go on there until they are counted. It has no proof for its
  batches ([ROLLUP.md](../smart-contracts/docs/ROLLUP.md)).

---

## Repository layout

```text
voting_node/
  setup.sh, update.sh   install and update; prover.sh: a machine that makes proofs
  apps/node/            the site: Express API + vanilla JS pages (public/), civic votes (src/rollup/)
  l2/rollup/            L2 operator (v2/: for ZkVotingRollupV2), l2/relay: hides voters' addresses
  prover/               circuits, prover and its service (Rust); box/: the prover on another machine
  packages/ballot/      what voters' and guardians' devices run (WebAssembly)
  packages/             @zk-voting/types, proof-helpers, chain-client
  circuits/             The first circuits (Circom, Groth16) and their scripts; retired
  tools/                setup, deploy, auditor, load harness
  scripts/              start-anvil, deploy, ABI export, image smoke, migrations-verify
  docs/                 operator docs; docs/self-hosting is served at /docs
  docker-compose.yml    node, l2, db, l1 (the practice chain), https
../smart-contracts/     ZkVotingRollupV2 (src/v2), the first ZkVotingRollup, libraries, verifiers, Foundry tests
```

The Node talks to the rollup. It is never a second, private source of a civic vote's truth.

---

## How to run and test

**Full stack:** see [Quickstart](#quickstart).

**Without Docker** (development):

```bash
npm ci
npm run dev                               # the site on :3000 (JSON store under apps/node/data/)
npm run prover:build && npm run ballot:build   # once: prover (3 minutes) and the devices' program (1 minute)
```

Civic votes need a chain, the contract and an operator as well: [L2](./docs/L2.md) has the commands.

**Tests:**

```bash
npm test                                  # everything below
npm run test:node                         # the site; whole votes in real browsers (needs Chrome)
npm run test:l2                           # operator, against a local chain (needs Foundry)
npm run test:contracts                    # cd ../smart-contracts && forge test
npm run prover:test                       # circuits and prover (needs Rust)
npm run test:packages && npm run test:setup && npm run test:docs && npm run test:auditor && npm run test:fullstack
ZKV_E2E_REAL_PROVER=1 node --test l2/rollup/test/v2-real-prover.test.mjs   # real proofs, some minutes, 10 GB
```

Host menu: `./system_actions.sh` (status, logs, health, deploy).

---

## How a civic vote works

1. **Prepare.** Somebody who runs votes makes it under **Office > New vote** and invites guardians, two or more, by a link.
2. **The key.** Each guardian opens the link and, in their own browser, makes a part of the key. Together these parts are the key
   that ballots are closed with; nobody has it. Then each guardian reads the questions and times and signs them. Only with all
   signatures does the contract take the vote, and from then on nothing about it can change.
3. **The roll.** People register. Their device makes an entry for this vote alone out of their passkey, and the office admits
   them. When registration closes, all entries go to Ethereum together. The roll is public and says no names.
4. **Voting.** The voter's device reads the vote from Ethereum and compares it with what the page shows. It encrypts the ballot, proves
   that it is a valid one by somebody on the roll, without saying who, and sends it to the operator without cookies, best through a
   [relay](./docs/L2.md#the-v2-rollup-zkvotingrollupv2) that hides its internet address. Everybody can vote once. If the
   operator refuses a ballot, it can go straight to Ethereum.
5. **Batches.** The operator adds the encrypted ballots up and proves that it did so rightly. Ethereum checks each proof and keeps the
   encrypted sums.
6. **The result.** After the end the guardians open their parts, in their browsers. As soon as enough have, anybody can prove the
   total, and Ethereum checks that as well. With too few ballots the total stays closed for good.

If the operator is gone, somebody else can go on, and requests that wait for three days can be settled by anybody. The design, with
what it protects against and what not: [ROLLUP-V2](../docs/proposals/ROLLUP-V2.md).

---

## How a poll works

Polls run on the Node and keep features a civic vote cannot have: several questions, ranked
choice (IRV), interim disclosure, and token weighting.

- Ballots are encrypted in the browser and relayed without the voter's session.
- Turnout publishes **hourly** from the first ballot, 30 minutes after each hour closes
  (`DISCLOSURE_DELAY_SECONDS`); an hour under `DISCLOSURE_MIN_BLOCK_VOTES` ballots merges forward.
- Per-choice counts wait until `RESULTS_MIN_VOTES` voters have cast, or until the end.
- `opens_ballots` polls are tallied by t-of-n guardians (P-256 Feldman, **NON-PRODUCTION**;
  [`docs/TALLY_GUARDIANS.md`](./docs/TALLY_GUARDIANS.md)).
- Token polls weight by an ERC-20 on Ethereum mainnet; they are public, signal-only polls
  ([`docs/POLLS.md`](./docs/POLLS.md)).
- With token polls on, `/delegates` is a delegate directory with signed profiles and gasless
  delegation (`delegateBySig`): the holder signs, anyone submits and pays the gas, and the
  Node never sends a transaction ([`docs/POLLS.md#delegates`](./docs/POLLS.md#delegates)).
- `ALLOW_REVOTE` lets a poll voter replace their ballot until the deadline.
- Token polls can allow changing a vote per poll (`allowRevote`), and token holders can propose polls (`POLL_PROPOSERS=holders` or `both`).

---

## Identity, registration and eligibility

People sign in with a **passkey** (up to 5) or an **email code**; an administrator can switch on Ethereum wallets
(setting `SIGN_IN_METHODS`). When the site can send email, every sign-in also takes a code from an email. Smart cards and
driver's licences exist as mock-ups for demos only. Some polls also ask for a **vote PIN** (4 to 8 digits, tapped on a shuffled keypad).
WebAuthn **PRF** gives the voter's device a secret from the passkey; the roll has an entry made from it, never a name
or a wallet address. In civic votes that entry is another one for every vote, so nobody can tell that two of them are the same person.
[`docs/IDENTITY.md`](./docs/IDENTITY.md), [`docs/PASSKEYS.md`](./docs/PASSKEYS.md).

Registration ends in a commitment on the roll. A voter's `POST /api/elections/:id/register` is
**pending** until a registrar of that jurisdiction approves it; officers can add a commitment
directly. The Node keeps the clerk's file (name, documents) off chain; the roll has only
commitments.

Voter statuses: not registered, pending review, registered, eligible, disqualified (with the
public reason code), ballot recorded.

**Proxy voting (member elections, opt-in).** For co-ops, HOAs, unions and clubs with a hand-kept
roll, the clerk can turn on `proxyVoting` (`{ enabled, maxPerProxy, deadline, disclosure }`) when
creating or editing a draft. It is off by default and bound into `ballotSpecHash`. A member on
the roll appoints another member on the same roll (`POST /api/elections/:id/proxies`); the proxy
accepts, then takes the member's one vote pass with `onBehalfOf` and casts a normal blind ballot
for them. Rules: both are on the roll and not disqualified; no chains (a member who appointed a
proxy cannot hold one, and a proxy cannot appoint one); a proxy holds at most `maxPerProxy`
(default 1, pending offers count); appointments close at the deadline (default the start); the
member may revoke until the proxy takes the pass, and the clerk or a registrar may revoke with a
reason; one pass per member, so whoever takes it first wins, and a member who takes their own
pass ends their appointment. With proxy voting on, the vote pass is the roll gate (signed in, on
the roll) and every ballot needs one. **A proxy ballot is not secret from the proxy**, and the
appointment is public by default (`disclosure: "officers"` keeps names to the clerk and
registrars). Civic votes settled on the rollup refuse it (`PROXY_NOT_SUPPORTED`): the ballot
nullifier there comes from the voter's own passkey secret, which a proxy cannot produce without a
protocol change. See [`docs/research/vote-delegation.md`](./docs/research/vote-delegation.md).

---

## Disqualification and due process

**Registered ≠ allowed to vote.** An officer can bar a registered person from an election with a
public **reason code** and the hash of sealed evidence:

| Code | Meaning (illustrative) | Code | Meaning |
| --- | --- | --- | --- |
| 1 `NOT_OF_AGE` | Below voting age | 8 `ALREADY_VOTED` | Ballot already accepted |
| 2 `NOT_RESIDENT` | Not a resident | 9 `COURT_ORDER` | Barred by a court |
| 3 `NOT_CITIZEN_OR_MEMBER` | Fails membership rule | 10 `INELIGIBLE_STATUS` | Jurisdiction-specific status |
| 4 `DUPLICATE_IDENTITY` | Registered twice | 11 `FRAUD_HOLD` | Registrar hold |
| 5 `DECEASED` | Death recorded | 12 `EXPIRED_OR_SUSPENDED` | Lapsed registration |
| 6 `MOVED_OUT` | Left the jurisdiction | 13 `SANCTION_OR_PROHIBITION` | Legal prohibition |
| 7 `DISTRICT_MISMATCH` | Wrong district | 14 `OTHER` | Needs a memo reference |

- In a civic vote people can be taken off the roll until shortly before the start (when registration closes an hour before, until about
  20 minutes before). After that the roll is final on Ethereum, and the site says so.
- The **fact** of a disqualification and its code are public; the evidence and the person's file
  are not; a ballot is never attached to it.
- Revoking a disqualification is its own auditable event. Nothing is silently deleted.

The failure mode this guards against: a clerk who can quietly drop a person from a private
database the night before the vote.

---

## Ballots and aspects

Question types in the Node: `YES_NO`, `SINGLE_CHOICE`, `MULTI_CHOICE`, `RANKED` (IRV),
`MEASURE`, `ARTICLE`. A **civic vote** asks for one choice per question (`YES_NO`, `SINGLE_CHOICE`, `MEASURE`, `ARTICLE`, or
`MULTI_CHOICE` with one selection), with at most 8 options over the whole ballot. L1 stores the layout with the
election, and results show one table per question. A voter must answer every question: to skip
one, they choose its Abstain option, so the clerk adds one wherever skipping should be allowed.
A **poll** can carry several questions on one envelope, plurality or ranked choice;
sealed ranked choice and its trade-offs are described in [`docs/POLLS.md`](./docs/POLLS.md).
The ballot definition is hashed, so the UI cannot later show a different question.

---

## Roles

| Role | On the site | On L1 (civic votes) |
| --- | --- | --- |
| Voter | Register, see where they stand, vote, keep a receipt; appoint, accept or revoke a proxy where a poll allows it | Can bring a refused ballot there themselves |
| Proxy (member elections) | Votes for a member who appointed them; sees that vote | Not in civic votes |
| Registrar | Admits people; views and revokes proxy appointments with a reason | Entries on the roll, through the site's account |
| Disqualification officer | Takes people off the roll, with a public reason | Until registration closes |
| Clerk | Makes votes and polls, invites guardians, calls a vote off before it starts | Elections of this site's L2, through its account |
| Guardian | A page of their own, `/guardian/<id>` | Signs the election; opens a part of the total |
| Tally operator | Counts polls | |
| Super admin, admin | The site: settings, looks, people; `/setup` and Site admin | Admin of the site's L2 |
| Anybody | Reads public pages and the API | Ends a vote after its time, brings proofs and results |

The operator puts ballots into batches. It cannot make an election, change a roll or a ballot, leave out a ballot that went to L1,
or invent a result.

---

## Privacy, coercion and verifiability

| Goal | Approach |
| --- | --- |
| Privacy of choice | Ballots are encrypted on the voter's device. Of a civic vote only the total is ever opened; of a poll, only sums. |
| Unlinkability | A ballot comes without session or name. In a civic vote its proof says "somebody on this roll, once" and nothing else, and a relay can hide the internet address. In a poll a blind vote pass separates the person from the ballot. |
| Verifiability | Ethereum checks a proof for every batch and every result of a civic vote. Anybody can see there that it is the vote that the guardians have signed, with the page of the result or with `tools/auditor`. |
| Coercion | Receipts list hashes only and cannot prove a choice. Polls may allow revoting. MACI-style collusion resistance is not implemented. |
| Disqualification transparency | Reason codes are public so a mass purge cannot hide. |
| Proxy voting (opt-in, member elections) | **Not secret from the proxy**: the proxy marks the ballot. The ballot itself is still blind and cookie-less. The appointment (member → proxy) and its use are public by default, or visible to officers only; the explorer logs each step (an officer's revoke reason as a hash). Off by default; refused on rollup civic votes. |

Brief for officials: [`docs/how_voters_privacy_is_protected.md`](./docs/how_voters_privacy_is_protected.md).
Threat model: [`docs/THREAT_MODEL.md`](./docs/THREAT_MODEL.md).

---

## Forking

Forking is **the intended way** to run ZK-Voting. A jurisdiction copies the Node, runs it on its
own host, and keeps taking upstream releases. Every fork has an L2 of its own on the **one shared** contract. Name, looks,
texts and settings are kept with the site, not in the code, and what goes further belongs into a plugin, so that new
versions fit without conflicts.

Guide: [Forking and staying current](./docs/self-hosting/forking.md). AGPL-3.0-or-later: a
modified Node run as a network service must offer its source.

### Voting subdomain

Give the site a name of its own that you control, for example `vote.example.org`: `./setup.sh` asks for it, and on Coolify it
is the domain of the service `node`. Voters open it, passkeys belong to it, and links and QR codes show it. Choose it before
anybody registers; with another name everybody has to register again. HTTPS comes with the installation, unless a proxy of your own
does it.

---

## Community discussion (optional Discourse)

A vote tells you *what* people want; a conversation tells you *why*. We encourage operators to run
an open-source [Discourse](https://www.discourse.org) forum next to the Node, on its own subdomain.
It is optional; nothing in the app depends on it.

Rules that protect the ballot: nobody is ever asked how they voted; forum accounts are never
linked to ballots, receipts, nullifiers or credentials; vote-buying and coercion are removed; a
civic vote has no counts to discuss until its final sum is certified.
Guide: [Community forum](./docs/self-hosting/discourse.md).

---

## What this system will not do

- Guarantee that a government must use it, or that it satisfies an elections statute.
- Put voters' addresses or ID numbers on Ethereum.
- Let a disqualified person vote "privately anyway". Privacy is for the choice, not the roll.
- Hide mass disqualification behind zero knowledge.
- Charge voters, sell the software, or wrap it in a token.

---

## Development

- **Branches:** `test/unstable` is the development line; `master` is production. See
  [`CONTRIBUTING.md`](../CONTRIBUTING.md).
- **Tooling:** Node.js 24.7+, npm workspaces, vanilla JS front end (no bundler), Foundry
  (`forge test`), Rust for the prover and for what voters' devices run, and Circom 2 for the
  first circuits only, which are retired.
- **Image check:** `./scripts/migrations-verify.sh` builds the production image and boots it with
  dummy secrets and a 384 MB cap; `/health` must answer within 120 seconds.
- **Workflow diagram:** `npm run docs:workflow` renders
  [`docs/diagrams/election-workflow.mmd`](./docs/diagrams/election-workflow.mmd).

Still ahead of a binding civic vote: an audit by professionals, the circuits first, and the contract on Ethereum. Do not take the
practice chain or polls with guardians for production cryptography.

---

## Glossary

| Term | Meaning here |
| --- | --- |
| **ZkVotingRollupV2** | The one contract on Ethereum on which every site has an L2 of its own for its civic votes. |
| **ZkVotingRollup** | The first contract. Votes that are on it go on until they are counted. |
| **L2 operator** | Takes ballots, puts them into batches and brings them to L1 with a proof (`l2/rollup`). |
| **Prover** | The program that makes these proofs (`prover`), on the site's server or on [another machine](./docs/self-hosting/prover.md). |
| **Relay** | Passes ballots on without the voter's internet address. Somebody who has nothing to do with the site should run it. |
| **Civic vote** | A vote that Ethereum counts; only its total is ever opened. |
| **Poll** | A vote counted by the site; weaker privacy, more kinds of questions. |
| **Guardian** | Holder of one share of an election's decryption key (k-of-n). |
| **Withheld** | The total of a civic vote with too few ballots; it is never opened. |
| **Jurisdiction** | The body that owns a roll and its elections. |
| **Roll** | The registered identity commitments of an election. |
| **Nullifier** | One number for each voter and vote, made from the device's secret: a person is counted once, and it does not say who. |
| **Vote pass** | Polls: a blind-signed token, one for each voter, that lets a ballot in without saying whose it is. |
| **Poll book** | The Node's record of who took a vote pass, never of which ballot is whose. |
| **`localElectionId`** | The Node's own numeric sequence for an election (the poll proof's electionId). |
| **`rollupElectionId`** | A civic vote's election id on L1. |
| **Voting FQDN** | The site's name (`VOTE_FQDN`). |

---

## Related work

This project is not a fork of these; they are prior art:

- [Lighter](https://lighter.xyz) and zkSync Lite — the app-specific rollup pattern ZkVotingRollup follows: L1 enforces, an operator proves, a priority queue and desert mode keep the operator honest.
- [MACI](https://maci.pse.dev/) — collusion-resistant on-chain voting.
- [Semaphore](https://semaphore.pse.dev/) — anonymous group membership proofs.
- [ElectionGuard](https://www.electionguard.vote/) — homomorphic tallying with guardian threshold decryption.

---

## Legal and policy note

This repository describes software for running elections and for **denying a registered person a
ballot** under coded rules. It is not legal advice. Reason codes, notice, appeals, retention of
identity files, and whether an Ethereum record satisfies an elections code are jurisdiction
specific. Do not run a binding public election on this stack without your own counsel and
statutory authority.

The intent is that **eligibility and disqualification are visible as process**, while
**individual political choice is not**. A deployment that inverts that (public ballots, secret
purges) misuses this design.
