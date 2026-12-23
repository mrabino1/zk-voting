# Rolling updates

**NOT FOR PROFIT** — civic public good. Not a commercial product.

For programmers: what happens when a platform such as Coolify starts the new **Node** container before it stops the old one. What a
site keeper needs is in [the short page](./self-hosting/rolling-updates.md); on a server of your own `./update.sh` replaces the
containers, and there is no overlap.

Old and new share one data volume on one host. Only one of them writes.

The **L2 operator** is not overlapped: it has no writer lease. Recreate its container (stop, then start). Nothing that it has accepted is
lost: it is in its files, or on L1. A ballot of a civic vote that arrives meanwhile gets a 502 from the site, and the voter's device sends it
again by itself for some 25 seconds (`patiently` in [`packages/ballot/booth.js`](../packages/ballot/booth.js)). However often it arrives, it counts
once. Ballots of votes on the first contract get a 503, and the voter tries again.

**Not around the end of a civic vote.** L1 takes its last ballots for a quarter of an hour after the end (`MAX_BATCH_AGE` in the contract). If the
operator does not come back in that time, the ballots that still waited are lost.

## Failure modes

| Overlap | What goes wrong | What this repo does |
| --- | --- | --- |
| Two Node writers | Torn store, duplicate votes or registrations | Node lease. Mutations on the standby return HTTP 503 |
| Two rollup ticks | The same vote or roll is sent to L1 twice, and costs gas twice | Only the lease holder runs the tick. The contract takes a signed vote only once |
| Crash, no SIGTERM | The lock directory is left behind | Steal after the lease TTL (`WRITER_LEASE_TTL_MS`, default 8 s) and bump the fencing epoch |
| Healthcheck that fails while standby | Coolify never marks the new container healthy, so it never stops the old one | `/health` is HTTP 200 with `ok: true` for active and standby |
| Two operators on one volume | Two processes write the same files and send batches with one key | Not supported. Two operators of an L2, each with **its own key and volume**, get out of each other's way ([L2](./L2.md#what-it-keeps)); on the first contract there must be only one |

File locks only work when both containers mount the **same** Docker volume on the **same** host.
They do not coordinate two hosts, and they are not reliable on NFS. If the volume cannot be
shared, stop the old container first.

## Lease

`l2/lease/lease.mjs` is the lock. `mkdir` of `dataDir/leases/node.lock` is the atomic acquire. The
owner file records `ownerId`, `epoch`, `pid`, `heartbeat` and `ttlMs`; the epoch file is
`leases/node.epoch`. It is on the volume `node-data` also when the data is in Postgres.

A new container that cannot get the lease starts **standby**:

- It serves reads.
- `/health` stays ready (`ok: true`, `mode: "standby"`).
- It does not mutate the store or run the rollup tick.
- It passes ballots of civic votes on to the L2 (`/l2/v2/…`), like the active one: the site stores nothing of them.
- It polls about once a second.

The old container, on SIGTERM, stops accepting new writes, finishes in-flight writes, deletes the
lock directory and exits 0 within `stop_grace_period: 30s`. A graceful release does **not** bump
the epoch. A crashed holder is taken over after the TTL: the steal renames the lock directory
aside (only one rename wins), bumps the epoch and creates a new lock. Writes call `assertFence()`;
a stale owner is rejected.

## Idempotency

- A second ballot for the same nullifier is rejected (`NULLIFIER_USED`, HTTP 409). After the
  cutoff the code is `CLOSED`. Standby mutations are HTTP 503 `STANDBY` with `Retry-After: 2`.
- A vote pass (polls) is recorded in the poll book before its signature is returned, so a handover cannot
  issue a second pass.
- What the tick does on L1 can be done again: it first looks whether the vote is there, sends the roll only if it is another one, and the
  contract refuses what has already happened.

## Health

Do not require `mode=active` in the healthcheck. Both modes are success.

```json
{"ok":true,"ready":true,"mode":"active","acceptingWrites":true,"epoch":1}
```

`mode` is `active` or `standby`; the header is `x-zk-voting-mode`. Clients
(`apps/node/public/standby-retry.js` and the classic pages) retry HTTP 503 a few times, honoring
`Retry-After` (capped at 5s). The voter sees a short pause.

## Coolify settings

Apply these on the `node` service.

| Setting | Value |
| --- | --- |
| Update strategy | Rolling update: start the new container, wait until it is healthy, then SIGTERM the old one |
| Health path | `http://127.0.0.1:3000/health` |
| Health success | HTTP 200 and `ok` is not `false`. This matches active **and** standby |
| Do not | Require `mode=active`, or treat standby as unhealthy |
| Stop grace | 30 seconds (`stop_grace_period: 30s` in `docker-compose.yml`) |
| Health interval / start period | Interval 10s, `start_period` 25s, retries 12 |
| Volumes | The existing `node-data` volume, shared by old and new during the overlap. Not a fresh volume per container |
| One host | Required. Two hosts do not share this file lock. Use stop-then-start instead |

For the `l2` service use stop-then-start.

`docker-compose.rolling.yml` is the overlap smoke: `node-next` on host port 3001, same volume. The
first container stays `mode: "active"`; the second stays `mode: "standby"` and still returns
HTTP 200.

## The rollup contract

An update does not touch it: containers read its address from the volume `install`. The site puts a contract on a chain in two cases only. On the
practice chain it does so at its first start, and again if that chain is a new one. On a public test network somebody presses the button for it on
`/setup` ([L2](./L2.md#start-one)).
