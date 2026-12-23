# Backups

**NOT FOR PROFIT** — civic public good. Not a commercial product.

Every update makes a backup by itself. Two things are left for you: **copy it to another machine**, and make
one between updates, above all while a vote is going on.

## What there is to lose

| Where | What it holds | If it is lost |
| --- | --- | --- |
| volume `postgres-data` | People and their passkeys, rolls, votes, the ballots of polls, settings, texts, pictures, your Terms; the keys that open polls | Everybody starts over, and open polls cannot be counted. |
| volume `install` | **The keys of the site's accounts on Ethereum** (`node.key`, `operator.key`), the network that you have chosen, the mail password | The accounts, the ETH on them, and your L2. Nobody can bring them back. |
| volume `l2-data` | The files of the L2: ballots that are not final on Ethereum yet, the questions and papers of the votes that are going on, and the key for ballots that come through a relay | [See below](#when-only-the-files-of-the-l2-are-lost). |
| volume `node-data` | Plugins that you have uploaded, files of a trusted-setup ceremony | You upload them again. |
| volume `l1-data` | The practice chain | The practice votes on it. |
| `.env` | The password of the database, the site's address, and whatever you have added | You write it anew. The database keeps its password: `docker exec zk-voting-db printenv POSTGRES_PASSWORD` shows it as long as the container is there. |

What a civic vote has on Ethereum needs no backup: its result stays there. On the practice chain nothing is
at stake.

Compose puts the project's name before the names of the volumes: `zk-voting_install`. `docker volume ls` lists them.

## Every update makes one

`./update.sh` writes a backup before it changes over. It is in `voting_node/backups/update-DATE-TIME`, readable for
you alone, and the last five stay:

| File | From |
| --- | --- |
| `database.sql.gz` | the database |
| `keys.tar.gz` | `install` |
| `site.tar.gz` | `node-data` |
| `l2.tar.gz` | `l2-data` |
| `practice-chain.tar.gz` | `l1-data` |
| `env` | `.env` |

If you use another Postgres (`DATABASE_URL`), back that one up where it is.

## Between updates

Save this as `voting_node/backups/now.sh` (make the folder if there is none yet). It copies the same things while the
site goes on. Git leaves that folder alone, and `./update.sh` never deletes these copies.

```bash
#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
to=backups/by-hand-$(date +%Y%m%d-%H%M%S)
mkdir "$to"
docker compose exec -T db sh -c 'pg_dump --clean --if-exists -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip > "$to/database.sql.gz"
docker compose exec -T node tar -czf - -C /install . > "$to/keys.tar.gz"
docker compose exec -T node tar -czf - -C /data . > "$to/site.tar.gz"
docker compose exec -T l2 tar -czf - -C /data . > "$to/l2.tar.gz"
docker compose exec -T l1 tar -czf - -C /data . > "$to/practice-chain.tar.gz" || true
cp .env "$to/env"
echo "Backup: $PWD/$to"
```

Run it with `bash backups/now.sh`. For every night, add a line with `crontab -e`:

```text
30 3 * * * bash /home/you/zk-voting/voting_node/backups/now.sh
```

## Where to keep them

- **On another machine.** A backup next to the site is lost with it.
- **Encrypted.** It holds personal data and the site's keys. For polls without guardians it holds the ballots and
  the key that can open a single one (a ballot does not say whose it is).
- Keep one from before every update until you know that the new version works.

```bash
tar -cf - backups/update-20261224-101500 | gpg --symmetric --output site-backup.tar.gpg    # asks for a passphrase
gpg --decrypt site-backup.tar.gpg | tar -xf -                                              # and back
```

Put one back on a spare machine once, before you need it. Then switch that machine off again: two sites with the same
keys get in each other's way on Ethereum.

## Put one back

All files of a backup belong together: use them from the same folder. In `voting_node`:

```bash
b=backups/update-20261224-101500    # the one that you want

docker compose stop
docker compose up -d --wait db
gunzip -c "$b/database.sql.gz" | docker compose exec -T db sh -c 'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" "$POSTGRES_DB"' > /dev/null

# empties a folder and fills it from a file: service, folder, file
back() { docker compose run --rm --no-deps -T --entrypoint sh "$1" -c "find $2 -mindepth 1 -delete && tar -xzf - -C $2" < "$b/$3"; }
back node /install keys.tar.gz
back node /data site.tar.gz
back l2 /data l2.tar.gz
back l1 /data practice-chain.tar.gz

docker compose up -d
```

Everything that came after the backup is gone then, votes included. So do not do this while a vote is running that
has taken ballots since, unless its data is lost anyway.

**On a new machine**, do this first, and let the site's address lead there:

```bash
git clone https://github.com/<your-account>/zk-voting.git
cd zk-voting/voting_node
mkdir -p backups                    # copy the backup's folder into it
cp backups/update-20261224-101500/env .env && chmod 600 .env
docker compose build
```

Take the version that made the backup, or a newer one: a newer one brings the data up to date when it starts.

## Download a backup from Site admin

A super admin can download an encrypted backup without a terminal: **Site admin > Backup** (`/site-admin/backup`).

1. Sign in again if you signed in more than 10 minutes ago.
2. Choose a passphrase of at least 12 characters and type it twice. Store it apart from the file. Without it, nobody can open the file, you included.
3. Tick **Also include the install keys** if you have no other copy of them (see below).
4. Click **Download encrypted backup** and move the file off the server.

The file (`zk-voting-backup-YYYYMMDD-HHMMSS.zkvbackup`) contains:

| Part | What |
| --- | --- |
| Database | Everything in `postgres-data`, all from the same moment. |
| `node-data` | The data folder: uploaded plugins, files of a ceremony. |
| `install/voting.json` | The network for civic votes. It holds no keys, but the address of your Ethereum server, which may have a key of yours in it. |
| Everything else on `install`, only if ticked | `node.key`, `operator.key` and the other secrets there, the mail password among them. |

It does **not** contain the L2's files (`l2-data`), the practice chain, or `.env`.

**About the install keys.** Anyone with the file and its passphrase can use the site's accounts on Ethereum. Without
these keys the file cannot bring the site's L2 back. So tick the box once, after you have set up civic votes on a
public network, and keep that file offline.

The file is encrypted with AES-256-GCM under a key derived from your passphrase with scrypt. It is built and encrypted as it downloads; nothing is written to the server's disk. Only super admins can download it, at most 3 times per hour, and every download (and every refused attempt) is written to the Site admin audit log. The passphrase is never stored or logged.

### Restore a downloaded backup

> **In version 0.2.0 this does not work yet.** It ends with `null value in column "doc"` and changes nothing. Rely on
> the backups of `./update.sh` or `now.sh` until a newer version has corrected it.

The restore tool is in the site's image. It decrypts and checks the whole file before it changes anything.

```bash
docker compose stop node l2
docker compose up -d --wait db
docker compose run --rm --no-deps -v "$PWD/FILE.zkvbackup:/backup.zkvbackup:ro" node sh -c \
  'DATABASE_URL="postgres://$POSTGRES_USER:$POSTGRES_PASSWORD@db:5432/$POSTGRES_DB" node scripts/restore-backup.mjs --restore --force /backup.zkvbackup'
docker compose up -d
```

It asks for the passphrase. `--force` replaces what is there: it **drops the site's tables (`zkv_*`) in the database** and
overwrites files. Without it the tool refuses to touch a site that has data. If it says `Skipped: database`, it had no
`DATABASE_URL`, and the database is not restored.

Other ways to use it:

- `--list FILE` shows what is inside.
- `--extract DIR FILE` decrypts into a folder you can read: `manifest.json`, `database/*.jsonl` (one
  row per line), `node-data/` and `install/`. Delete that folder when you are done; it holds personal data.
- `--passphrase-file FILE`, or the variable `BACKUP_PASSPHRASE`, instead of typing it.

A backup from an older release is upgraded as it is restored. One from a newer release is refused; restore it with
that release.

## Coolify and other platforms

The same commands work with `docker exec` and the names of the containers. In a terminal on the server:

```bash
docker ps --format '{{.Names}}'                       # node-…, db-…, l2-…
docker exec db-… sh -c 'pg_dump --clean --if-exists -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip > database.sql.gz
docker exec node-… tar -czf - -C /install . > keys.tar.gz
docker exec l2-… tar -czf - -C /data . > l2.tar.gz
```

To put them back, stop these containers except `db-…` (`docker stop`), load the database with `docker exec -i`, and
fill each volume by its name from `docker volume ls`. Then start them again:

```bash
gunzip -c database.sql.gz | docker exec -i db-… sh -c 'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" "$POSTGRES_DB"' > /dev/null
docker run --rm -i -v NAME_OF_THE_VOLUME:/v alpine sh -c 'find /v -mindepth 1 -delete && tar -xzf - -C /v' < keys.tar.gz
```

## When only the files of the L2 are lost

Put `l2.tar.gz` of your latest backup back, and nothing else:

```bash
docker compose stop l2
docker compose run --rm --no-deps -T --entrypoint sh l2 -c \
  'find /data -mindepth 1 -delete && tar -xzf - -C /data' < backups/update-20261224-101500/l2.tar.gz
docker compose up -d l2
```

**An older copy is good enough:** the L2 gets everything that has happened since from Ethereum. Only ballots that it
had accepted and not yet brought there are gone. Ask people whose page still says "Your ballot is on its way" to
vote again before the vote ends, in a private window: in the usual one the page only shows the receipt.

**Without a copy** the L2 starts with an empty folder and gets elections, rolls and counted ballots back from
Ethereum. For votes that have not started that is enough. But in a vote that is going on nobody can vote any
more, and its result cannot be opened: the site gives the L2 the questions and the guardians' papers only before the
start. So make a backup once each civic vote has started.

## Rebuild the L2 operator state from L1

This is only for votes on the first contract, from before December 2026. Their state is one file on `l2-data`,
`rollup-operator.json`. If you have no copy of it, this tool makes it anew. It replays every batch from L1, checks each
against what L1 stored, and writes a file only when the result equals the latest root there.

```bash
docker compose stop l2
docker compose exec -T node sh -c \
  'DATABASE_URL="postgres://$POSTGRES_USER:$POSTGRES_PASSWORD@db:5432/$POSTGRES_DB" node scripts/export-l2-receipts.mjs' > node-receipts.json
docker compose run --rm --no-deps -T -e ROLLUP_DEPLOYMENT_FILE=/deployments/local.json l2 \
  node rollup/scripts/rebuild-from-l1.mjs --node-receipts - < node-receipts.json
docker compose start l2
```

If your new votes are on a public network, name the first contract in full instead. Its address is in the file that
`docker compose exec node cat /deployments/local.json` shows (`rollup`):
`-e L1_RPC=http://l1:8545 -e L1_CHAIN_ID=31337 -e ROLLUP_ADDRESS=0x…`, and `--from-block 0` after the tool's name.

`--dry-run` checks without writing. The tool needs no private key. It refuses to replace an existing state file unless
you pass `--force`, and then it keeps the old one as `rollup-operator.json.bak-<time>`. Outside Docker:
`npm run l2:rebuild -- --help` from `voting_node/`.

What can and cannot come back:

| Data | From L1 alone | Notes |
| --- | --- | --- |
| Elections, rolls, disqualifications, nullifiers, ballot counts | Yes | |
| Final sum of every **closed** election | Yes | It is in the CLOSE result on L1. |
| Running sum of an election that is still **open** | No | L1 never holds the encrypted ballots, on purpose. Pass an older copy of `rollup-operator.json` with `--ballots-from FILE` (repeat for several). The tool takes each ballot only if it matches the commitment on L1. |
| Batch history, receipts of batched ballots | Yes | |
| Ballots that were **never batched** | No | Those still in an older copy given with `--ballots-from` are queued again. |

If an open election cannot be rebuilt, the tool says which one and writes nothing. With `--node-receipts` it lists
every ballot that the site has a receipt for and that is neither on L1 nor in a file you gave. In an open election it
marks that ballot "rejected", so the voter can cast again through the normal page: ask those voters to. A ballot lost in
an election that has already closed cannot be recovered.
