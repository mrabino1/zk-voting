# Backups

**NOT FOR PROFIT** — civic public good. Not a commercial product.

Node app state lives in Postgres (`postgres-data`). Ceremony files and the writer lease stay on `node-data`. The rollup operator's state stays on `l2-data`. Civic-vote results and batches are settled on L1 and need no backup there; your keys in `.env` do.

| Store | Contains | Loss means |
| --- | --- | --- |
| `postgres-data` | Accounts, rolls, elections, ballots, receipts, officers | Voters and officers must start over. Move it with `pg_dump` / `pg_restore`. |
| `node-data` | Ceremony files, plugin uploads, writer lease | Ceremony artifacts and the lease are gone. App state remains in Postgres. |
| `l2-data` | The operator's state (`rollup-operator.json`): the rollup state tree, ballots not yet in a batch, receipts, batch history | Ballots not yet batched are lost, and the operator cannot continue batching. Committed batches stay on L1; there is no tool yet to rebuild this file from L1. |
| `.env` | Database password, `ROLLUP_PRIVATE_KEY`, `OPERATOR_PRIVATE_KEY`, `L2_BALLOT_TOKEN` | The node's and the operator's L1 accounts. |

Dump the database without copying the volume by hand:

```bash
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > backups/zk-voting-$(date +%Y%m%d-%H%M%S).sql
```

Restore that dump into an empty database with `psql` before the node starts writing. Take the volume copies below from the same moment when you also need the chain and the ceremony files.

Compose prefixes volume names with the project name, for example `zk-voting_node-data`. List them with `docker volume ls`.

## Back up

A consistent copy needs the writers stopped for a moment:

```bash
docker compose stop node l2 db
mkdir -p backups
for v in postgres-data node-data l2-data; do
  docker run --rm -v zk-voting_${v}:/v:ro -v "$PWD/backups":/b alpine \
    tar -czf /b/${v}-$(date +%Y%m%d-%H%M%S).tgz -C /v .
done
docker compose start db l2 node
```

The `pg_dump` above is the copy to use when moving the app to another host. The volume archive is the copy of the files on this host.

## Where to keep backups

- Off the host (object storage, another machine). Encrypt them: they contain personal data.
- Keep at least one copy from before every upgrade.
- Coolify and Dokploy can schedule volume backups to S3-compatible storage from their UI.

## Restore

```bash
docker compose down        # keeps volumes
for v in postgres-data node-data l2-data; do
  docker run --rm -v zk-voting_${v}:/v -v "$PWD/backups":/b alpine \
    sh -c "rm -rf /v/* && tar -xzf /b/${v}-YYYYMMDD-HHMMSS.tgz -C /v"
done
docker compose up -d
```

Restore the database and both file volumes from the same point in time. After roll freeze, do not edit a dump by hand to change a tally.

## Download a backup from Site admin

A super admin can download an encrypted backup without a terminal: **Site admin → Backup**
(`/site-admin/backup`).

1. Sign in again if you signed in more than 10 minutes ago.
2. Choose a passphrase of at least 12 characters and type it twice. Store it apart from the file. Without it, nobody can open the file, you included.
3. Leave **Also include the install keys** unticked unless you have no other copy of them (see below).
4. Click **Download encrypted backup** and move the file off the server.

The file (`zk-voting-backup-YYYYMMDD-HHMMSS.zkvbackup`) contains:

| Part | What |
| --- | --- |
| Database | A logical dump of the node's Postgres tables, taken in one consistent snapshot. On a node without Postgres, the JSON store in the data folder. |
| `node-data` | The data folder: ceremony files, plugin uploads, and other files the node wrote. The writer lease and temporary files are left out. |
| `install/voting.json` | The voting mode chosen on `/setup`. It holds no keys. |
| Install keys (only if ticked) | `node.key`, `operator.key` and `l2-ballot-token` from the install volume. |

It does **not** contain the L2 operator state (`l2-data`; see the next section) or settings you keep only in
environment variables (`.env` or the Coolify panel).

**About the install keys.** `node.key` and `operator.key` are the private keys of the node's and the
operator's L1 accounts. Anyone with the file and its passphrase can use those accounts. Tick the box
only when this backup is your only copy of them, and keep that file offline.

The file is encrypted with AES-256-GCM under a key derived from your passphrase with scrypt. It is
built and encrypted as it downloads; nothing is written to the server's disk. Only super admins
can download it, at most 3 times per hour, and every download (and every refused attempt) is
written to the Site admin audit log. The passphrase is never stored or logged.

### Restore a downloaded backup

The restore tool is in the node image. It decrypts and checks the whole file before it changes
anything. It restores only into an empty database and over no existing file, unless you pass
`--force`.

```bash
mkdir -p backups && mv ~/Downloads/zk-voting-backup-*.zkvbackup backups/
docker compose stop node
docker compose up -d db
docker compose run --rm --no-deps -it -v "$PWD/backups":/backups node \
  node scripts/restore-backup.mjs --restore /backups/zk-voting-backup-YYYYMMDD-HHMMSS.zkvbackup
docker compose up -d
```

It asks for the passphrase. To script it, use `--passphrase-file FILE` or the `BACKUP_PASSPHRASE`
variable. Other modes:

- `--list FILE` shows what is inside.
- `--extract DIR FILE` decrypts into a folder you can read: `manifest.json`, `database/*.jsonl` (one
  row per line), `node-data/` and `install/`. Delete that folder when you are done; it holds personal data.
- `--force` replaces existing data. It **drops the node's tables (`zkv_*`) in that database** and
  overwrites existing files.

A backup from an older release is upgraded by the normal database migrations as it is restored. A
backup from a newer release is refused; restore it with that release.

## Rebuild the L2 operator state from L1

If the `l2-data` volume is lost or damaged, rebuild `rollup-operator.json` from L1 instead of
starting the operator on an empty state. The tool replays the rollup's queued requests and every
committed batch from L1. It checks each batch's state root and commitment against the values L1
stored, and it writes a new state file only when the result equals the latest root on L1.

```bash
docker compose stop l2
docker compose exec -T node node scripts/export-l2-receipts.mjs > node-receipts.json
docker compose run --rm --no-deps -T l2 \
  node rollup/scripts/rebuild-from-l1.mjs --node-receipts - < node-receipts.json
docker compose start l2
```

Outside Docker: `npm run l2:rebuild -- --help` from `voting_node/`. The tool reads the same
settings as the operator (`L1_RPC`, `ROLLUP_ADDRESS` or the setup screen's choices, `L2_DATA_DIR`).
It needs no private key. It refuses to replace an existing state file unless you pass `--force`, and
then it keeps the old file as `rollup-operator.json.bak-<time>`. `--dry-run` checks without writing.
On a public RPC, start the scan at the rollup's deployment block with `--from-block N` (or set
`ROLLUP_DEPLOY_BLOCK`).

What can and cannot come back:

| Data | From L1 alone | Notes |
| --- | --- | --- |
| Elections, rolls, disqualifications, nullifiers, ballot counts | Yes | |
| Final sum of every **closed** election | Yes | It is in the CLOSE result on L1. |
| Running sum of an election that is still **open** | No | L1 never holds the encrypted ballots, on purpose. Pass an older copy of `rollup-operator.json` with `--ballots-from FILE` (repeat for several). The tool takes each ballot only if it matches the commitment on L1. |
| Batch history, receipts of batched ballots | Yes | |
| Ballots that were **never batched** | No | Those still in an older copy given with `--ballots-from` are queued again. |

If an open election cannot be rebuilt, the tool says which one and writes nothing. Keep a recent
copy of `l2-data` (see [Back up](#back-up)) so this case has an answer.

**Ballots the node accepted that are gone.** The node keeps a receipt for each ballot it passed to the
operator, but never the encrypted ballot itself, so it cannot resend one. With `--node-receipts`, the
tool lists every ballot the node has a receipt for that is neither on L1 nor in a file you gave. In an
open election, it marks that ballot "rejected", so the voter can cast again through the normal page.
Ask those voters to vote again. A ballot lost in an election that has already closed cannot be recovered.
