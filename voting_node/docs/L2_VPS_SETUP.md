# Deploying ZkVotingRollup to a public chain

**NOT FOR PROFIT** — civic public good. Not a commercial product.

> **Not possible yet.** The batch verifier exists (`FriBatchVerifier`: direct FRI verification,
> no ceremony), but the rollup still computes the v1 batch commitment while the prover proves
> the v2 one, so `Deploy.s.sol` refuses every chain but the local one until the v2 contracts
> land (`docs/proposals/ROLLUP-V2.md`). The steps below are what the deploy will look like.
> Everything you need today runs on the local chain in Docker Compose.

There is **one** ZkVotingRollup per public chain, shared by every jurisdiction. A fork does not
deploy its own; it asks the governor for a jurisdiction on the shared deployment.

## 1. Deploy once (maintainers)

```bash
cd voting_node
GOVERNOR=0x…multisig \
  ./scripts/deploy.sh --target public --rpc-url "$L1_RPC" --account deployer --sender 0x… --yes --verify
```

`scripts/deploy.sh` runs `smart-contracts/script/Deploy.s.sol`: it deploys `DesertVerifier`,
`FriBatchVerifier` and `ZkVotingRollup(governor, verifier, desert)`, and writes
`smart-contracts/deployments/<chainId>.json`. It refuses to redeploy when `ROLLUP_ADDRESS` or a
record with code already exists (`--force` overrides and splits the chain of record), and needs
`--yes` on mainnet. `npm run deploy:l1 -- --verify` checks the deployed code and prints the `.env`
lines.

## 2. Governor setup

The governor (ideally a multisig; handover is two-step with `transferGovernor` /
`acceptGovernor`):

- `setOperator(operator, true)` for each L2 operator account.
- `createJurisdiction(jurisdictionId, admin, name)` for each jurisdiction.

The governor cannot touch an election, a roll, a ballot or a result.

## 3. Each jurisdiction

Its admin calls `setClerk(jurisdictionId, nodeAccount, true)` for the Node's account. Then, in
`voting_node/.env` (or `./setup.sh`, step 6, "an existing deployment"):

```env
COMPOSE_PROFILES=
ROLLUP_DEPLOYMENT_FILE=
L1_RPC=https://…
# Optional. Empty sends no Authorization header. Never log this value.
L1_RPC_AUTH_TOKEN=
L1_CHAIN_ID=1
ROLLUP_ADDRESS=0x…
ROLLUP_JURISDICTION_ID=0x…               # bytes32
ROLLUP_PRIVATE_KEY=0x…                   # the clerk account; a little ETH for gas
OPERATOR_PRIVATE_KEY=0x…                 # only if this host runs an operator
ZK_VOTING_ALLOW_MOCK_PROOFS=
```

`/setup` step 6 (`GET /api/setup/rollup`) shows the connection and the L1 balance. Anvil's public
test keys are refused on any chain but 31337.

`L1_RPC_AUTH_TOKEN` is an optional bearer token for an L1 RPC that requires auth; leave it empty when the endpoint does not. It is never logged.

## Host

Any Linux host with Docker runs the stack ([Requirements](./self-hosting/requirements.md)). Keep
the operator port (8546) and Postgres off the public internet; publish only the Node behind TLS.
