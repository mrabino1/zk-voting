# ZK-Voting L2

**NOT FOR PROFIT.** This is not a commercial sequencer, not a token and not a business.
Jurisdictions run it at cost.

ZK-Voting is an application-specific ZK rollup in the [Lighter](https://lighter.xyz) /
zkSync Lite pattern. Ethereum L1 settles it and enforces the rules through **one contract**,
`ZkVotingRollup` ([design](../../smart-contracts/docs/ROLLUP.md)). This directory is the L2
**operator**:

| Piece | Job |
| --- | --- |
| `rollup/state.mjs` | The L2 state machine: elections, rolls, nullifiers, encrypted per-option sums. Every rule in it is a rule the batch circuit must prove. |
| `rollup/batch.mjs`, `rollup/pubdata.mjs` | Batch building and the pubdata / commitment encodings, byte for byte as the contract parses them. |
| `rollup/operator.mjs` | Follows the L1 priority queue, accepts ballots, and settles batches (commit → prove → verify → execute), retrying unfinished ones. |
| `rollup/server.mjs`, `rollup/main.mjs` | The HTTP API and the process entry point. |
| `rollup/v2/` | The operator for `ZkVotingRollupV2`, its API (`/v2/…`), and `desk.mjs` for clerks and guardians. State and proofs are with the Rust prover (`../prover`, `rollup/prover.mjs`). Chosen by the deployment record's `rollupVersion: 2` or `ROLLUP_VERSION=2` ([L2](../docs/L2.md#the-v2-rollup-zkvotingrollupv2)). |
| `relay/relay.mjs` | A relay for sealed v2 ballots, for somebody else to run: it hides voters' addresses from the operator. |
| `../apps/node/public/ballot-crypto.js` | Ballot and guardian cryptography shared with the browser and the node. |

## What is public

A ballot reaches L1 only as a nullifier and a hiding commitment, inside batch pubdata. The
operator keeps each ballot's ciphertexts privately, and only so a revote can replace the earlier
vector. It forgets them when the election closes. The API never returns a ciphertext, a live
ballot count or a partial sum. The one ciphertext that leaves the operator is the final
per-option sum, carried in the CLOSE response that L1 hands to the guardians.

## API (default `127.0.0.1:8546`)

| Request | Answer |
| --- | --- |
| `GET /health` | HTTP 200. `status` is `ok` once the rollup is ready, `starting` before the first init attempt finishes, or `degraded` with a short `reason` when `L2_ALLOW_DEGRADED` is on and startup failed |
| `GET /v1/status` | L1 rollup, last batch, state root, queued requests, desert mode. HTTP 503 with `status: "degraded"` until the rollup is ready |
| `GET /v1/batches?limit=50` | Recent batches: number, time, root, commitment, op counts, L1 transactions |
| `GET /v1/elections/:id` | Window, joint key, roll size and root, nullifier root; ballot count only after close |
| `GET /v1/elections/:id/roll/:commitment` | Membership path for a voter's ballot proof |
| `GET /v1/receipts/:electionId/:nullifier` | `pending` → `committed` → `settled` (with batch and L1 transaction), or `rejected` |
| `GET /v1/elections/:id/desert-proof` | Arguments for `desertClose`, only once L1 is in desert mode |
| `POST /v1/ballots` | `{ electionId, nullifier, ciphertexts, proof, eligibility }`. Needs `Authorization: Bearer $L2_BALLOT_TOKEN`. Without a token the operator takes no ballots, except on `127.0.0.1` with the local test chain (31337). |

The operator checks every ballot's validity proof before queueing it: each option encrypts 0 or
1, and they add up to exactly 1. Eligibility (membership in the roll without revealing who) is
the voter's Groth16 ballot proof. Until that circuit has a ceremony, only
`ZK_VOTING_ALLOW_MOCK_PROOFS=1` on chain 31337 accepts ballots, and the node vouches for its
authenticated voters.

## Run

Docker Compose runs all of this (`docker compose up -d --build` in `voting_node/`, with the
`local-l1` profile that `.env.example` turns on). By hand:

```bash
# L1: Anvil and the rollup with the mock batch verifier
anvil &
(cd ../../smart-contracts && make deploy-local)        # writes deployments/local.json

L1_RPC=http://127.0.0.1:8545 \
ROLLUP_ADDRESS=$(jq -r .rollup ../../smart-contracts/deployments/local.json) \
OPERATOR_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
ZK_VOTING_ALLOW_MOCK_PROOFS=1 \
npm run l2:operator
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `L1_RPC`, `L1_CHAIN_ID` | required, RPC's id | L1 endpoint |
| `L1_RPC_AUTH_TOKEN` | unset | Optional bearer token for an L1 RPC that requires auth. Empty sends no Authorization header. |
| `ROLLUP_ADDRESS` | required unless the record below names it | `ZkVotingRollup` |
| `ROLLUP_DEPLOYMENT_FILE` | unset | A deployment record (`deployments/local.json`); fills `ROLLUP_ADDRESS` |
| `OPERATOR_PRIVATE_KEY` | required | An account the governor added with `setOperator`. An Anvil dev key is refused off chain 31337 |
| `L2_DATA_DIR` | `./data` | Private operator state (`rollup-operator.json`, mode 0600) |
| `L2_RPC_HOST`, `L2_RPC_PORT` | `127.0.0.1`, `8546` | API bind |
| `L2_BATCH_SECONDS` | `10` | Batch interval |
| `L2_BALLOT_TOKEN` | unset | Bearer token for `POST /v1/ballots`, the same value as the node's. Required off the local test chain |
| `L2_ALLOW_DEGRADED` | empty (off) | `1`, `true`, `yes`, or `on`: if genesis is missing, the rollup address or operator key is missing or unusable, the L1 chain id check fails, or there is no batch prover, stay up instead of exiting. `/health` is HTTP 200 with `status: "degraded"` and a short `reason`. The process does not batch, prove, or submit to L1, and it retries init (2s, then 4s, 8s, 16s, capped at 30s) until that succeeds. Empty, `false`, `0`, or `off` keeps the fail-fast exit. Set it when the stack should stay up while L1 is still coming online. |
| `ZK_VOTING_ALLOW_MOCK_PROOFS` | unset | `1`: accept ballots without an eligibility proof. Only on chain 31337 and the trusted testnets Sepolia (11155111) and Hoodi (560048) |
| `L2_STANDBY_WHEN_UNCONFIGURED` | unset | `true`, and only when `L2_ALLOW_DEGRADED` is off: when the rollup is not usable (unset, no genesis, L1 unreachable, no batch prover), serve `/health` as `"status":"standby"` and 503 elsewhere instead of exiting. No ballots, batches, L1 transactions, or retry. Restart `l2` after fixing the rollup |

## Test

```bash
npm run prover:build && npm run ballot:build   # once, for the v2 tests
npm run test:l2          # vectors, state rules, elections on v1 and v2 on Anvil
ZKV_E2E_REAL_PROVER=1 node --test l2/rollup/test/v2-real-prover.test.mjs   # opt-in: v2 with real proofs (5 minutes, 10 GB)
npm run fixture:contracts   # regenerate the JS election that smart-contracts/test/CrossLanguage.t.sol settles
```

With `L2_ALLOW_DEGRADED` on, the HTTP server listens before `Operator.init` and before any
L1 read, so `/health` answers while startup is still in progress (`status: "starting"`).
That flag takes the process. `L2_STANDBY_WHEN_UNCONFIGURED` applies only when
`L2_ALLOW_DEGRADED` is off: the operator then stays in standby without retrying, and a
restart is required after the rollup is fixed.

In v1 mode (the default) the operator settles only against
`MockBatchVerifier`, which the contract accepts only on chain 31337 and, as **trusted
settlement**, on the Sepolia and Hoodi testnets (see [Trusted testnet](#trusted-testnet)). With both flags off,
`main.mjs` exits if that verifier is not the one on L1, or if another startup check fails.
With `L2_ALLOW_DEGRADED` on, it stays in degraded mode (no L1 submissions) and retries. Routes that need the rollup answer HTTP 503 with `status: "degraded"` and the same
`reason` `/health` reports. The warning line names that reason and does not include the
operator key, `L1_RPC_AUTH_TOKEN`, or an RPC URL that carries credentials.

## Trusted testnet

To run the whole private L2 → L1 flow on a public testnet before the batch circuit exists,
deploy the rollup with `MockBatchVerifier` on Sepolia (11155111) or Hoodi (560048):

```bash
cd ../../smart-contracts
GOVERNOR=0x… OPERATOR=0x… CLERK=0x… \
forge script script/DeployTrustedTestnet.s.sol --rpc-url $RPC --private-key $KEY --broadcast
```

Then run the operator against `deployments/<chainId>.json` with `ZK_VOTING_ALLOW_MOCK_PROOFS=1`
and a real (non-Anvil) operator key.

This is **trusted settlement, not a validity rollup**. L1 accepts every batch without a proof,
so the operator is trusted for every state root and every tally, and ballots carry no
eligibility proof (the node vouches for its signed-in voters). `ZkVotingRollup.trustedSettlement()`
returns `true` for such a deployment, and interfaces must say so. Never run a binding election
on it. Mainnet and every other chain still refuse a mock verifier.
