# Requirements

**NOT FOR PROFIT** — civic public good. Not a commercial product.

## Host

| For | Processors | Memory | Disk |
| --- | --- | --- | --- |
| Trying it out, polls, civic votes on the practice chain | 2 | 2 GB | 20 GB |
| Civic votes on a public network, up to some 10,000 ballots | 4, x86-64 with AVX2 | 16 GB | 40 GB |
| More than that | 4 for the site, and [a machine for proofs](./prover.md) | 8 GB | 50 GB and more, SSD |

Running, the site with its database, operator and practice chain takes about 0.5 GB of memory. Building it takes 5 to 20
minutes, up to 1 GB of memory and 10 GB of disk (measured), once and again with an update. For polls only, `L2_PROVER=none` in
`.env` leaves out the part that takes longest.

## Software

- Linux host with **Docker Engine 24+** and the **Compose v2** plugin (`docker compose`, not `docker-compose`).
- Git, to clone the repository.
- Nothing else. Postgres comes with the installation. See [Storage](#storage).
- To develop without Docker: **Node.js 24.7** or newer and npm.

## Storage

Compose keeps the site's data in **Postgres**, in the service `db`. Without Compose, and without `DATABASE_URL`, the Node writes
JSON files instead: that is for development. The process says at its start which of the two it has opened, and so does
`/health` (`db.backend`: `json` or `postgres`). What to save, and how: [Backups](./backups.md).

### Postgres via `DATABASE_URL`

Compose starts `postgres:16-alpine` as the `db` service. It is on the Compose network only and is not published on the
host. `./setup.sh` makes its password and keeps it in `.env` (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`); on Coolify
the platform does. The Node makes its address of these.

To use a Postgres of your own, set `DATABASE_URL`, for example
`postgres://zkvote:PASSWORD@db.example.org:5432/zkvote`. Percent-encode the password when it contains `:` `@` `/` `?` or `#`,
and add `?sslmode=require` when the server expects TLS. The address is a secret like the password.

On boot the Node creates its tables (`zkv_*`) and applies idempotent migrations. From then on it stores the same records as rows: the store document, the explorer log, and secrets such as the receipt PDF key (`zkv_secrets`).

The first boot against an empty database imports three files from `DATA_DIR` once: `zk-voting.json` (the store), `l2-chain.json`, and `receipt-pdf.secret`. Later boots read the database. The files stay on disk as the leftover of that import. The keys in `election-keys/` are copied to `zkv_secrets` one by one, the first time each is needed, so keep `DATA_DIR` mounted until the elections that were running at the move are counted.

`DATA_DIR` still holds plugin uploads (`plugins/`), the writer lease (`leases/`), and the files of an old Groth16 ceremony, if there was one (`ceremonies/`). Mount a volume there when those files must survive a redeploy. A rolling update that overlaps two Node containers on one host shares that volume so they can take the writer lease, which is a lock on the local filesystem. Application state follows `DATABASE_URL` and remains in Postgres whether or not that volume is present.

When `DATABASE_URL` is set and Postgres cannot be reached, `/health` returns HTTP 503 and `db.ok` is false.

The L2 operator keeps its state as a file on the `l2-data` volume, separate from the Node backend described here.

## Network

| Port | Service | Reachable from outside? |
| --- | --- | --- |
| 80, 443 | `https` (Caddy), or a proxy of your own | Yes |
| 3000 | `node`: pages and API | Only behind HTTPS. `./setup.sh` binds it to `127.0.0.1` when the site has an address. |
| 8546 | `l2`: the operator | No. Voters' browsers reach it through the site, at `/l2`. |
| 8545 | `l1`: the practice chain | No. Browsers reach it through the site, at `/l1`. |
| 5432 | `db` | Never |

The site itself asks other servers: Ethereum (for civic votes on a public network, and for token polls), your mail server, and
GitHub once a day for newer versions (`LOOK_FOR_UPDATES`).

## Domain and HTTPS

Passkeys (WebAuthn) only work on **HTTPS** origins, or on `localhost` for a demo.

- Take a name that you control, for example `vote.example.org`, and let it lead to the server. **Choose it before anybody
  registers:** passkeys belong to that name.
- `./setup.sh` asks for it and gets the certificate. Coolify, Dokploy and CapRover do that themselves, and so does the
  [Tailscale sidecar](./tailscale.md) for a `*.ts.net` name.

## Email

Any mail server (SMTP) or AWS SES. Without one the site works, but it cannot invite guardians, tell voters anything, or ask for a
code at sign-in; it says so, and shows links that you pass on yourself. Set it up on `/setup` or in Site admin > Email.
