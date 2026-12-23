# scripts/

**NOT FOR PROFIT** — civic public good. Not a commercial product.

For developers: a local chain, the first contract, gas economics and image checks. To install or update a site you need
none of these: that is [`setup.sh`](../setup.sh) and [`update.sh`](../update.sh), one folder up. The site puts the voting contract
on its practice chain, or on a test network, by itself.

None of the scripts names a node, a host, or a key. Every RPC URL, chain id, price source and signer
comes from a flag, the environment, or `voting_node/.env` (read as plain `KEY=VALUE`, never
executed). Flags and the environment win over `.env`. RPC URLs are printed as
`scheme://host[:port]/…`, so a key in the path or query string is never echoed.

| Script | What it does |
| --- | --- |
| [`start-anvil.sh`](./start-anvil.sh) | Start (or stop) a local Anvil chain and print its RPC URL |
| [`deploy.sh`](./deploy.sh) | Deploy the **first** contract, `ZkVotingRollup`, on a local chain; guard against a second deploy; print the `.env` lines |
| [`get-gas-economics.sh`](./get-gas-economics.sh) | Gas price, ETH/USD, contract sizes, deploy gas, per-call gas, and the L1 bill of one civic vote on the **first** contract |
| [`export-rollup-abi.mjs`](./export-rollup-abi.mjs) | After `forge build`: copy the ABIs of both contracts into `packages/chain-client/abi/`, and the code of `ZkVotingRollupV2` into `packages/chain-client/contracts/v2.json`, with which a site deploys it without a compiler |
| [`image-import-smoke.mjs`](./image-import-smoke.mjs) | Check that the production image can import every module it ships |
| [`migrations-verify.sh`](./migrations-verify.sh) | Production-image build and boot check |
| [`docker-entrypoint.sh`](./docker-entrypoint.sh) | The entry point of both images: gives the volumes to the `node` user and drops root |
| [`lib/site.sh`](./lib/site.sh) | What `setup.sh`, `update.sh` and `prover.sh` share |

## Prerequisites

- Foundry (`forge`, `cast`, `anvil`):

  ```bash
  curl -L https://foundry.paradigm.xyz | bash
  foundryup
  ```

  See the [Foundry book](https://book.getfoundry.sh/getting-started/installation).
  The scripts add `~/.foundry/bin` to `PATH` if it is missing.
- `bash`, `curl`, `python3`. `jq` is optional.
- A build: `(cd ../smart-contracts && forge build)`.
- `npm ci` in `voting_node/`, for what is written in JavaScript.

## Quick start (local, without Docker)

```bash
./scripts/start-anvil.sh --background
# ZkVotingRollupV2 and an L2 on it, with Anvil's public account 0; no compiler needed
L1_RPC=http://127.0.0.1:8545 VERIFIER=mock OPERATOR=0x70997970C51812dc3A010C7d01b50e0d17dc79C8 \
  PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
  node l2/rollup/v2/deploy.mjs record.json
./scripts/start-anvil.sh --stop
```

How to run the operator and a site on it: [`l2/README.md`](../l2/README.md#run).

## start-anvil.sh

```bash
./scripts/start-anvil.sh                     # foreground, Ctrl-C to stop
./scripts/start-anvil.sh --background        # prints the RPC URL on stdout
./scripts/start-anvil.sh --fork-url "$L1_RPC" --chain-id 31337
./scripts/start-anvil.sh --stop
```

| Variable | Flag | Default |
| --- | --- | --- |
| `ANVIL_HOST` | `--host` | `127.0.0.1` (a non-loopback bind prints a warning) |
| `ANVIL_PORT` | `--port` | `8545` |
| `ANVIL_CHAIN_ID` | `--chain-id` | `31337`: the id that everything here takes for a local chain |
| `ANVIL_BLOCK_TIME` | `--block-time` | empty = mine on each transaction |
| `ANVIL_FORK_URL` | `--fork-url` | empty = fresh chain |
| `ANVIL_FORK_BLOCK` | `--fork-block` | latest |
| `ANVIL_ACCOUNTS` / `ANVIL_BALANCE` | | `10` / `10000` ETH |
| `ANVIL_STATE` | `--state` | empty = state is lost on stop |
| `ANVIL_LOG` | | `$TMPDIR/zk-voting-anvil.log` (pid file next to it) |
| `ANVIL_EXTRA_ARGS` | | extra `anvil` arguments |

It refuses to start when something already answers JSON-RPC on the port. The
dev accounts are Anvil's own public test accounts; the script prints no other
keys. Never fund them on a real network.

## deploy.sh

Only for the first contract, `ZkVotingRollup`. New votes are on `ZkVotingRollupV2`: deploy that with
`l2/rollup/v2/deploy.mjs` as above, or with `DeployV2.s.sol` ([L2](../docs/L2.md#start-one)).

```bash
./scripts/deploy.sh --target local                       # Anvil; unlocked dev account, no key needed
./scripts/deploy.sh --target local --dry-run             # simulate only
```

| Target | Forge script | Deploys |
| --- | --- | --- |
| `local` (default) | `DeployLocal.s.sol` | ZkVotingRollup with `MockBatchVerifier` and a sample jurisdiction on chain 31337. Reads `OPERATOR`, `CLERK`, `JURISDICTION_ID` (optional). |
| `public` | `Deploy.s.sol` | `DesertVerifier`, `FriBatchVerifier` and ZkVotingRollup with `GOVERNOR`. It refuses every chain but the local one, because nothing proves this contract's batches. |

| Variable | Flag | Meaning |
| --- | --- | --- |
| `DEPLOY_TARGET` | `--target` | `local` or `public` |
| `DEPLOY_RPC_URL` | `--rpc-url` | Defaults: local `http://127.0.0.1:$ANVIL_PORT`, public `$L1_RPC` (or `$ETH_RPC_URL`) |
| `DEPLOYER_ACCOUNT` | `--account` | Foundry keystore name (`cast wallet import NAME --interactive`). Preferred |
| `DEPLOYER_ADDRESS` | `--sender` | Sender for a keystore |
| `DEPLOYER_PRIVATE_KEY` | | Raw key (env or `.env`, never a flag). Not printed |
| `FORCE_REDEPLOY=1` | `--force` | Deploy even though `ROLLUP_ADDRESS` or a record with code exists (splits the chain of record) |
| `VERIFY=1` | `--verify` | Verify on Etherscan after a broadcast (`ETHERSCAN_API_KEY`) |
| | `--dry-run` | Simulate; no broadcast |
| | `--yes` | Required to broadcast to chain id 1 |

The forge script writes `smart-contracts/deployments/local.json` or `deployments/<chainId>.json`.
`npm run deploy:l1 -- --verify` checks the deployed code and prints the `.env` lines;
`--check` refuses (exit 2) when a rollup is already deployed. Anything after `--` goes to
`forge script`.

## get-gas-economics.sh

It prices a vote on the first contract. What `ZkVotingRollupV2` costs is measured in
[ROLLUP-V2, section 9](../../docs/proposals/ROLLUP-V2.md#9-speed-and-cost-measured): a batch's proof takes some 12 million gas, whatever
its size, so a ballot in a batch of 5,060 takes about 2,700 all in all.

```bash
./scripts/get-gas-economics.sh --gas-gwei 2 --eth-usd 3000 --measure
L1_RPC=<node> ./scripts/get-gas-economics.sh --measure --voters 10000 --ballots 6000 --options 3
./scripts/get-gas-economics.sh --offline                       # sizes only, no network
```

| Variable | Flag | Default |
| --- | --- | --- |
| `L1_RPC` (or `ETH_RPC_URL`) | `--l1-rpc` | required unless `GAS_GWEI` or `--offline` |
| `GAS_GWEI` | `--gas-gwei` | from `eth_gasPrice` |
| `ETH_USD` | `--eth-usd` | fetched (`PRICE_API_URL`, then `PRICE_FALLBACK_URL`); 10000 if neither answers |
| `VOTERS` | `--voters` | 1000 voters on the roll |
| `BALLOTS` | `--ballots` | = voters |
| `HOURS` | `--hours` | 12 open hours |
| `BATCHES` | `--batches` | unset: shows the range from full 256-ballot batches to one per max wait |
| `GUARDIANS` / `THRESHOLD` | `--guardians` / `--threshold` | 3 / a majority |
| `OPTIONS` | `--options` | 2 |
| `PROOF_EXTRA_GAS` | `--proof-gas` | 10100000 per batch: `FriBatchVerifier` (about 7.5M execution plus 2.55M calldata) |
| `MAX_WAIT` | `--max-wait` | 600, the operator's `L2_BATCH_MAX_WAIT_SECONDS` |
| `GAS_MATCH_CONTRACT` | `--match-contract` | all tests except fuzz |
| | `--ops-filter RE` | also list every measured function matching `RE` |

It reports contract sizes against the EIP-170 / EIP-3860 and EIP-7954 caps, deploy gas
(measured from a deployment record when one exists, otherwise a size-based floor), per-call gas
from `forge test --gas-report`, and the L1 bill of one civic vote. Exit status: `0` ok, `1` a
contract exceeds the EIP-7954 cap or there are no artifacts, `2` bad arguments. Results and their
assumptions: [`docs/voting_cost_estimate.md`](../docs/voting_cost_estimate.md).

## migrations-verify.sh

```bash
./scripts/migrations-verify.sh                 # no-op SQL check + production build + boot smoke
./scripts/migrations-verify.sh migrations      # no-op SQL search only
```

The image boots with dummy secrets and a 384 MB memory cap; `GET /health` must answer within
120 seconds. Needs Docker.
