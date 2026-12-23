# Coolify

**NOT FOR PROFIT** — civic public good. Not a commercial product.

[Coolify](https://coolify.io) is an open-source program that runs websites on your own server. It builds this
repository, takes care of HTTPS and brings updates. **There is nothing to type before the first deploy.** It
makes the passwords, and you choose the rest in the browser.

## 1. Fork the repository

On GitHub, fork `zk-voting`. The fork is your site's source. You need not change anything in it: name, looks
and settings are kept with your site, so you can [take updates](./forking.md) at any time.

## 2. Make the resource

1. In your Coolify project: **+ New > Public Repository** (or **Private Repository** for a private fork).
2. Repository: your fork. Branch: `master` ([which one](./upgrading.md#release-channels)).
3. Build pack: **Docker Compose**.
4. **Base Directory:** `/voting_node`
5. **Docker Compose Location:** `/docker-compose.coolify.yml`
6. **Deploy.** The first time takes 5 to 20 minutes, mostly for the program that proves the count.

Coolify makes these by itself and keeps them. They are under **Environment Variables**:

| Variable | What it is |
| --- | --- |
| `SERVICE_PASSWORD_SETUP` | The **setup code**. `/setup` asks for it once |
| `SERVICE_USER_POSTGRES`, `SERVICE_PASSWORD_POSTGRES` | The account of the database |
| `SERVICE_FQDN_NODE` | The site's address, see the next step |

## 3. Give it your address

Coolify first gives the site a temporary address, often without https. **Passkeys work with https only, and they
belong to the address on which they were made.** So before anybody registers:

1. Let a name lead to your Coolify server, for example `vote.example.org`.
2. In the resource, open the service **node** and set **Domains** to `https://vote.example.org`.
3. Redeploy. Coolify gets the certificate, and the site finds its address by itself.

## 4. Follow the steps in the browser

Open the address. Every page leads to **/setup** as long as the site has no administrator. Enter the code from
`SERVICE_PASSWORD_SETUP`, make a passkey, and go on from there: [First launch](./first-launch.md).

## Updates

Press **Redeploy**, or switch on **Auto Deploy** for the branch. Coolify builds the new version while the site goes
on. In a fork, get the updates into it first: on GitHub with **Sync fork**. Site admin says when there is
something new.

Read [Upgrading](./upgrading.md) before the first one, and keep backups.

## Backups

These volumes stay when you redeploy: `postgres-data` (people, votes, settings, texts, pictures), `install` (**the keys of
the site's Ethereum accounts**, the network, the mail password), `node-data`, `l2-data` and `l1-data` (the practice
chain). Back up at least the first two: [Backups](./backups.md).

## Settings

Everything is in Site admin. If you would rather keep something with the server, add it under **Environment
Variables** and redeploy. It then wins over the browser, and Site admin shows it as fixed. The
[configuration reference](./configuration.md) has them all.

The build uses the processor of the machine that it runs on. If Coolify builds on another server than the one that
runs the site, set `L2_PROVER_CPU` to `x86-64-v3`. For a site that holds polls only, `L2_PROVER=none` leaves the voting
program out, and the build takes a few minutes.

## Health checks

The services have their own. If you switch on Coolify's as well: path `/health`, port `3000`, service **node**, HTTP 200.
Do not look for `"mode":"active"`: during an update the new container waits in standby.

Until you have chosen where civic votes are counted, the service `l2` waits, too. That is as it should be.
