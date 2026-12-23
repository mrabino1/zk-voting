# Rolling updates

**NOT FOR PROFIT** — civic public good. Not a commercial product.

A rolling update starts the new container, waits until it is healthy, then stops the old one. This page is for platforms that work like that, such as Coolify. On a server of your own you do not need it: `./update.sh` builds the new version while the site goes on, and the site is away for some seconds only ([Upgrading](./upgrading.md)).

zk-voting supports rolling updates on **one host**.

## How it stays safe

- Old and new Node containers mount the **same** `node-data` volume.
- The Node takes a file **writer lease** before writing.
- The new container starts in **standby**: `/health` returns HTTP 200 with `"mode":"standby"`. It serves reads and answers writes with HTTP 503 `maintenance handover` and `Retry-After: 2`. The web app retries those automatically.
- On `SIGTERM` the old container flushes, releases the lease, and exits within `stop_grace_period: 30s`. The standby takes over. If the old one crashes, the lease expires after `WRITER_LEASE_TTL_MS` (default 8 seconds).
- **The L2 (`l2`) has no writer lease, so two of its containers must never share its volume.** Its container is replaced: stopped first, then started. A ballot of a civic vote that arrives in these seconds gets no answer. The voter's device sends it again by itself for almost half a minute; after that the page asks the voter to try again later. However often it is sent, it counts once. Ballots that the L2 has accepted already are in its files, and it goes on with them.

## Coolify settings

| Setting | Value |
| --- | --- |
| Strategy | Rolling update (start new, wait healthy, stop old) |
| Node health | `http://127.0.0.1:3000/health`, HTTP 200 |
| Grace period | 30 seconds |
| Volumes | The existing `node-data`, not a new volume |

Never require `mode=active` in a probe.

If your platform stops the old containers of a Compose file before it starts the new ones, that is fine as well. The site is away for some seconds, and nothing is lost.

## Not supported

- **Two hosts.** File leases do not cross machines. Stop the old host before starting a new one.
- **Different volumes per container.** Both containers must see the same files.

## Try it locally

`docker-compose.rolling.yml` starts a second Node (`node-next`, port 3001) on the same volume, next to a site that runs already:

```bash
docker compose -f docker-compose.yml -f docker-compose.rolling.yml up -d --no-build node-next
curl -fsS http://127.0.0.1:3001/health   # "mode":"standby"
docker compose stop node                 # node-next takes the lease
docker compose up -d --remove-orphans    # back to one
```

Failure modes and fencing: `docs/ROLLING_UPDATES.md`.
