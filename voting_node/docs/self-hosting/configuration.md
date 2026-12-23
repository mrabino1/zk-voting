# Configuration reference

**NOT FOR PROFIT** — civic public good. Not a commercial product.

Every setting is an environment variable read when the process starts. **With
[Coolify and `docker-compose.coolify.yml`](./coolify.md) you do not need to set any of them:**
the platform and the setup screen fill them in (below). Otherwise run `./setup.sh` to write
`.env` from a few questions (see [First launch](./first-launch.md)), or copy `.env.example` to
`.env` and edit it; Compose interpolates it.

Never commit `.env`, and never bake secrets into an image.

> Under plain Docker Compose a variable reaches a container only if the Compose file lists it
> under that service's `environment:`. A line in `.env` for a variable the file does not list
> has no effect.

## Precedence

For most settings, highest first:

1. Environment variable you set (Compose `.env`, Coolify / Dokploy UI).
2. Filled automatically at start-up (next section): from the hosting platform, or from what
   the setup screen saved on the `install` volume.
3. Value saved in the app, where a setting is editable there.
4. Built-in default.

What the site looks like and says about itself is the other way round, so that the people who run
the site can change it without touching the server:

| Setting | Highest first |
| --- | --- |
| Product name | `CLIENT_BRAND_NAME` (only with `VOTE_FQDN`), layout file, Site admin, `BRAND_*` |
| Header logo | layout file, Site admin, `CLIENT_LOGO_URL` |
| Menu, colours, widgets | plugin, `layout.override.mjs`, `layout.json`, Site admin |
| Home page, custom CSS, header and footer HTML | Site admin, your fork's `site/` files |
| Contact, source, project and forum links | `/setup`, `SITE_*` |
| Feedback time window, log level | Site admin, environment |

## Filled automatically

When a variable is empty, the node and the L2 operator fill it at start-up and log the names
they filled (never the values). A variable you set always wins.

| Variable | Filled from | Notes |
| --- | --- | --- |
| `VOTE_FQDN` | `COOLIFY_FQDN` (first host) | Coolify injects it into a service that has a domain. |
| `PUBLIC_BASE_URL` | `COOLIFY_URL` (first URL) | Keeps Coolify's scheme, so a plain-http test domain is not advertised as https. |
| `TRUST_PROXY` | `1` when Coolify is detected | Coolify always routes through its proxy. |
| `DATABASE_URL` | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_HOST` (default `db`), `POSTGRES_PORT` (default `5432`) | Values are URL-encoded. |
| `L2_BALLOT_TOKEN` | `$INSTALL_DIR/l2-ballot-token` | Generated once by whichever of node and l2 starts first. |
| `L1_RPC`, `L1_CHAIN_ID`, `ROLLUP_ADDRESS`, `ROLLUP_DEPLOYMENT_FILE`, `ROLLUP_JURISDICTION_ID`, `ROLLUP_DEPLOY_BLOCK`, `ROLLUP_PRIVATE_KEY`, `OPERATOR_PRIVATE_KEY`, `ZK_VOTING_ALLOW_MOCK_PROOFS` | `$INSTALL_DIR/voting.json` and the key files next to it | Written by `/setup`, "How civic votes are counted". Built-in test chain: the local Anvil chain and its public test keys (refused on any other chain). Public network: the address from [`networks.json`](../../packages/chain-client/networks.json) and keys generated on the server. `ROLLUP_JURISDICTION_ID` is saved by itself once the governor makes the node account a clerk. |
| `POLLS_ENABLED`, `VOTING_TOKEN_ADDRESS`, `VOTING_TOKEN_CHAIN_ID`, `VOTING_TOKEN_START_BLOCK`, `TOKEN_RPC_1`, `TOKEN_RPC_1_2` | `$INSTALL_DIR/polls.json` | Written by `/setup`, "Token polls (ERC-20)", after live checks of the token and the RPC. Node only. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, or `SES_FROM_ADDRESS`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | `$INSTALL_DIR/mail.json` | Written by `/setup`, "Email". Holds the password (mode 600); never sent back to the browser. Node only. |

| Variable | Default | Purpose |
| --- | --- | --- |
| `INSTALL_DIR` | empty (`/install` in `docker-compose.coolify.yml`) | A directory shared by the node and l2 containers (mode 700, owned by the app user). Holds the shared ballot token, the setup screen's choices (civic votes, token polls, email) and any keys it generated. Empty: nothing is filled from it and `/setup` cannot change how civic votes are counted. **Back it up**: it holds this site's Ethereum keys. |
| `POSTGRES_HOST`, `POSTGRES_PORT` | `db`, `5432` | Only used to build `DATABASE_URL` when it is empty. |
| `RESTART_ON_SETUP` | empty (`1` in `docker-compose.coolify.yml`) | `1`: after `/setup` saves how civic votes are counted, token polls or email, the node restarts itself (the container's restart policy brings it back). Leave empty where nothing restarts the process (`npm start`); the setup screen then asks you to restart. |
| `OPERATOR_PRIVATE_KEY_SET` | set by `docker-compose.coolify.yml` | Tells the node that `OPERATOR_PRIVATE_KEY` is set for l2 (never the key), so `/setup` leaves the rollup settings alone. |

## Host and URLs

| Variable | Default | Purpose |
| --- | --- | --- |
| `ZK_VOTING_PORT` | `3000` | Host port Compose publishes for `node`. |
| `ZK_VOTING_IMAGE_TAG` | `local` (`latest` in the Tailscale file) | Tag for the locally built images. |
| `VOTE_FQDN` | empty | Public voting hostname (`vote.example.org`). Bare hostname only. Empty means a `localhost` demo. |
| `RP_ID` | `localhost` | Passkey relying party. Ignored as `localhost` when `VOTE_FQDN` is set. |
| `WEBAUTHN_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | Allowed browser origins. `https://$VOTE_FQDN` is always added. The request origin is accepted only when the host is already allowed. |
| `WEBAUTHN_HOST_SUFFIXES` | empty | Comma-separated parent domains. A host equal to a suffix, or a subdomain of one, may run a passkey ceremony. The RP ID is the request host unless `RP_ID` is that host or a parent of it. |
| `PUBLIC_BASE_URL` | empty → `https://$VOTE_FQDN` | Origin printed in official-outcome QR codes. |
| `TRUST_PROXY` | empty | Set `1` behind a reverse proxy or Tailscale so rate limits see the real client. |

## Site identity

Who runs this site and which project it runs. Every page's footer and a few links show these.
This repository is forked, so the defaults never send a fork's visitors to the upstream
project's inbox or advertise upstream's services. Set them on `/setup` (step 5, "Who runs this
site", available any time to the super admin); a value saved there wins over the variable.

| Variable | Default | Purpose |
| --- | --- | --- |
| `SITE_CONTACT_EMAIL` | empty (no contact line) | Public contact address in the footer. |
| `SITE_CONTRACTING_CTA` | off | `true`: show "We are available for contracting for your local implementation" with an Email button (needs `SITE_CONTACT_EMAIL`). |
| `SITE_SOURCE_URL` | the upstream repository | "Open source" link and GitHub icon. **AGPL-3.0:** if your site runs modified code, point this at your fork's repository. Cannot be hidden. |
| `SITE_PROJECT_URL` | `https://zk-voting.org` | The "About" link, "What ZK Voting is" and "powered by". `none` hides them. |
| `SITE_FORUM_URL` | `https://community.zk-voting.org` | Community forum link. `none` hides it; set your own [Discourse](./discourse.md) if you run one. |

## Storage

| Variable | Default | Purpose |
| --- | --- | --- |
| `POSTGRES_USER` | required by Compose | Role created by the bundled `postgres:16-alpine` service. Compose refuses to start when this is empty. |
| `POSTGRES_PASSWORD` | required by Compose | Password for that role. Compose ships no default. The same secret, percent-encoded, goes in `DATABASE_URL`. |
| `POSTGRES_DB` | required by Compose | Database name created on first start of the `db` service. |
| `DATABASE_URL` | required by Compose | Postgres connection string. For the bundled server: `postgres://USER:PASSWORD@db:5432/DB`. When set, Node app state (accounts and passkeys, sessions, elections, registrations, ballots, receipts, ceremonies metadata, site settings, plugin state, the explorer chain, the receipt PDF secret) lives in Postgres. Tables are created on boot (`zkv_*`, idempotent migrations). Empty, outside Compose: JSON files in `DATA_DIR`. The active backend is logged at startup and shown in `/health` as `db`. |
| `DATA_DIR` | `/data` in the image | JSON store when `DATABASE_URL` is empty. With Postgres it still holds large files (ceremony artifacts, plugin uploads) and the writer lease. On the first boot against an empty database, an existing `zk-voting.json`, `l2-chain.json`, and `receipt-pdf.secret` here are imported once; the files are left in place and no longer read. |
| `PGSSLMODE` | empty | Fallback for `sslmode` when the URL has none (`require`, `verify-full`). |
| `PG_POOL_MAX` | `5` | Postgres pool size. |

`/health` returns `503` with `db.ok: false` when Postgres is configured but unreachable.

## Site customization

| Variable | Default | Purpose |
| --- | --- | --- |
| `LANDING_FILE` | `apps/node/site/landing.json` | The fork's default home page sections. |
| `CUSTOM_CSS_FILE` | `apps/node/site/custom.css` | The fork's default custom CSS. |
| `CUSTOM_HEADER_FILE` | `apps/node/site/header.html` | The fork's default header HTML. |
| `CUSTOM_FOOTER_FILE` | `apps/node/site/footer.html` | The fork's default footer HTML. |

| `LAYOUT_FILE` | `apps/node/site/layout.json` | Menu, colours, widgets and branding as a file. A part it does not mention is left to Site admin. |
| `LAYOUT_OVERRIDE_MODULE` | `apps/node/site/layout.override.mjs` | The same from code. See [Plugins](../plugins/README.md#layout-overrides-without-plugins). |
| `BRAND_NAME`, `BRAND_SHORT_NAME`, `BRAND_TAGLINE` | `ZK-Voting` | Name until someone sets one in Site admin > Appearance. |
| `CLIENT_BRAND_NAME`, `CLIENT_BRAND_SUBTITLE` | empty | With `VOTE_FQDN` set: the name and the line under it, above what Site admin saves. |
| `CLIENT_LOGO_URL`, `CLIENT_BRAND_URL` | empty | With `VOTE_FQDN` set: the header mark, and where it links. A site path or `https://`. |
| `FRAME_ANCESTORS` | empty (nobody) | Comma-separated `https://` origins that may show the public pages in a frame, for example a forum that embeds a poll. Any other site is refused, because a framed ballot can be click-jacked. |
| `CORS_ALLOWED_ORIGINS` | empty | Other origins that may call the API with a visitor's session. |
| `PLUGINS_ALLOW_UPLOAD` | off | `1`: a super admin may upload plugins in Site admin. |
| `PLUGINS_SAFE_MODE` | off | `1`: start with every plugin off, when one of them breaks the site. |
| `PLUGIN_UPDATE_INTERVAL_MS` | 12 hours | How often plugins with an update source are checked. `0` turns it off. |

In Docker, a path is a path inside the container. `apps/node/site/` is part of the image, or mount
it (see `docker-compose.override.example.yml`).

Missing files are ignored. A file that fails validation is logged and the built-in default is
used for that part. A version published from Site admin or the API takes precedence. See
[Customizing the landing page](./customizing.md).

## Administration

| Variable | Default | Purpose |
| --- | --- | --- |
| `ADMIN_HANDLE` | `admin` | Handle of the platform administrator seeded on an empty store. See [First launch](./first-launch.md). |
| `SETUP_TOKEN` | empty | **Secret.** `/setup` always asks for a setup token before creating the super admin, and `/register` cannot claim the seeded row. When this is set, type that value. When it is empty, the server prints a one-time token at boot, only on the process log, and invalidates it after the super admin is created. The token is never served over HTTP. |
| `FIRST_RUN_REDIRECT` | `true` (`false` in tests) | Send visitors to `/setup` while no super admin exists, and the super admin until they press Finish. |
| `SUPER_ADMIN_EMAIL` | empty | Contact email of that administrator. Applied on every boot by the active writer. Invalid values refuse to start. |
| `IS_DEMO` | unset (not a demo) | `true` or `1` only on the disposable public demo, which then runs the monthly soft-delete. Omit the variable for a real election. Blank, `false`, `0`, and any other value are not a demo. |
| `POLLS_ENABLED` | empty | `1` turns on token-weighted polls. With `docker-compose.coolify.yml`, `/setup` (Token polls) sets it and the token settings below; see [`POLLS.md`](../POLLS.md). |
| `VOTING_TOKEN_ADDRESS`, `VOTING_TOKEN_START_BLOCK`, `TOKEN_RPC_1`, `TOKEN_RPC_1_2` | empty | The one ERC-20, its deployment block, and one or two Ethereum mainnet archive RPC addresses (the second must agree). **`TOKEN_RPC_*` are secrets** when the provider puts a key in the URL. |
| `POLL_AUTO_TALLY` | on | A closed token poll is tallied by itself once its close block is final on Ethereum. `0` means a tally operator presses Tally. See [POLLS.md](../POLLS.md#tally). |
| `POLL_TALLY_RPC_CONCURRENCY` | `4` | How many token RPC reads the tally runs at once. Lower it if your RPC provider rate-limits you. |

## Secrets

| Variable | Purpose |
| --- | --- |
| `L2_BALLOT_TOKEN` | Shared by `node` and `l2`: the node's bearer token for the operator's ballot API. `./setup.sh` mints one; Compose refuses to start without it. |
| `RECEIPT_PDF_SECRET` | Key material for locked receipt and outcome PDFs. Empty: the Node creates one and keeps it in Postgres (`zkv_secrets`), or in `$DATA_DIR/receipt-pdf.secret` without `DATABASE_URL`. |
| `CREDENTIAL_PROVIDER_SECRET`, `CREDENTIAL_PROVIDER_ID` | Civil-credential connector. Empty secret means manual officer review. |
| `ROLLUP_PRIVATE_KEY`, `OPERATOR_PRIVATE_KEY` | L1 keys of the node (the jurisdiction's clerk) and of the L2 operator. Runtime only. Never in git or an image. Anvil's public test keys are refused off chain 31337. |

## Email (SMTP or AWS SES)

`/setup` (Email) can save these for you and send a test email. A value set here wins. SES is used when both are configured.

| Variable | Purpose |
| --- | --- |
| `SMTP_HOST`, `SMTP_FROM` | Both set (and SES not set): mail goes through this SMTP server, from this address. |
| `SMTP_PORT`, `SMTP_SECURE` | Default 587 with STARTTLS required. 465 (or `SMTP_SECURE=1`) is TLS from the start. The password is never sent over a plain connection. |
| `SMTP_USER`, `SMTP_PASSWORD` | **Secret** password. Leave both empty for a relay that needs no sign-in. |
| `SES_FROM_ADDRESS`, `AWS_REGION` | Both set: every non-dev sign-in completes with a 6-digit email code, and Terms PDFs are mailed. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Leave empty to use the host IAM role. |
| `SES_CONFIGURATION_SET`, `SES_ENDPOINT`, `SES_DRY_RUN` | Optional SES tuning. |
| `REQUIRE_EMAIL_MFA` | Forces MFA in tests. |
| `NOTIFY_DIGEST_MINUTES`, `NOTIFY_EMAIL_PER_MINUTE` | Notification email pacing: at most one message per person per window (default 15 minutes), and a node-wide cap per minute (default 60). The rest waits for the next minute. |

## Alerts

| Variable | Purpose |
| --- | --- |
| `ALERT_WEBHOOK_URL` | Optional. Each new, escalated or resolved operator alert is sent here as a JSON POST. Empty: the super admin can set one on `/admin` instead. See [OPERATOR.md](../OPERATOR.md#notifications-and-operator-alerts). |
| `ALERT_WEBHOOK_SECRET` | Optional. Signs each POST: header `x-zk-voting-signature: sha256=<HMAC of the body>`. |
| `NOTIFY_SCAN_SECONDS` | How often the node checks health, election and poll times, and sends due notification email. Default 60. |

## Chain

| Variable | Default | Purpose |
| --- | --- | --- |
| `CHAIN_ID` | `27427` | The node's own chain id (poll signatures, wallets). Set = fixed by the environment; `/setup` shows it read-only. Empty = the super admin picks it on `/setup`. The environment always wins. Not a positive integer refuses to start. Restart after changing it. |
| `ENTROPY_CEREMONY_URL` | empty | Public entropy ceremony origin (`https://host`, or `http://localhost:…`; a bare host means https). Set = `/setup` step 3 is read-only. Not a valid URL refuses to start. See [`zk-entropy/ceremony`](../../../zk-entropy/ceremony/README.md). |
| `ZK_ENTROPY` | empty | **Secret.** A `zke1:` entropy string (closed ceremony output or local). Set = wins over the value saved on `/setup` step 4. A bad checksum refuses to start (the value is never logged). See [`ceremony-web.md`](../ceremony-web.md). |

## Rollup (civic votes)

Civic votes settle on ZkVotingRollup, one L1 contract shared by every jurisdiction
([design](../../../smart-contracts/docs/ROLLUP.md)). Polls stay on the node and need none of this.

| Variable | Default | Purpose |
| --- | --- | --- |
| `COMPOSE_PROFILES` | `local-l1` | Runs the local chain (`l1`, Anvil on 31337) and the one-shot `l1-deploy`. Remove it to use a public chain. |
| `L1_RPC` | `http://l1:8545` | Ethereum RPC for the node and the operator. |
| `L1_RPC_AUTH_TOKEN` | empty | Optional bearer token for an L1 JSON-RPC endpoint that requires auth. When set, L1 calls send `Authorization: Bearer <token>`. Empty sends no Authorization header. Never log this value. |
| `L1_CHAIN_ID` | empty | Expected L1 chain id; the node refuses an RPC on another chain. Empty = from the deployment file, else the RPC. |
| `ROLLUP_ADDRESS` | empty | The ZkVotingRollup address. Empty = from `ROLLUP_DEPLOYMENT_FILE`. |
| `ROLLUP_DEPLOYMENT_FILE` | `/deployments/local.json` | Deployment record written by `l1-deploy` (or `scripts/deploy.sh`): address, chain, jurisdiction. |
| `ROLLUP_JURISDICTION_ID` | empty | Your jurisdiction (bytes32) on the rollup. Empty = from the deployment file. |
| `ROLLUP_PRIVATE_KEY` | Anvil key 2 | **Secret.** The node account, your jurisdiction's clerk on L1: publishes, closes and finalizes civic votes. Needs a little ETH; voters never pay. |
| `ROLLUP_TICK_SECONDS` | `15` | How often the node syncs rolls, closes after the cutoff and finalizes. |
| `ROLLUP_DEPLOY_BLOCK` | empty (0) | First L1 block of the deployment; where the outcomes monitor's L1 audit starts reading events. Set it on a public chain: many RPCs refuse a log query from block 0. |
| `L2_URL` | `http://l2:8546` | Where the node reaches the operator. |
| `OPERATOR_PRIVATE_KEY` | Anvil key 1 | **Secret.** The L2 operator, registered with `setOperator`; pays L1 gas for batches. |
| `L2_BATCH_SECONDS` | `10` | How often the operator checks for work. |
| `L2_ALLOW_DEGRADED` | empty (off) | `1`: if the rollup is not usable at startup (genesis missing, rollup address or operator key missing or unusable, L1 chain id check failed, or no batch prover), the operator stays up. `/health` is HTTP 200 with `status: "degraded"` and a short `reason`, and init is retried. It does not batch or submit to L1 until init succeeds. Empty or `false` (the default) keeps the fail-fast exit, so a misconfigured operator does not look healthy. Set this when the stack should stay up while L1 is still coming online. The node stays up either way and shows the same status on its own `/health` (`l2.status`) and in diagnostics. |
| `L2_BATCH_MAX_WAIT_SECONDS` | 0 on chain 31337, 600 elsewhere | How long ballots may wait for a fuller batch. Each batch costs L1 gas; a full batch (256 ballots), a waiting roll change or close, or an approaching cutoff seals at once. |
| `L2_RPC_PORT`, `L2_RPC_BIND` | `8546`, `127.0.0.1` | Host port and interface for the operator. Its reads (`/v1/status`, `/v1/batches`) are public; the ballot API needs `L2_BALLOT_TOKEN`. |
| `L1_RPC_PORT` | `8545` | Host loopback port of the local chain. |
| `ZK_VOTING_ALLOW_MOCK_PROOFS` | `1` on the local stack | Chain 31337 only: the operator accepts ballots without a zero-knowledge eligibility proof (the node's vote pass still gates them). Refused on any other chain. |
| `L2_STANDBY_WHEN_UNCONFIGURED` | empty | `true`, and only when `L2_ALLOW_DEGRADED` is off: if the rollup is not usable yet (unset, no genesis on L1, L1 unreachable, or no batch prover for the chain), the operator stays up in standby instead of exiting. `/health` answers 200 with `"status":"standby"` and a `reason`; every other route answers 503, so ballots are refused and nothing is sent to L1. It does not retry. Safety refusals still exit. Restart `l2` after configuring the rollup. |
| `ROLLUP_VERSION` | empty | `1` (ZkVotingRollup) or `2` (ZkVotingRollupV2). Empty = the deployment file's `rollupVersion`, else the public network's, else `1`. Against a v2 rollup the operator settles with real proofs, elections are run with the desk tool, and the node keeps its own civic votes off ([L2](../L2.md#the-v2-rollup-zkvotingrollupv2)). |
| `ROLLUP_L2_ID` | empty | v2: which L2 of the contract is yours. Empty = the deployment file's `l2Id`. |
| `L2_PROVER` | `none` | Build argument. `build` puts the v2 prover and tools into the `l2` image; takes about ten minutes. |
| `L2_MEM_LIMIT`, `L2_CPUS` | `2g`, `1.0` | Limits of the `l2` container. Proving v2 batches needs about `12g` and as many processors as there are. |
| `L1_CONFIRMATIONS` | 0 on chain 31337, 5 elsewhere | v2: how many blocks deep a request must be on L1 before it counts. |
| `L2_BATCH_BALLOTS` | `5100` | v2: ballots in one batch at most (up to 15000 fit into one transaction). |
| `L2_BATCH_LEAST_BALLOTS` | 1 on chain 31337, 5 elsewhere | v2: so many ballots of an election go into a batch together, except its last ones, so that no encrypted sum on L1 is one person's ballot. |
| `ZKV_PROVER_WORKERS` | empty | v2: commands that start provers, separated by `;`, to prove on several machines. Empty = one in the `l2` container. |
| `ZK_VOTING_NETWORKS_FILE` | empty | Node only. A JSON file merged over the shipped public-network list by `id`, to offer a network on `/setup` that your own deployment serves (for example ZkVotingRollupV2 on Sepolia) without editing `networks.json`. |

## Polls and disclosure

| Variable | Default | Purpose |
| --- | --- | --- |
| `DISCLOSURE_INTERVAL_SECONDS` | `3600` | Hour length for public poll-ballot disclosure. `0` publishes immediately (demo only). |
| `DISCLOSURE_DELAY_SECONDS` | `1800` | Extra wait after the hour closes. Votes from 08:00–08:59 publish at 09:30. `0` publishes at the hour boundary (demo only). |
| `DISCLOSURE_MIN_BLOCK_VOTES` | `10` | Do not publish a disclosure block smaller than this. Short hours merge forward. |
| `RESULTS_MIN_VOTES` | `100` | Poll per-choice counts wait until this many voters have cast, or until `cutoffTime`. `0` leaves them open (demo only). |
| `TALLY_CHALLENGE_SECONDS` | `86400` | Wait after a poll's cutoff before its tally. Production minimum is 1 hour. |
| `ALLOW_REVOTE` | off | `1`: a voter may replace a poll ballot until the poll closes, from the browser that cast it. Only the last one counts. |
| `POLL_MAX_OPTIONS` | `32` | Options a token poll may have. |
| `POLL_PROPOSAL_MAX_ACTIVE`, `POLL_PROPOSAL_MAX_TOTAL` | `3`, `50` | Upcoming or open polls one token holder, and all holders together, may have when `POLL_PROPOSERS` lets holders propose. |

In a small group, early or finely sliced results can show who voted how. Keep the defaults, or raise
them, for anything but a demo.

Civic votes have no interim disclosure: only the final sum is ever decrypted, on L1.

## Feedback form

| Variable | Default |
| --- | --- |
| `FEEDBACK_RATE_WINDOW_SECONDS` | `3600` |
| `FEEDBACK_MIN_SUBMIT_MS` | `3000` |
| `FEEDBACK_MAX_BODY_BYTES` | `16384` |

## Trusted-setup ceremony

Only used if you run a Groth16 ceremony. See [Groth16 ceremony](./ceremony.md).

| Variable | Default | Purpose |
| --- | --- | --- |
| `CEREMONY_DIR` | `$DATA_DIR/ceremonies` | Every zkey, transcript, and export for each ceremony. |
| `CEREMONY_INPUT_DIR` | `$DATA_DIR/ceremony-inputs` | `.r1cs` and `.ptau` files the coordinator can pick. |
| `CEREMONY_MAX_ZKEY_MB` | `1024` | Largest contribution upload. |
| `CEREMONY_MAX_INPUT_MB` | `2048` | Largest input uploaded through the coordinator page. |
| `CEREMONY_ETH_RPC_URL` | unset | Ethereum **mainnet** JSON-RPC URL(s) for the beacon block hash, comma-separated (all must agree). `https://` only, except `http://localhost`. Read-only. Unset: beacon commit and finalize fail closed. Secret: often holds an API key; never logged. |
| `CEREMONY_BEACON_MIN_BLOCKS_AHEAD` | `32` | The committed beacon block must be at least this many blocks past the head at commit time. |

## Tailscale sidecar

Only used by `docker-compose.tailscale.yml`. See [Tailscale sidecar](./tailscale.md).

| Variable | Default | Purpose |
| --- | --- | --- |
| `TS_AUTHKEY` | required | Tailscale auth key. |
| `TS_HOSTNAME` | `zk-voting` | Tailnet machine name. |
| `TS_FUNNEL` | `false` | `true` publishes the site to the internet with Funnel. |

## Development only

`ALLOW_DEV_LOGIN`, `ALLOW_SMART_CARD_MOCK`, `ALLOW_CIVIC_ID_MOCK` enable mock sign-in paths for local testing. Dev login is always off when `NODE_ENV=production`, which the Compose files set.
