# Contributing

**NOT FOR PROFIT** — civic public good. Not a commercial product. See [`NOT_FOR_PROFIT.md`](./voting_node/docs/NOT_FOR_PROFIT.md).

ZK-Voting is a public-interest election stack: private ballots, public eligibility and disqualification **process**, Ethereum settlement. There is no token, no paid tier, and no vendor lock-in. If a patch adds fees, skimmable ETH (beyond gas sponsorship), or commercialization copy, it will be rejected.

## Branches

| Branch | Role |
| --- | --- |
| **`test/unstable`** | Default development and staging. Almost all work lands here first. |
| **`master`** | Production only: what sites run. |

Do not open production deploy PRs against `test/unstable`. Do not merge unfinished circuits onto `master`, or anything that lets a verifier that believes everybody onto a chain that is not for tests.

Feature work may use short-lived branches, but the integration line is `test/unstable`.

Jurisdictions are **meant to fork** this repository and run their own site. Each site starts an L2 of its own on the one contract of its network, and has to ask nobody. Do not make a contract for a city. Guide: [Forking and staying current](./voting_node/docs/self-hosting/forking.md).

## Installed sites

A site that `./setup.sh` has installed is updated with `./update.sh`, which makes a backup first ([Upgrading](./voting_node/docs/self-hosting/upgrading.md)). For developers, and for a site that runs without Docker (pm2 or systemd), there is [`voting_node/system_actions.sh`](./voting_node/system_actions.sh); run it from `voting_node/`:

```bash
./system_actions.sh              # interactive menu
./system_actions.sh 2 my-feature # feature/* from test/unstable
./system_actions.sh 3            # merge feature/* into test/unstable
./system_actions.sh 4            # merge test/unstable → master (type MERGE)
./system_actions.sh status
./system_actions.sh deploy-dev   # pull test/unstable, install, build, restart
./system_actions.sh deploy-prod  # pull master (confirms first)
./system_actions.sh health
```

`deploy-prod` fast-forwards **`master`**. It refuses a dirty tree. More: [`OPERATOR.md`](./voting_node/docs/OPERATOR.md#working-on-the-code).

## What to change where

Paths are under `voting_node/`, unless they begin with `smart-contracts/`, `site/` or `docs/proposals/`.

| Area | Path | Notes |
| --- | --- | --- |
| Overview | `README.md`, `docs/ARCHITECTURE.md` | What they say has to match the code; if not, fix them. |
| Design of civic votes | [`docs/proposals/ROLLUP-V2.md`](./docs/proposals/ROLLUP-V2.md) | The contract, circuits, L2, and what is still open. `smart-contracts/docs/ROLLUP.md` is the first contract, which takes no new votes. |
| Contracts | `smart-contracts/src/v2/`, `src/verifiers/fri/` | `pragma solidity 0.8.24`, AGPL, `// NOT FOR PROFIT` on every file. Tests in `smart-contracts/test/v2/`. After a change: `forge build` there, then `node scripts/export-rollup-abi.mjs`. |
| Circuits and prover | `prover/` | Rust, Plonky2. Read [what to know before changing something](./voting_node/prover/README.md#what-to-know-before-changing-something) first. |
| What devices run | `packages/ballot/`, `prover/client/` | After a change to the Rust part: `npm run ballot:build -- --record`. Browsers refuse a file with another hash. |
| L2 | `l2/rollup/` | The operator ([`l2/README.md`](./voting_node/l2/README.md)); the relay is `l2/relay/`. |
| Site | `apps/node/` | JSON API and **vanilla JS** pages in `public/`. Postgres or JSON store. Footer: NOT FOR PROFIT. |
| Texts | `apps/node/public/locales/`, `apps/node/src/mails/` | Ten languages. A new text needs all of them; tests look for it. |
| Shared JS | `packages/chain-client`, `proof-helpers`, `types` | ABIs, networks, what `/setup` saves. |
| Installation | `docker-compose*.yml`, `setup.sh`, `update.sh`, `prover.sh` | Node, operator, Postgres, practice chain, HTTPS. A new setting has to be in all three Compose files and in the [configuration reference](./voting_node/docs/self-hosting/configuration.md); tests compare them. |
| Auditor | `tools/auditor/` | Checks a vote without the site. |
| Old circuits | `circuits/` | Circom, Groth16. Retired: build nothing on them. |
| Website zk-voting.org | `site/` | Static pages, ten languages. |

Do not put legal names, dates of birth, or street addresses on chain. Do not emit the selected option in an event. Do not log who sends a ballot. Do not print “I voted for X” receipts.

## Tests you should run

The CI workflow does not run by itself (`.github/workflows/ci.yml` is started by hand), so run them yourself. From `voting_node/`, with Node.js 24.7 or newer:

```bash
npm ci
npm run test:node        # the site; whole votes in real browsers need Chrome
npm run test:l2          # the operator, against a chain of its own (needs Foundry)
npm run test:contracts   # cd ../smart-contracts && forge test; fuzz tests are in it, 256 runs each
npm run test:fuzz        # the fuzz tests of the first contract with 1024 runs
npm run prover:test      # circuits and prover (needs Rust)
npm run test:packages
npm run test:auditor
npm run test:setup       # setup.sh, update.sh, the Compose files
npm run test:docs
npm run test:fullstack   # a whole vote on the first contract, each part as a process of its own
npm test                 # all of these, except those of the prover and test:fuzz
```

`test:l2` and the whole votes of `test:node` skip what they lack: build the prover once with `npm run prover:build` (3 minutes).

You need Foundry (`foundryup`) with `forge` and `anvil` on `PATH`, and [Rust](https://rustup.rs) for the prover; its version is pinned. The compiler settings (solc **0.8.24**, **`via_ir = true`**) are in `smart-contracts/foundry.toml`.

## Documentation label

Every document you add must carry a visible **NOT FOR PROFIT** label near the top (see `voting_node/docs/NOT_FOR_PROFIT.md`). Solidity files carry:

```solidity
// NOT FOR PROFIT — civic public good, not a commercial product.
```

## License

AGPL-3.0-or-later. Contributions are under the same license. This is a civic public good, not a commercial product.
