# Self-hosting zk-voting

**NOT FOR PROFIT** — civic public good. Not a commercial product.

zk-voting is built to be run by anyone who needs to read the will of the people: a city, a union, a cooperative, a school board, a club. These pages explain how to install a site, open it to people, and keep it up to date.

Every running site serves them at `/docs`, so you can read them without leaving it.

> **Your name, your looks.** "ZK-Voting" is only the default. Name, logo, colours, fonts, pictures, every
> text and the home page are changed in the browser, in **Site admin**. They are kept with your site and
> not in the code, so updates do not get in their way ([Forking and staying current](./forking.md)).

**Nobody outside this project has checked the software yet.** Civic votes can use the practice chain or
a test network; Ethereum itself cannot be chosen. Do not hold a binding vote with it.

## Install

| Page | Use it when |
| --- | --- |
| [Requirements](./requirements.md) | You want to know which server you need, and what about ports, the address and HTTPS. |
| [Your own server, with Docker](./docker-compose.md) | You have a Linux server, or want to try it out on your computer. One command. |
| [Coolify](./coolify.md) | You use Coolify: fork, deploy, open the site. |
| [Dokploy, CapRover, plain Compose](./other-platforms.md) | You use another platform of that kind, or a web server of your own. |
| [Tailscale sidecar](./tailscale.md) | You want private operator access, automatic HTTPS on a `*.ts.net` name, or an optional public Funnel. |
| [First launch](./first-launch.md) | The site runs, and you open it for the first time. |
| [Configuration reference](./configuration.md) | You need to know what a setting or an environment variable does. |
| [A machine for proofs](./prover.md) | Civic votes on Ethereum need more computing than your server has: which Linux machine to take, and the one line that adds it. |
| [Health checks](./health-checks.md) | You connect a monitor, a proxy or a platform. |

## Upgrade

| Page | Use it when |
| --- | --- |
| [Upgrading](./upgrading.md) | There is a new version: `./update.sh`, or Redeploy in Coolify, and what changes with it. |
| [Backups](./backups.md) | Before every upgrade, and on a schedule. |
| [Rollback](./rollback.md) | A new version does not work for you, and you want the one before. |
| [Rolling updates](./rolling-updates.md) | You want deploys in which the old and the new container overlap. |
| [Forking and staying current](./forking.md) | You run your own fork and want to keep taking upstream releases without conflicts. |
| [Customizing the landing page](./customizing.md) | You want your own home page sections, custom CSS, or header and footer HTML, from Site admin, the JSON API or files in your fork. |

## Trusted setup

| Page | Use it when |
| --- | --- |
| [Groth16 ceremony](./ceremony.md) | You coordinate the trusted setup of the older Groth16 circuits. Civic votes need none. |

## Community

| Page | Use it when |
| --- | --- |
| [Community forum (optional Discourse)](./discourse.md) | You want constituents to discuss polls and elections on an open-source forum next to the site, and you need the rule for when a result may be mentioned. |

## What runs

| Service | Image | Role |
| --- | --- | --- |
| `node` | built from `Dockerfile` | The site and its API. Counts polls itself. |
| `l2` | built from `l2/Dockerfile`, with the prover in it (Rust) | The site's own L2 for civic votes: takes the ballots, proves the count and brings it to Ethereum. |
| `db` | `postgres:16-alpine` | What the site knows: people, votes, settings, texts, pictures. |
| `l1` | Foundry (Anvil) | The practice chain (31337): an Ethereum of your own, for trying civic votes out. The site itself puts the voting contract on it. |
| `https` | `caddy:2.10-alpine` | HTTPS for the site's address. Only if `./setup.sh` has switched it on. |
| `tailscale` | `tailscale/tailscale:stable` | Only in `docker-compose.tailscale.yml`: joins the site to your tailnet and does HTTPS there. |

All of it runs on one machine, with no paid service: a fork works out of the box. On `/setup` you choose
where civic votes are counted: on the practice chain, on a public test network (Sepolia, Hoodi), or
nowhere, if you want polls only. You can change that in Site admin > Civic votes: network, whenever no
civic vote is going on.

## Deeper reading

- `docs/OPERATOR.md` — running a site day by day: votes, guardians, keys, alerts, logs.
- `docs/L2.md` — the L2 for civic votes, also without this site.
- `docs/proposals/ROLLUP-V2.md`, at the root of the repository — how a civic vote stays secret and is counted.
- `docs/ROLLING_UPDATES.md` — writer lease, fencing, and failure modes during overlap.
- `docs/ARCHITECTURE.md` — package map and interfaces.
