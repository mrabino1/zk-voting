# Independent auditor tooling

**NOT FOR PROFIT** — civic public good. Not a commercial product. See [`/NOT_FOR_PROFIT.md`](./NOT_FOR_PROFIT.md).

This pack lets an observer, losing candidate, or court **export public election artifacts** and **verify tally / uniqueness invariants offline** without the Node’s private database (`apps/node/data/zk-voting.json`). The Node is allowed to be down. Canonical truth is the chain; the Node may publish a convenience JSON pack of already-public fields.

It does **not** replace a trusted-setup ceremony.

---

## Civic votes: `verify-vote`

The contract checks every ballot, every sum and the result itself: a wrong count has no proof, whoever runs the site. What
is left for an observer is to see that the vote on Ethereum is the one that people were shown, and what came out. That
takes the address of any page of the vote, and an Ethereum server that you trust:

```bash
git clone https://github.com/mrabino1/zk-voting.git && cd zk-voting/voting_node && npm ci
node tools/auditor/cli.mjs verify-vote https://vote.example.org/elections/ID/results --rpc "$L1_RPC" --contract 0x…
```

It prints the questions with the numbers that Ethereum has, and what it has checked:

| Check | What it means |
| --- | --- |
| `contract` | The vote is on the contract that you have named. Without `--contract`, compare the address in the answer with an [official source](../../README.md#contract-address) yourself. |
| `questionsOnL1` | Ethereum has the hash of the questions and options that you read here. |
| `guardiansSigned` | Every guardian has signed them, with the times, the key and the rules. |
| `timesOnL1`, `threshold` | Ethereum has the same start and end, and the same number of guardians and ballots for a result. |
| `countsFit` | In every question the numbers add up to the number of ballots. |
| `proofsChecked` | The contract checks proofs. On a practice chain it believes whoever runs the site, and the answer says so. |

On the server of the site everything for it is there already, and the practice chain can only be reached from there:

```bash
docker compose exec node node ../../tools/auditor/cli.mjs verify-vote http://127.0.0.1:3000/elections/ID --rpc http://l1:8545
```

The site is asked for the signed papers only (`GET /api/elections/ID/rollup/papers`), and none of what it says is believed.
Keep a copy of that answer during the vote, and the check needs nothing from the site later. Exit code 0: in order; 2: not in
order; 3: in order, but only practice; 1: it could not be checked. `--json` is for programs.

What nobody can see from outside: whether the people whom the registrar has admitted are the right ones. The roll is on
Ethereum as a list of numbers, so its length and every change are public.

The site makes the same check for its visitors (`/outcomes/ID`).

---

## Votes on the first contract: `verify-rollup`

This is for votes from before December 2026 (`ZkVotingRollup`). They are audited from Ethereum alone. Give the program an RPC, the ZkVotingRollup address and the
L1 election id (`rollupElectionId`); it needs neither the Node nor the L2 operator:

```bash
node tools/auditor/cli.mjs verify-rollup --rpc "$L1_RPC" --rollup 0x… --election 4 [--from-block N]
```

When `L1_RPC_AUTH_TOKEN` is set, those L1 calls send `Authorization: Bearer <token>`. Leave it empty when the endpoint does not. The value is never logged.

It re-derives what the contract checked (`tools/auditor/rollup.mjs`):

| Check | How |
| --- | --- |
| `ballots.pubdata`, `ballots.count` | Decodes every executed batch's pubdata from its `commitBatch` calldata, counts the election's ballots once per nullifier (accepted forced ballots included, replacements counted once), and compares with the ballot count L1 stored at close. |
| `key.joint` | The joint key equals the sum of the constant terms of the guardians' Feldman commitments (dealers in good standing). |
| `floor` | **Withheld** exactly when the ballot count is below `minBallots`. |
| `result.sum`, `result.hash` | For each question of the ballot layout L1 stored (`optionCount`, `questionStarts`), the certified counts of its options add up to the ballot count (`summary.questionSizes` lists the layout); and `keccak256(abi.encode(chainid, rollup, electionId, counts))` matches. |
| `result.shares` | Every k-subset of the guardians who posted decryption shares (up to 64 subsets) opens the final encrypted sum to the certified counts. |

The Node's public outcomes monitor (`/outcomes/:id`, `GET /api/outcomes/:id` → `verification.l1`) runs
the same checks against L1 for every civic vote (cached once the vote is finished), so observers
see them without installing anything. Set `ROLLUP_DEPLOY_BLOCK` on a public chain.

Exit status `0` when every check passes, `2` when one fails. Before the vote closes it reports the
ballots so far and skips the result checks. Nothing it reads can reveal a choice: it sees the final
sum and the shares of it, never a ballot.

---

## Polls: bundles

---

## What is in a bundle (`zk-voting.auditor.v1`)

| Field | Why it is public |
| --- | --- |
| `contracts` | Factory, inbox, election, verifier, registries |
| `roots` | Eligible root, disqualification root, `ballotSpecHash` |
| `window` | `startTime`, `cutoffTime` |
| `acceptedBallots` | Unique nullifiers that were accepted (one ballot each) |
| `disclosedBallots` | `nullifier`, `ballotHash` — **not** choices, not re-vote generations |
| `tally` | Posted per-option counts when the election is tallied |
| `coercion` | `one-ballot-per-nullifier`; `receiptsProveChoice: false` |

Never in a bundle: civil names, evidence files, trapdoors, option ids, `userId`, relayer private keys, `supersededHashes`.

---

## CLI

From the repository root (Node.js 24.7 or newer):

```bash
# Verify a JSON file (no network, no Node DB)
node tools/auditor/cli.mjs verify --file bundle.json

# Export from the Node’s *public* HTTP (not zk-voting.json)
node tools/auditor/cli.mjs export-node --base http://127.0.0.1:3000 --election 1 --out bundle.json
node tools/auditor/cli.mjs verify-node --base http://127.0.0.1:3000 --election 1

# Print a fixture that already satisfies the invariants
node tools/auditor/cli.mjs fixture
```

Root npm scripts: `npm run auditor -- verify --file bundle.json` and `npm run test:auditor`.

Node convenience route (same JSON the CLI consumes):

```http
GET /api/elections/:id/artifacts
GET /api/config
GET /api/outcomes
GET /api/outcomes/:id
```

`/api/config` includes public contract addresses when configured. It never includes the relayer key.

---

## Invariants the verifier checks

1. Unique nullifiers (one disclosed row per nullifier). Duplicate rows fail.
2. `acceptedBallots >=` that unique count (hourly disclosure may hide not-yet-public votes).
3. Tally: if `tally.questions` lists plurality aspects, each aspect’s counts must respect `acceptedBallots` (undervotes allowed; a concatenated multi-question vector is **not** a unique-voter sum). If only a legacy flat `tally.counts` vector is present, `sum(counts) == acceptedBallots`. Solidity `Tally` still assumes that single-vector invariant.
4. Disclosed rows have no `choice` / `optionId` / `userId`.
5. No linkage artifacts: non-empty `supersededHashes` or `generation != 1` fail. The pack shows one current ballot hash per nullifier.
6. Receipts cannot prove choice (`coercion.receiptsProveChoice === false` when the field is present). If `coercion.policy` is present it must be `one-ballot-per-nullifier`.
7. `startTime < cutoffTime`; NFP label; schema id. Contract addresses are included when known; Node-only packs may omit them and still check uniqueness and tally.

The Node rejects a second ballot for a nullifier (`NULLIFIER_USED`) unless re-vote is enabled for a poll, and keeps one current `ballotHash` per nullifier. Double voting remains impossible. Auditors do not see a previous hash or a marker that ties two ballots together.

---

## How this lines up with the coercion slice

Voters may change their mind **privately** on the ballot form before submit. After a nullifier is accepted they **cannot** recast. Last-vote-counts / re-vote supersession is **not** implemented. A receipt lists hashes only; it is not “I voted for X,” and it is not a second ballot.

This is **not** MACI. Full collusion-resistant messaging remains later work.

---

## Threat model (auditor vs Node)

A lying Node can omit or delay a poll's disclosure or refuse to serve `/artifacts`; a poll pack is only as good as the Node that serves it. A civic vote does not depend on the Node: `verify-rollup` reads L1 directly.

The Node also hosts `/outcomes`, which runs `verifyAuditorBundle` plus freeze-root and L1 hash checks for every election and groups them before / during / after voting from chain status. That page is a convenience monitor, not a substitute for an independent export.

---

## Token polls (`zk-voting.auditor.poll.v1`)

**NOT FOR PROFIT.** A token-poll pack is not a civic election pack. It lists the poll parameters, disclosed ballots (address, choice, signature, weight evidence), and the official result. It has no `userId` and no nullifier.

```bash
# Download a poll pack from a Node's public HTTP, or download and verify in one go
node tools/auditor/cli.mjs export-node --base https://vote.example.org --poll <poll-id> --out poll-bundle.json
node tools/auditor/cli.mjs verify-node --base https://vote.example.org --poll <poll-id> [--rpc "$TOKEN_RPC_1"]

node tools/auditor/cli.mjs verify --file poll-bundle.json --offline
node tools/auditor/cli.mjs verify --file poll-bundle.json --rpc "$TOKEN_RPC_1"
```

**Offline** the auditor checks that the pack agrees with itself and with the voters' signatures:

- the rules shown hash to `pollParamsHash`, and the title, questions and options to `ballotSpecHash`;
- every ballot is for this poll, signed inside the voting time by its address, follows the question's rules, and its `ballotDigest` is what was signed (with [signature format 3](./POLLS.md#holding-is-the-only-credential) that includes the poll's words and rules);
- one ballot per address, and each status follows from its weight and the minimum;
- the count, turnout, quorum, outcome, `ballotsRoot` and `resultHash` follow from the ballots.

Token weights, the close block and the total supply are then still what the Node says, so the best offline answer is `consistent`, and `notChecked` lists what it does not cover. **With `--rpc`** they are read from Ethereum again: each weight, the last block before the cutoff, the supply, the snapshot block (also against an announced snapshot time), and the start block when tokens must be held since voting opened. Then the answer can be `verified`. Use an RPC of your own choice, not the Node's.

A pack cannot show that a ballot was left out. Look up an address you know on the poll page, or compare the pack with a voter's receipt.

The Node route is `GET /api/polls/:id/artifacts` when `POLLS_ENABLED=1`. The report has a `status`: `verified`, `consistent`, `failed`, or `pending_disclosure`. The CLI exits 0 for the first two, 2, or 3.

**Pending disclosure.** Each ballot's choice stays private until its disclosure hour ends, but the result's `ballotsRoot` and counts cover every ballot. A pack downloaded right after the tally can therefore miss the last hour's ballots. The pack says so: `complete: false`, `ballotCount` (all ballots), and `pendingDisclosure` with the number withheld and `completeAfter` (unix time). The auditor still checks the disclosed ballots (signatures, choices, proofs, weights with `--rpc`) but does not recompute the root or the tally, and reports `pending_disclosure`. Download the pack again after `completeAfter` for a full check. We chose this over publishing hashes of the withheld rows: a row hash can be brute-forced over the few options and reveal a choice early. A pack that says `complete: true` but is missing a ballot fails.

**Contract wallets (ERC-1271).** Offline, a contract-wallet ballot cannot be checked; the report lists it under `contractSignatures` as `unverified (contract wallet)` (`summary.contractWalletsUnverified`). With `--rpc`, the auditor calls `isValidSignature(hash, sig)` on the voter contract at the block where the Node asked (`sigBlock`, reported as `at: "checked_block"`). Packs from before that block was kept are asked at the ballot's vote block, then at the latest block (`at: "vote_block"` or `at: "latest"`). A signature the contract does not accept fails the audit.

**Exclusions.** If an operator excluded `erc20_votes` ballots after a checkpoint mismatch (see [POLLS.md](./POLLS.md#tally)), the result lists each one in `exclusions` (inside `resultHash`) with the `BALLOTS_EXCLUDED` flag. The auditor fails a pack where an excluded ballot is not listed, or a listed one is not marked excluded.
