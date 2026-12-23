# Deploying ZkVotingRollup to a public chain

**NOT FOR PROFIT** — civic public good. Not a commercial product.

> **This page has no use any more.** It was about the first contract, which takes no new votes and which `Deploy.s.sol` puts on no chain but a
> local one. A site starts its own L2 on the second contract by itself, on `/setup`; by hand it is in [L2](./L2.md#start-one).

| You want to | Read |
| --- | --- |
| install a site, with an L2 of its own | [Docker Compose quickstart](./self-hosting/docker-compose.md), [First launch](./self-hosting/first-launch.md) |
| know which server that takes | [Requirements](./self-hosting/requirements.md) |
| add a Linux machine that makes the proofs | [A machine for proofs](./self-hosting/prover.md) |
| run an L2 without a site | [L2](./L2.md#the-v2-rollup-zkvotingrollupv2) |

## What was here: the accounts of the first contract

For whoever still has votes on it, on a test network with an operator whom everybody trusts (`DeployTrustedTestnet.s.sol`):

- The **governor** (ideally a multisig; handover in two steps with `transferGovernor` / `acceptGovernor`) names operators,
  `setOperator(operator, true)`, and jurisdictions, `createJurisdiction(jurisdictionId, admin, name)`. It cannot touch an election, a roll, a
  ballot or a result.
- The **admin of a jurisdiction** makes the site's account a clerk: `setClerk(jurisdictionId, nodeAccount, true)`.
- The **site** has these in `voting_node/.env`: `ROLLUP_VERSION=1`, `L1_RPC`, `L1_CHAIN_ID`, `ROLLUP_ADDRESS`, `ROLLUP_JURISDICTION_ID` (bytes32),
  `ROLLUP_PRIVATE_KEY` (the clerk), `OPERATOR_PRIVATE_KEY`, `L2_BALLOT_TOKEN`; and `L1_RPC_AUTH_TOKEN` if the RPC wants one, which is never
  logged ([configuration](./self-hosting/configuration.md#civic-votes)). Anvil's public test keys are refused on any chain but 31337.

Design and rules: [`ROLLUP.md`](../../smart-contracts/docs/ROLLUP.md).
