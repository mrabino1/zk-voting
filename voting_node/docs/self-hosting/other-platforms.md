# Dokploy, CapRover, and plain Compose

**NOT FOR PROFIT** — civic public good. Not a commercial product.

zk-voting is plain Docker Compose with no proprietary dependencies, so it runs on any host that can run Compose. These notes cover the open-source platforms that people ask about most.

## Dokploy

[Dokploy](https://dokploy.com) deploys a Compose file from a Git repository.

1. **Create Service → Compose**. Compose type: **Docker Compose** (not Stack: Stack mode runs `docker stack deploy`, which ignores `build:`).
2. Provider: your Git fork. Branch: `master` ([which one](./upgrading.md#release-channels)). Compose path: `./voting_node/docker-compose.yml`, or `./voting_node/docker-compose.tailscale.yml`.
3. **Environment**. Dokploy writes these to a `.env` file next to the Compose file:

   ```env
   POSTGRES_PASSWORD=a-long-random-word
   SETUP_TOKEN=another-one
   VOTE_FQDN=vote.example.org
   TRUST_PROXY=1
   ZK_VOTING_BIND=127.0.0.1
   ZK_VOTING_PORT=3100
   ```

   The database keeps the password that it was started with first. `SETUP_TOKEN` is the code that `/setup` asks for. The last two lines keep the site's own port on this machine, and away from 3000, which Dokploy itself uses.

4. **Domains**: add `vote.example.org` on service `node`, container port `3000`, HTTPS on.
5. **Deploy**. The first time takes 5 to 20 minutes. Then open `https://vote.example.org/setup`, enter the code, and go on with [First launch](./first-launch.md).

Notes:

- The named volumes survive redeploys and can be scheduled under **Volume Backups**: `postgres-data`, `install` (**the keys of the site's Ethereum accounts**), `node-data`, `l2-data` and `l1-data` (the practice chain). See [Backups](./backups.md).
- For a new version, deploy again. Look for one yourself: Dokploy does not tell the site which version it has, so Site admin cannot say when there is a newer one.
- Leave `COMPOSE_PROFILES` empty: Dokploy does HTTPS.
- Do not bind-mount files from the repository with a relative path; Dokploy re-clones on each deploy. Use **Advanced → Mounts → File Mount** instead. The bundled Tailscale file writes its serve config itself.

## CapRover

[CapRover](https://caprover.com) supports only a subset of Compose (`image`, `environment`, `ports`, `volumes`, `depends_on`, `hostname`, `cap_add`, `command`) and ignores `build`, `healthcheck`, `networks`, and `restart`. zk-voting needs `build` and health checks, so run it with plain Compose next to CapRover and let CapRover's Nginx route to it:

1. On the CapRover host, clone the repository, let `node` join CapRover's network, and install. Port 3000 of the host is usually CapRover's own, so the site takes another one:

   ```bash
   git clone https://github.com/<your-account>/zk-voting.git
   cd zk-voting/voting_node
   cat > docker-compose.override.yml <<'YAML'
   services:
     node:
       networks: [zk-voting, captain-overlay-network]
   networks:
     captain-overlay-network:
       external: true
   YAML
   ./setup.sh --domain vote.example.org --own-proxy --port 3100
   ```

2. In CapRover, create an app (for example `vote`) using the **Nginx reverse proxy** one-click app, with upstream `http://zk-voting-node:3000`.
3. Attach `vote.example.org` to that app and enable HTTPS.
4. Open the link that `./setup.sh` has printed.

Update with `./update.sh`.

## Plain Docker Compose (any Linux host)

Follow [Your own server, with Docker](./docker-compose.md). If ports 80 and 443 are free, `./setup.sh` does HTTPS by itself, and you need nothing from here.

If a web server of your own has these ports:

```bash
./setup.sh --domain vote.example.org --own-proxy
```

The site then listens on this machine only, at port 3000. Let your web server pass the address on to it. With [Caddy](https://caddyserver.com) that is all:

```text
vote.example.org {
  reverse_proxy 127.0.0.1:3000
}
```

With another one, such as nginx, take care of three things:

- It passes on the name of the site (`Host`) and the visitor's address (`X-Forwarded-For`).
- It lets through 10 MB at once (nginx: `client_max_body_size 10m;`). Pictures and [machines for proofs](./prover.md) need that.
- **It keeps no log of ballots**: none for `/l2/`, `/l1` and `/api/elections/…/vote`. Such a log could tell who voted, and when. The rules are in [the operator guide](../OPERATOR.md#vote-log-policy-operators-must-enforce).

Prefer not to run a public proxy at all? Use the [Tailscale sidecar](./tailscale.md).
