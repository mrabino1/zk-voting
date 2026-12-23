# Your own server, with Docker

**NOT FOR PROFIT** — civic public good. Not a commercial product.

One command installs a complete voting site: the website, its database, the part that brings ballots to
Ethereum and proves the count, a practice chain for trying everything out, and HTTPS. Everything else is
chosen in the browser afterwards.

You need a Linux server with Docker ([Requirements](./requirements.md)) and a name for the site that leads
to it, such as `vote.example.org`. To try it out on your own computer you need only Docker.

## Install

```bash
git clone https://github.com/<your-account>/zk-voting.git
cd zk-voting/voting_node
./setup.sh
```

It asks for one thing: the site's address. Leave it empty to try the site out on this computer. Then it
makes the passwords, builds and starts everything, and prints a link. The first time takes 5 to 20
minutes, mostly for the program that proves the count.

Open the link and follow the steps ([First launch](./first-launch.md)). Keep the link to yourself: whoever
opens it first gets the site.

| Option | |
| --- | --- |
| `--domain vote.example.org` | the address, without being asked |
| `--own-proxy` | your own web server or tunnel does HTTPS for that address already. The site then listens on this machine only, at port 3000 |
| `--port NUMBER` | another port than 3000 |
| `-y` | ask nothing |
| `--no-start` | only write `.env` |

Choose the final address before anybody registers. People sign in with passkeys, and those belong to the
address: with another one, everybody has to register again.

Without `--own-proxy`, the site gets a certificate by itself (Caddy) and needs ports 80 and 443. Run
`./setup.sh` again at any time, for example to give a site that you have tried out its address.

## Update

```bash
./update.sh
```

It gets the newest version, builds it while the site goes on, makes a backup under `voting_node/backups`,
and changes over. Your settings, texts, looks and votes stay. If the new version does not work for you:
`./update.sh --back`. More in [Upgrading](./upgrading.md). Site admin says when there is a newer version.

## Everyday commands

In `voting_node`:

```bash
docker compose ps                # is everything running?
docker compose logs -f node      # what the site is doing
docker compose restart node      # start one part anew
docker compose down              # stop. Everything is kept
```

`docker compose down --volumes` **deletes the site** with every vote and all keys.

## What runs, and where things are kept

| Service | Does | Keeps |
| --- | --- | --- |
| `node` | the website | `node-data`: uploads, plugins, keys of polls |
| `db` | Postgres | `postgres-data`: people, votes, settings, texts, pictures |
| `l2` | takes the ballots of civic votes, proves them and brings them to Ethereum | `l2-data`: ballots that are not final yet |
| `l1` | the practice chain | `l1-data` |
| `https` | HTTPS, if the site has an address and no other proxy | `https-data`: certificates |

The volume `install` has what `/setup` has saved, and **the keys of the site's accounts on Ethereum**. `.env`
has the password of the database. `./update.sh` copies all of these; how to keep and use such a backup is
in [Backups](./backups.md).

## By hand

`.env` is all that `./setup.sh` writes. [`.env.example`](../../.env.example) says what belongs into it. Any
[setting](./configuration.md) can stand there as well. What stands there wins over the browser, and
Site admin shows it as fixed.

```bash
docker compose up -d --build
curl -fsS http://127.0.0.1:3000/health
```

## Variants

- **Private, in a tailnet:** [Tailscale sidecar](./tailscale.md).
- **The program for proofs on another machine:** [A machine for proofs](./prover.md).
- **Polls only:** `L2_PROVER=none` in `.env` leaves the program for civic votes out and builds in a few minutes.
- **Two containers during an update:** [Rolling updates](./rolling-updates.md).
- **Something of your own in the Compose file:** `docker-compose.override.yml` (git ignores it; there is an
  example next to it).
