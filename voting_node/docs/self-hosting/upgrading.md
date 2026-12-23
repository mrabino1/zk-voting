# Upgrading

**NOT FOR PROFIT** — civic public good. Not a commercial product.

## Release channels

| Channel | Branch | Use for |
| --- | --- | --- |
| **Stable** | `master` | Production. Changes reach `master` only after they have run on `test/unstable`. |
| **Unstable** | `test/unstable` | Staging and development. Newest features, may break. |

Do not run `test/unstable` on a site that holds a vote that matters.

Site admin shows the version of your site, and says when there is a newer one. For that it asks GitHub at most
once a day (setting `LOOK_FOR_UPDATES`).

## Your own server

```bash
cd zk-voting/voting_node
./update.sh
```

It gets the newest version of the branch that you installed, builds it while the site goes on, makes a backup
under `voting_node/backups`, and changes over in a few seconds. Civic votes can go on during an update: ballots
that arrive in those seconds are sent again by the voters' browsers.

Around the end of a civic vote it changes nothing, and says so: the last ballots have to be on Ethereum within a quarter of an
hour, and that is no time for surprises. Try again half an hour later. The same goes for restarts by hand, and for **Redeploy**
on Coolify, which does not look for it.

If the new version does not work for you, `./update.sh --back` returns to the one before, with today's data.
`./update.sh --help` has the other options. In a fork, get the updates into it first
([Forking](./forking.md#taking-an-upstream-release)).

An installation from before December 2026 has no `update.sh` yet. Once:

```bash
git pull --ff-only
./update.sh
```

It keeps its `.env`, its data, and civic votes that are going on.

## Coolify and others

Press **Redeploy**, or let the platform do it for every change of the branch. Take a [backup](./backups.md) first. With
rolling updates the old and the new container get along: [Rolling updates](./rolling-updates.md).

## Machines that make proofs

When an update changes the prover, Site admin > Civic votes: proofs says so. Run `./prover.sh` on each such machine
([A machine for proofs](./prover.md#after-an-update-of-the-site)).

## Data upgrades on boot

There are no `.sql` files and nothing to run by hand.

- The Node keeps its data in one JSON file, or in Postgres when `DATABASE_URL` is set. When a new version starts, it fills in any collections or fields that the new code expects and raises the stored schema version (`meta.version`). These upgrades are additive: existing records are not rewritten or removed.
- Passkey credentials gain `coseAlg` on that boot (JSON file and Postgres migration 3). A missing algorithm is read from the stored COSE key, or set to ES256 (`-7`) when the key does not decode. Details and rollback: [Passkeys](../PASSKEYS.md#passkey-algorithms).
- Only the process that holds the **writer lease** saves the upgraded file. A standby process upgrades its in-memory copy and writes nothing until it becomes the writer.
- The CI workflow (`.github/workflows/ci.yml`, started by hand from the Actions tab) fails a change that adds a `.sql` file and boots the production image against an empty volume. It does not run automatically on pushes or pull requests.

Because upgrades are additive, an older build can usually read a file written by a newer one. Still, restore the backup when you [roll back](./rollback.md) across many versions.

## Version 0.2.0 (December 2026)

**New:** `./setup.sh` asks for the address only; the rest is chosen in the browser, on `/setup` and in Site admin.
Civic votes are on the second contract, with nothing but browsers for guardians and voters. `/office` is a simple
way to make and run votes. Ten languages everywhere but in Site admin and the back office.

**What an update does by itself**

- *Civic votes that are going on* stay on the first contract until they are counted. New ones are made on the second.
  The practice chain gets that contract when the site starts.
- *Votes that were being prepared* move over. Invite their guardians once more, on the page of the vote. People who
  are admitted already are asked to confirm with their passkey.
- *Polls without guardians* had no key, and somebody typed their result in. One in which nobody has voted yet gets a
  key and is counted like any other. One with ballots cannot be counted: make it anew.
- *Ways to sign in* stay as they are on your site. A new site starts with passkeys and email.
- *Terms of Use*: the template says how civic votes work now. A site without Terms of its own sends the new text by
  email to everybody who signs in.

**What you should look at**

- *Overview* in Site admin lists what is still missing.
- Guardians of a vote on the first contract who use the command-line tool need the one of the new version.
- The service `l1-deploy` is gone, and the practice chain's port is not open to the host any more.
- The Groth16 ceremony of the first circuits is retired, and no new one can be started. `ENTROPY_CEREMONY_URL` and
  `ZK_ENTROPY` can go from your `.env`: nothing uses them.

## Security release of December 2026

This release closes holes that let someone vote more than once or learn a vote. The list is in
[the review](https://github.com/mrabino1/zk-voting/blob/master/voting_node/docs/audit/whole-repo/2026-12-23-WholeRepo-Audit-ClaudeCode.md).
Update soon, and read this first.

**Before you update**

- **Let open polls end, and count them.** Ballots of a poll now carry a proof that they are valid, and a poll
  that holds ballots from an older version cannot be counted afterwards. If you cannot wait, cancel the
  poll and start it again after the update. Somebody who has opened a ballot but not sent it opens it anew.
- **Look through your `.env`.** Compose used to ignore 31 settings that the documentation offered
  (among them `RESULTS_MIN_VOTES`, `DISCLOSURE_*`, `CLIENT_*`, `LANDING_FILE` and `CUSTOM_*_FILE`).
  They now reach the node, so a value you set long ago takes effect.

**After you update**

- **Back up one more thing.** A new poll without guardians has its tally key on your node: in
  `zkv_secrets` on Postgres, otherwise in `election-keys/` under `DATA_DIR`. Without the key the
  poll cannot be counted. A `pg_dump` and the backup from Site admin both contain it.
- **Custom CSS** may no longer load anything, not even from your own site, because such a request
  can tell how someone voted. Open Site admin > Custom CSS & HTML once: pictures and fonts are
  embedded in the stylesheet, and the editor does that for you. Until then the page shows without them.
- **Plugins** no longer run on pages with a ballot.
- **Officer roles given to a wallet address** work only for someone who has signed in with that
  wallet. A handle that is spelled like the address no longer counts.
- **Poll guardians** need the current `guardian.mjs`: a deal now carries a proof, and a ceremony
  that was under way has to collect its deals again.
- **Your own L2 operator:** set the same `L2_BALLOT_TOKEN` for the node and the operator. Without it
  the operator takes no ballots, except on the local test chain. Compose already asks for it.
- **Token polls:** `VOTING_TOKEN_START_BLOCK` must be the block in which the token was deployed.
  New polls sign a message with the title and the chosen words; running ones keep theirs. A script
  that reads the auditor's answer should accept `consistent` (checked offline) next to `verified`
  (checked against a chain with `--rpc`).
- **A site that shows your pages in a frame** has to be named in `FRAME_ANCESTORS`.
- **Votes on the first contract** go on, but that contract has the weaknesses that the review found. New votes are
  on the second one.
- **Civic votes** need at least two guardians to open a result, and at least five ballots to show one.
- **https:** the session cookie is now marked `Secure` when `PUBLIC_BASE_URL` starts with `https://`.
  If you also reach the node by plain http under that setting, sign-in does not stick there.

## Breaking: legacy name removed (reset test data; rename env vars)

Earlier builds used the legacy product name in identifiers. This release removes it everywhere and uses `zk-voting` / `ZK_VOTING_*` / `ZkVoting*`. It is a **clean break**: there is no fallback that reads the old names, and there is no data migration.

**Reset test data.** Hash-scheme ids, the election-id domain, PRF key-derivation salts, receipt and outcome-report schemas, and token-poll signing data all changed. Election ids, jurisdiction-derived ids, passkey-wrapped account keys and receipts made by an older build do not verify under this one. Back up, then start from empty volumes (or delete the old data file) and redeploy the contracts. Do not upgrade a host that holds a binding election.

**Rename every environment variable** that started with the old prefix to the `ZK_VOTING_` prefix. An old variable is now ignored, so the Node falls back to the default value.

| Old | New |
| --- | --- |
| `<old>_NODE_URL` | `ZK_VOTING_NODE_URL` |
| `<old>_RPC_URL` | `ZK_VOTING_RPC_URL` |
| `<old>_L2_RPC_URL` | `ZK_VOTING_L2_RPC_URL` |
| `<old>_CHAIN_ID` | `ZK_VOTING_CHAIN_ID` |
| `<old>_L2_CHAIN_ID` | `ZK_VOTING_L2_CHAIN_ID` |
| `<old>_API_KEY` | `ZK_VOTING_API_KEY` |
| `<old>_STORE_FILE` | `ZK_VOTING_STORE_FILE` |
| `<old>_ELECTION_NAMESPACE` | `ZK_VOTING_ELECTION_NAMESPACE` |
| `<old>_HASH_SCHEME` | `ZK_VOTING_HASH_SCHEME` |
| `<old>_PROVING_PATH` | `ZK_VOTING_PROVING_PATH` |
| `<old>_USE_MOCK_VERIFIER` | `ZK_VOTING_USE_MOCK_VERIFIER` |
| `<old>_ALLOW_MOCK_VERIFIER` | `ZK_VOTING_ALLOW_MOCK_VERIFIER` |
| `<old>_SETTLEMENT_MOCK_MODE` | `ZK_VOTING_SETTLEMENT_MOCK_MODE` |
| `<old>_VOTE_VERIFIER` | `ZK_VOTING_VOTE_VERIFIER` |
| `<old>_TALLY_VERIFIER` | `ZK_VOTING_TALLY_VERIFIER` |
| `<old>_PTAU_POWER` | `ZK_VOTING_PTAU_POWER` |
| `<old>_SMOKE_PTAU_POWER` | `ZK_VOTING_SMOKE_PTAU_POWER` |
| `<old>_CEREMONY_ENTROPY` | `ZK_VOTING_CEREMONY_ENTROPY` |

**Other renames you may see:**
- The data file is now `zk-voting.json`.
- The Compose network is now `zk-voting`.
- Cookies are now `zk-voting.sid` and `zk-voting.mfa`, so everyone signs in again.
- HTTP headers are now `X-ZK-Voting-*`. This includes the ingest secret, the provider secret, the API key, the minimum level and the mode headers.
- Receipt blocks now start with `BEGIN ZK-VOTING VOTE RECEIPT`.
- Contracts are now `ZkVotingEntryPoint`, `ZkVotingPaymaster` and `ZkVotingMailbox`.

Update any reverse-proxy rules, scripts or bots that set these headers or env vars.

## After you upgrade

- `/health` returns `"ok": true` and `docker compose ps` shows `healthy`.
- Sign in as an officer and open the admin hub.
- Check `docker compose logs --since 10m node l2` for errors.

## Base image

The Node image is built on `node:24-bookworm-slim`. Rebuild regularly (`docker compose build --pull`) so the base image picks up Node.js and Debian security updates.
