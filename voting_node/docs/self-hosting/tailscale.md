# Tailscale sidecar

**NOT FOR PROFIT** — civic public good. Not a commercial product.

`docker-compose.tailscale.yml` is the whole site plus a [`tailscale/tailscale:stable`](https://hub.docker.com/r/tailscale/tailscale) sidecar. It joins the site to your tailnet, gets an HTTPS certificate for a `*.ts.net` name, and passes requests on to the site. Use it to:

- give officers and operators **private access** without opening any public port;
- get **HTTPS for passkeys** with no domain or reverse proxy of your own;
- optionally publish the voting site to the internet with **Tailscale Funnel**.

The Tailscale client is open source (BSD-3-Clause). A coordination server is required: Tailscale's hosted service, or the open-source [Headscale](https://github.com/juanfont/headscale).

## 1. Create an auth key

In the Tailscale admin console, open **Settings → Keys → Generate auth key**. A reusable, tagged key (for example `tag:zk-voting`) is best for servers. Turn on **MagicDNS** and **HTTPS certificates** for the tailnet.

## 2. Configure

```bash
git clone https://github.com/<your-account>/zk-voting.git
cd zk-voting/voting_node
./setup.sh --domain zk-voting.your-tailnet.ts.net --own-proxy --no-start
```

The address must be the exact HTTPS name that Tailscale serves (`<TS_HOSTNAME>.<tailnet>.ts.net`), otherwise passkeys are refused.

That makes the passwords and writes them into `.env`. Add three lines to it:

```env
TS_AUTHKEY=tskey-auth-...
TS_HOSTNAME=zk-voting
COMPOSE_FILE=docker-compose.tailscale.yml
```

`TS_HOSTNAME` is the machine's name on the tailnet. The last line makes `./setup.sh`, `./update.sh` and every `docker compose` command use this Compose file. **Without it, `./update.sh` starts the site without the sidecar.** An installation from before December 2026 needs the line as well.

## 3. Start

```bash
./setup.sh -y
```

This builds and starts everything, which takes 5 to 20 minutes the first time, and prints a link. Open it from any device on the tailnet, and go on with [First launch](./first-launch.md). The first HTTPS request can take a few seconds while the certificate is issued.

Update with `./update.sh`, as anywhere else ([Upgrading](./upgrading.md)).

## How it is wired

| Setting | Value | Why |
| --- | --- | --- |
| `TS_AUTHKEY` | `${TS_AUTHKEY:?}` | Required. Compose (and Coolify) refuse to start without it. |
| `TS_HOSTNAME` | `${TS_HOSTNAME:-zk-voting}` | Tailnet machine name. |
| `TS_STATE_DIR` | `/var/lib/tailscale` on volume `tailscale-state` | Keeps the node identity across restarts, so the key is used once and the name stays stable. |
| `TS_USERSPACE` | `true` | No `NET_ADMIN` capability or `/dev/net/tun` needed. |
| `TS_SERVE_CONFIG` | `/config/serve.json` | Written at start-up: HTTPS on 443 is passed on to `http://node:3000`. `${TS_CERT_DOMAIN}` is filled in by Tailscale. |
| `TS_FUNNEL` | `${TS_FUNNEL:-false}` | `true` publishes the site to the internet through Funnel (the tailnet policy must allow Funnel for this node). |
| `TS_ENABLE_HEALTH_CHECK` | `true` | Serves `/healthz` on `TS_LOCAL_ADDR_PORT` (`127.0.0.1:9002`): HTTP 200 once the node has a tailnet IP. |
| Network | `zk-voting` | Same Compose network as `node`, so the proxy reaches `node:3000`. |

The site's own port is bound to `127.0.0.1` in this file, and no other service has a port, so nothing is reachable from the public network except through Tailscale (or a proxy you add).

## Behind Coolify or Dokploy

Pick `/docker-compose.tailscale.yml` in `/voting_node` as the Compose file. Set `TS_AUTHKEY`, `POSTGRES_PASSWORD` (a long random word), `SETUP_TOKEN` (the code for `/setup`), `VOTE_FQDN` and `TRUST_PROXY=1` in the UI. You can keep a public Coolify domain on `node` and use the tailnet name for officer access, or skip the public domain and use Funnel. Only one name can be `VOTE_FQDN` (the passkey authority), so choose the one voters will use.

## Alternative: share the network namespace

Instead of the serve proxy, the Node can run inside the sidecar's network namespace with `network_mode: service:tailscale` on `node`. Then `node` cannot join other Compose networks, and `L1_RPC` and `L2_URL` must point at addresses reachable from the sidecar. The bundled file uses the proxy because it keeps the default topology unchanged.

## Troubleshooting

- `docker compose logs tailscale` shows the login URL or auth errors. An expired or single-use key that was already consumed needs a new key, or remove the `tailscale-state` volume to re-register.
- Health stays `starting`: the node has no tailnet IP yet. Check the key and that the host can reach the coordination server over HTTPS.
- Passkey errors: `VOTE_FQDN` must equal the `*.ts.net` name exactly, without `https://`.
