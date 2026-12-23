# Requirements

**NOT FOR PROFIT** — civic public good. Not a commercial product.

## Host

| Size | CPU | Memory | Disk | Good for |
| --- | --- | --- | --- | --- |
| Demo / evaluation | 1 vCPU | 1 GB | 5 GB | Trying the app on a laptop or a small VPS. |
| Small jurisdiction | 2 vCPU | 2 GB | 20 GB | A club, school, or town with thousands of voters. |
| Large jurisdiction | 4+ vCPU | 4+ GB | 50+ GB SSD | Tens of thousands of voters; see `docs/LOAD_TEST.md`. |

The production image boots with a 384 MB memory cap in CI. Leave headroom for the L2 operator and, on the local stack, Anvil.

Civic votes on a contract that checks proofs need somebody who makes them: 4 processors with AVX2 and
16 GB of memory for about 10,000 ballots an hour. That can be this server or another machine
([A machine for proofs](./prover.md)). Polls and the practice chain need none.

## Software

- Linux host with **Docker Engine 24+** and the **Compose v2** plugin (`docker compose`, not `docker-compose`).
- Git, to clone the repository.
- No Redis. Node application state is either JSON files on a persistent volume or Postgres via `DATABASE_URL`. See [Storage](#storage).
- To develop without Docker: **Node.js 24.7** or newer and npm.

## Storage

The Node keeps its working set in memory and persists it to one backend, chosen when the process starts. Compose uses Postgres. Leave `DATABASE_URL` empty only when you run the Node without Compose. The process logs which backend it opened, and `/health` reports it as `db.backend` (`json` or `postgres`). Names and defaults for each variable are in the [configuration reference](./configuration.md#storage).

### JSON files on a persistent volume

This is the default. With `DATABASE_URL` empty, the Node writes application state as files under `DATA_DIR`. The image uses `/data` for that directory, and Compose mounts the `node-data` volume there. The code takes this path whenever Postgres is not configured, including local development.

| Path under `DATA_DIR` | What it holds |
| --- | --- |
| `zk-voting.json` | Accounts and passkeys, sessions, elections, registrations, ballots, receipts, ceremony metadata, site settings, plugin state. |
| `l2-chain.json` | The explorer log (poll blocks). The name is historical. |
| `receipt-pdf.secret` | Key for locked receipt and outcome PDFs. Created when `RECEIPT_PDF_SECRET` is empty. |
| `election-keys/` | One vote-pass signing key per election (`vote-pass-rsa/`), and the tally key of every poll without guardians (`poll-tally-key/`). Created on first use. Without its tally key a poll cannot be counted, so back this folder up. |

Keep the `node-data` volume, or another persistent mount on `DATA_DIR`. That directory is the copy that survives a restart and a replacement container.

### Postgres via `DATABASE_URL`

Compose starts `postgres:16-alpine` as the `db` service. It is on the Compose network only and is not published on the host. The file ships no password. Compose refuses to start until you set `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, and `DATABASE_URL`. The URL uses the same role, password, and database, and the host name `db`:

```env
POSTGRES_USER=zkvote
POSTGRES_PASSWORD=choose-a-long-password
POSTGRES_DB=zkvote
DATABASE_URL=postgres://zkvote:choose-a-long-password@db:5432/zkvote
```

Percent-encode the password inside `DATABASE_URL` when it contains `:` `@` `/` `?` or `#`. Add `sslmode=require` only when the server expects TLS. The bundled server does not. Treat the password and the URL as secrets: keep them out of git and out of the image.

Running the Node without Compose, with `DATABASE_URL` empty, still uses the JSON files. That path is for local development. A Compose deploy uses Postgres.

On boot the Node creates its tables (`zkv_*`) and applies idempotent migrations. From then on it stores the same records as rows: the store document, the explorer log, and secrets such as the receipt PDF key (`zkv_secrets`).

The first boot against an empty database imports three files from `DATA_DIR` once: `zk-voting.json` (the store), `l2-chain.json`, and `receipt-pdf.secret`. Later boots read the database. The files stay on disk as the leftover of that import. The keys in `election-keys/` are copied to `zkv_secrets` one by one, the first time each is needed, so keep `DATA_DIR` mounted until the elections that were running at the move are counted.

`DATA_DIR` still holds ceremony artifacts (`ceremonies/`, `ceremony-inputs/`), plugin uploads (`plugins/`), and the writer lease (`leases/`). Mount a volume there when those files must survive a redeploy. A rolling update that overlaps two Node containers on one host shares that volume so they can take the writer lease, which is a lock on the local filesystem. Application state follows `DATABASE_URL` and remains in Postgres whether or not that volume is present.

When `DATABASE_URL` is set and Postgres cannot be reached, `/health` returns HTTP 503 and `db.ok` is false.

The L2 operator keeps its state as a file on the `l2-data` volume, separate from the Node backend described here.

## Network

| Port | Service | Expose publicly? |
| --- | --- | --- |
| 3000 | `node` web app and API | Only behind a TLS reverse proxy (Coolify, Caddy, nginx, Traefik) or the Tailscale sidecar. |
| 8546 | `l2` operator API | No. Keep it on the Compose network or `127.0.0.1`; its public reads can be exposed on purpose with `L2_RPC_BIND`. |
| 8545 | `l1` local chain (profile `local-l1`) | Never. Its test keys are public. |
| 443 | your reverse proxy | Yes, for a public voting site. |

## Domain and HTTPS

Passkeys (WebAuthn) only work on **HTTPS** origins, or on `localhost` for a demo.

- Pick a voting hostname you control, for example `vote.example.org`, and point DNS at the host.
- Set `VOTE_FQDN=vote.example.org`. The Node derives the passkey relying party, allowed origin, and the links printed on official PDFs from it.
- Terminate TLS in front of the Node. Coolify, Dokploy, and CapRover do this for you. The [Tailscale sidecar](./tailscale.md) can also issue a certificate for a `*.ts.net` name.

## Email (optional for a demo, required in production)

Sign-in MFA and Terms PDFs are sent through **AWS SES** (or an SES-compatible endpoint). Leave the SES variables empty for a local demo: no mail is sent.
