# Health checks

**NOT FOR PROFIT** — civic public good. Not a commercial product.

The images and all three Compose files have their own health checks, so there is normally nothing to set up. `docker compose ps` shows them.

## Endpoints

| Service | URL | Healthy |
| --- | --- | --- |
| `node` | `GET /health` at the site's address, or `http://127.0.0.1:3000/health` on the server (also `/api/health`) | HTTP 200 and `"ok": true`. HTTP 503 when the database does not answer |
| `l2` | `GET http://127.0.0.1:8546/health`, inside its container only: no port leads to it | HTTP 200. `"status": "ok"`, or `"standby"` while it waits. HTTP 503 with `"reason": "prover_unavailable"` when the program for proofs has stopped; the container then starts anew by itself |
| `tailscale` (optional) | `GET http://127.0.0.1:9002/healthz` inside the sidecar | HTTP 200 once the node has a tailnet IP |

```bash
curl -fsS http://127.0.0.1:3000/health                           # the site, and how it sees the L2
docker compose exec l2 curl -fsS http://127.0.0.1:8546/health    # the L2 itself
curl -fsS http://127.0.0.1:3000/l2/v2/status                     # the L2, as everybody may ask it
```

## What `/health` returns

```json
{
  "ok": true,
  "ready": true,
  "mode": "active",
  "db": { "backend": "postgres", "ok": true, "latencyMs": 3 },
  "acceptingWrites": true,
  "app": "zk-voting",
  "voteFqdn": "vote.example.org",
  "rollupConfigured": true,
  "l2": { "status": "ok", "reason": null },
  "disclosure": { "...": "..." }
}
```

- `mode` is `active` for the process that holds the writer lease and `standby` for a second process waiting to take over during a rolling update. **Both are healthy.** A standby serves reads and answers writes with HTTP 503 and `Retry-After: 2`. The response header `x-zk-voting-mode` carries the same value.
- `ok` follows the database only. A site whose L2 is away goes on with everything but civic votes: a ballot for one gets HTTP 502, and the voter's device sends it again for almost half a minute before it says so.
- `l2` is the site's L2 as the site sees it, see below.

| `l2.status` | Means |
| --- | --- |
| `ok` | It works. |
| `unconfigured` | No civic votes here: polls only, or nobody has chosen a network on `/setup` yet. The L2 itself says `standby` then. |
| `standby` | It waits for the Ethereum server or the contract to answer, and tries again by itself every minute. |
| `starting`, `degraded` | Only with `L2_ALLOW_DEGRADED=1`: it is up, but the contract cannot be used yet. `reason` says why. |
| `unreachable` | It does not answer: `docker compose logs l2`. |

`/l2/v2/status` says more: `troubles` lists what does not work right now and is empty when all is well, and `prover` is `running` or `stopped`. On a site without civic votes it answers HTTP 503 and says so.

**Around the end of a civic vote this matters most:** Ethereum takes its last ballots for a quarter of an hour, and what is not there by then is
lost. If you watch your server with a tool of your own, let it call you at such a time. The site sends an urgent alert by itself
([The end of a vote](../OPERATOR.md#the-end-of-a-vote)).

## Built-in probe

```yaml
healthcheck:
  test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
  interval: 10s
  timeout: 5s
  retries: 12
  start_period: 25s
```

The images also have `curl` and `wget`, because some platforms (Coolify) run their own `curl ... || wget ...` probe inside the container.

## Rules for PaaS probes

- Path `/health`, port `3000`, success = HTTP 200.
- Never require `mode=active`. During a rolling update the new container is `standby` until the old one exits, so that rule deadlocks the rollout.
- Give the first boot at least 25 seconds (`start_period`).

## Monitoring

- Point an uptime monitor at `https://vote.example.org/health`. Alert on anything but HTTP 200. If you hold civic votes, alert as well when `l2.status` is not `ok`.
- The site writes to its super admin by itself when it needs somebody: too little ETH, an Ethereum server or an L2 that does not answer, emails that fail, a vote that does not go on ([operator alerts](../OPERATOR.md#notifications-and-operator-alerts)). That needs a mail service.
- Site admin > Civic votes: network shows how many more votes the site's ETH is enough for.
- Watch the disk: the volumes, `voting_node/backups`, and older images (`docker system df`).
