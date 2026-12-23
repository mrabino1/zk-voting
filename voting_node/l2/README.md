# ZK-Voting L2

**NOT FOR PROFIT** — civic public good. Not a commercial product, not a token and not a business. Jurisdictions run it at cost.

Civic votes run on an application-specific ZK rollup in the [Lighter](https://lighter.xyz) / zkSync Lite pattern.
Every site has an L2 of its own; one contract on Ethereum L1, `ZkVotingRollupV2`, checks a proof for each batch and
each result ([design](../../docs/proposals/ROLLUP-V2.md)). This directory is the L2 **operator**. **Not audited: test
networks only.**

New votes are always on `ZkVotingRollupV2` (`rollup/v2/`). The operator of the [first contract](#the-first-contract) is
here for the votes that are still on it. One process runs both.

| Piece | Job |
| --- | --- |
| `rollup/main.mjs` | The entry point. Takes the environment and what `/setup` has saved, starts the operator, and next to it the one of the first contract if there is a record of that. |
| `rollup/v2/operator.mjs` | Follows the queue on L1, takes ballots, makes batches, and brings batches, their proofs and the results to L1. It can be stopped anywhere, and finds out from L1 what is left to do. |
| `rollup/v2/api.mjs`, `rollup/server.mjs` | The HTTP API (`/v2/…`; `/health` and `/v1/…`). |
| `rollup/v2/l1.mjs`, `rollup/v2/deploy.mjs` | The contract, and how to put it on a test chain without a compiler. |
| `rollup/v2/machines.mjs` | Machines somewhere else that make proofs ([A machine for proofs](../docs/self-hosting/prover.md)). |
| `rollup/v2/desk.mjs` | A command for each step of a clerk and of a guardian, for people who want no site in between (`npm run desk`). |
| `rollup/prover.mjs`, [`../prover`](../prover/README.md) | Starts the prover service (Rust) and talks to it. It holds the state of the L2 and the waiting ballots, and makes the proofs. |
| `relay/relay.mjs` | A relay for sealed ballots, for somebody else to run: it hides voters' addresses from the operator. |
| `../packages/ballot/` | What voters' and guardians' devices run (WebAssembly). |
| `lease/` | The writer lease of the site (`apps/node`). The operator has none: run one process on a data folder. |

## What is public

L1 gets, for each batch and election, the number of its ballots, the encrypted sums over all of them, and one number
for each ballot (its nullifier) that says nothing about its voter. The ballots themselves do not go there, not even
encrypted, unless a voter whom the operator refuses sends one to L1 (`forceBallot`; there is no page and no command for it yet). The operator keeps the encrypted
ballots until their batch is final, and its API never returns one. How many ballots an election has so far is public
with each batch.

## API (default `127.0.0.1:8546`)

| Request | Answer |
| --- | --- |
| `GET /health` | `ok`; `standby` while the rollup is not usable; `starting` or `degraded` with `L2_ALLOW_DEGRADED` on. HTTP 503 with `prover_unavailable` when the prover has stopped: the process then ends itself |
| `GET /v2/status` | Contract, L2, last batches, the key for sealed ballots, the prover, and `troubles`: what does not work right now |
| `GET /v2/batches?limit=50` | Recent batches with their L1 transactions |
| `GET /v2/elections` | Ids, states and times |
| `GET /v2/elections/:id` | The election with its questions, and a path from it to the state root on L1 |
| `GET /v2/elections/:id/roll` | The whole roll, 32 bytes an entry |
| `GET /v2/elections/:id/ballots` | Nullifiers of the ballots that are final on L1, 8 bytes each |
| `PUT /v2/elections/:id/manifest`, `…/ceremony` | The questions, and the guardians' dealings. L1 has the hash of both |
| `POST /v2/elections/:id/shares` | A guardian's part of the result |
| `POST /v2/ballots` | A ballot: 640 bytes and its proof (`application/octet-stream`) |
| `POST /v2/boxes` | `{ boxes: [base64] }`: sealed ballots, from a relay |
| `POST /v2/work/…`, `GET /v2/work` | For machines that make proofs, with a token of their own; how they are doing |

Nobody needs a password for the rest: ballots and guardians' parts carry their own proofs, and what comes in is checked
against L1. A site passes on only what voters, guardians, relays and provers need, under `/l2/v2/…`
(`apps/node/src/routes/l2.mjs`), without cookies and without a log. The rolls and lists of ballots are given out whole on
purpose: to ask for one entry would tell who is asking.

## Run

In an installation there is nothing to do: Docker Compose runs the operator as the service `l2`, with the prover in
its image, and `/setup` tells it which contract to use. By hand, on a private chain, from `voting_node/`:

```bash
npm ci
npm run prover:build && npm run ballot:build    # once; needs Rust (3 minutes and 1 minute)
anvil &                                         # a chain on 127.0.0.1:8545 (Foundry)

export L1_RPC=http://127.0.0.1:8545 ROLLUP_DEPLOYMENT_FILE=$PWD/record.json
# Anvil's public accounts: 0 starts the L2 and is the site's, 1 is the operator's. Never use them elsewhere.
export ROLLUP_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
export OPERATOR_PRIVATE_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d

PRIVATE_KEY=$ROLLUP_PRIVATE_KEY OPERATOR=0x70997970C51812dc3A010C7d01b50e0d17dc79C8 VERIFIER=mock \
  node l2/rollup/v2/deploy.mjs record.json      # the contract, and an L2 on it
npm run l2:operator &
L2_URL=http://127.0.0.1:8546 ALLOW_DEV_LOGIN=1 npm run dev    # the site, on :3000
```

`VERIFIER=mock` takes verifiers that believe everybody. Without it the contract checks real proofs, and the operator
makes them (about 10 GB of memory). [L2](../docs/L2.md#the-v2-rollup-zkvotingrollupv2) has the way with Foundry's scripts,
and an election from the command line.

| Variable | Default | Meaning |
| --- | --- | --- |
| `L1_RPC`, `L1_CHAIN_ID` | required, the RPC's id | L1 endpoint |
| `L1_RPC_AUTH_TOKEN` | unset | Optional bearer token for an L1 RPC that requires auth. Empty sends no Authorization header. |
| `ROLLUP_DEPLOYMENT_FILE` | unset | A deployment record, such as `record.json` above; names the contract, its version, the L2 and the first block |
| `ROLLUP_ADDRESS`, `ROLLUP_VERSION`, `ROLLUP_L2_ID`, `ROLLUP_DEPLOY_BLOCK` | from the record | The same one by one. Without a record the version is `1`: say `ROLLUP_VERSION=2` |
| `OPERATOR_PRIVATE_KEY` | unset | An operator of the L2 (`setOperator`); it pays the gas. Without one the process only watches. An Anvil dev key is refused off chain 31337 |
| `ROLLUP_V1_DEPLOYMENT_FILE` | unset | A record of the first contract on the practice chain, to go on with its votes as well |
| `INSTALL_DIR` | unset | What `/setup` has saved for the site and its L2. It fills every variable above that is empty. When it changes, the process ends itself, for its container to start it anew |
| `L2_DATA_DIR` | `./data` | The operator's files, one folder for each L2 (mode 0600) |
| `L2_RPC_HOST`, `L2_RPC_PORT` | `127.0.0.1`, `8546` | API bind |
| `L2_BATCH_SECONDS` | `10` | How often it looks for work |
| `L2_ALLOW_DEGRADED` | off | `1`, `true`, `yes`, or `on`: if the rollup is not usable at the start, stay up, say `degraded` with a short `reason`, and try again (after 2 s, 4 s, 8 s, 16 s, then every 30 s). Nothing goes to L1 until it works |
| `L2_STANDBY_WHEN_UNCONFIGURED` | off | `true`, and only when `L2_ALLOW_DEGRADED` is off: stay up and say `standby`. Once `/setup` has chosen a network, it also ends itself every minute, for its container to try again. Compose switches this on |

With both switches off, the process ends when the rollup is not usable. The variables for batches, confirmations and
provers are in [L2](../docs/L2.md#start-one).

## Test

```bash
npm run prover:build && npm run ballot:build   # once, for the v2 tests
npm run test:l2          # vectors, state rules, elections on both contracts on Anvil
ZKV_E2E_REAL_PROVER=1 node --test l2/rollup/test/v2-real-prover.test.mjs   # opt-in: v2 with real proofs (5 minutes, 10 GB)
npm run fixture:contracts   # regenerate the JS election that smart-contracts/test/CrossLanguage.t.sol settles
```

## Trusted testnet

A contract whose verifiers believe everybody is **trusted settlement, not a validity rollup**. L1 accepts every batch and
every result without a proof, so whoever runs the operator is trusted for all of it. That is what the practice chain
has, and what `/setup` offers on Sepolia (11155111) and Hoodi (560048) for a site without a machine for proofs. The status says
`trustedSettlement: true`, and pages must say so as well. Never run a binding election on it. On every other
chain the contract refuses such verifiers.

## The first contract

`ZkVotingRollup` ([design](../../smart-contracts/docs/ROLLUP.md)) takes no new votes. The ones that were made before December 2026
go on until they are counted. Nothing proves its batches, so it is trusted settlement as well.

| Piece | Job |
| --- | --- |
| `rollup/state.mjs` | The state machine: elections, rolls, nullifiers, encrypted per-option sums. |
| `rollup/batch.mjs`, `rollup/pubdata.mjs` | Batch building and the pubdata / commitment encodings, byte for byte as the contract parses them. |
| `rollup/operator.mjs` | Follows the L1 priority queue, accepts ballots, and settles batches (commit → prove → verify → execute). |
| `rollup/rebuild.mjs`, `rollup/scripts/rebuild-from-l1.mjs` | Makes a lost state file anew from L1 ([Backups](../docs/self-hosting/backups.md#rebuild-the-l2-operator-state-from-l1)). |
| `../apps/node/public/ballot-crypto.js` | Its ballot and guardian cryptography, shared with the browser and the node. |

A ballot reaches L1 as a nullifier and a hiding commitment. The operator keeps the ciphertexts privately, only so a
revote can replace the earlier vector, and forgets them when the election closes. The one ciphertext that leaves it is the
final per-option sum, for the guardians. Its state is one file, `rollup-operator.json`.

| Request | Answer |
| --- | --- |
| `GET /v1/status` | L1 rollup, last batch, state root, queued requests, desert mode |
| `GET /v1/batches?limit=50` | Recent batches: number, time, root, commitment, op counts, L1 transactions |
| `GET /v1/elections/:id` | Window, joint key, roll size and root, nullifier root; ballot count only after close |
| `GET /v1/elections/:id/roll/:commitment` | Membership path for a voter's ballot proof |
| `GET /v1/receipts/:electionId/:nullifier` | `pending` → `committed` → `settled` (with batch and L1 transaction), or `rejected` |
| `GET /v1/elections/:id/desert-proof` | Arguments for `desertClose`, only once L1 is in desert mode |
| `POST /v1/ballots` | `{ electionId, nullifier, ciphertexts, proof, eligibility }`. Needs `Authorization: Bearer $L2_BALLOT_TOKEN` (the same value as the site's). Without a token it takes no ballots, except on `127.0.0.1` with chain 31337 |

It checks every ballot's validity proof before queueing it: each option encrypts 0 or 1, and they add up to exactly 1.
Eligibility was to be the voter's Groth16 ballot proof, whose circuit never had a ceremony. So ballots come without
one: with `ZK_VOTING_ALLOW_MOCK_PROOFS=1`, only on chain 31337, Sepolia and Hoodi, and the site vouches for its
signed-in voters. For development, `./scripts/deploy.sh --target local` puts this contract on a local chain
([scripts](../scripts/README.md)).
