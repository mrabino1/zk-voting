# Configuration reference

**NOT FOR PROFIT** — civic public good. Not a commercial product.

**You need none of this to run a site.** `./setup.sh`, or Coolify, makes the passwords, `/setup`
asks for what a new site needs, and everything else is under **Site admin**:

| Page | What is there |
| --- | --- |
| Overview | What is still to do, and whether something needs attention |
| Settings | Every setting in [the list below](#settings), with a search |
| Name, colours, menu; Landing page; Custom CSS & HTML | How the site looks ([Customizing](./customizing.md)) |
| Who runs this site | Contact address, source code, links |
| Civic votes: network | Practice chain or a public Ethereum network, and this site's own L2 there |
| Token polls: token | The ERC-20 whose holders vote |
| Mail service | SMTP or Amazon SES, with a test email |

What is chosen there is saved in the site's database and on its `install` volume. An update of the
software does not change it, and it is part of the [backup](./backups.md).

This page is for whoever would rather keep a setting with the server, and for what only the server
can know (its address, its database). Such a setting is an environment variable: a line in
`voting_node/.env` for Docker Compose, or an entry under Environment Variables in Coolify. It is
read when the site starts. Never commit `.env`, and never build secrets into an image.

> A variable reaches a container only if the Compose file lists it under that service's
> `environment:`. A line in `.env` for a variable that is not listed there does nothing.

## Which value counts

1. The environment variable, if somebody has set one. The browser shows it as fixed.
2. What the hosting platform says (the domain in Coolify), and what was chosen in the browser.
3. The default.

A variable that only repeats the default does not fix anything, so an old example file does not stand
in the way.

What the site looks like and says about itself is the other way round:

| Setting | Highest first |
| --- | --- |
| Product name | `CLIENT_BRAND_NAME` (only with `VOTE_FQDN`), layout file, Site admin, `BRAND_*` |
| Header logo | layout file, Site admin, `CLIENT_LOGO_URL` |
| Menu, colours, widgets | plugin, `layout.override.mjs`, `layout.json`, Site admin |
| Home page, custom CSS, header and footer HTML | Site admin, your fork's `site/` files |
| Contact, source, project and forum links | Site admin, `SITE_*` |

## Settings

Everything here is under Site admin > Settings as well.

<!-- settings: written by apps/node/scripts/settings-guide.mjs -->

### Language

| Setting | Variable | Default | Values | What it does |
| --- | --- | --- | --- | --- |
| Language of the site | `DEFAULT_LANGUAGE` | English | `en`, `es`, `zh`, `fil`, `vi`, `ar`, `fr`, `ko`, `pt`, `hi` | For everybody who has not chosen another one, and for emails to people whose language is not known. |
| Languages to choose from | `LANGUAGES` | all | `en`, `es`, `zh`, `fil`, `vi`, `ar`, `fr`, `ko`, `pt`, `hi`, with commas | Only one: there is no choice, and no menu for it. None marked: all of them. |

### What people see while a poll runs

| Setting | Variable | Default | Values | What it does |
| --- | --- | --- | --- | --- |
| Votes before a poll shows how it stands | `RESULTS_MIN_VOTES` | 100 | 0 to 1000000 | The count for each answer stays hidden until so many people have voted, or the poll ends. 0 shows it from the first vote. With few votes a count can give away how somebody voted. Civic votes never show it before the end. Stays as it is while people vote. |
| New votes become public in steps of | `DISCLOSURE_INTERVAL_SECONDS` | 1 hour | 0 to 86400 seconds | Somebody who sees a person vote and then looks at the public list must not find that vote there. Short steps make that easier. 0 publishes every vote at once. Stays as it is while people vote. |
| And after a further wait of | `DISCLOSURE_DELAY_SECONDS` | 30 minutes | 0 to 86400 seconds | So long after each step its votes become public. Token polls do not wait. Stays as it is while people vote. |
| Fewest votes that become public together | `DISCLOSURE_MIN_BLOCK_VOTES` | 10 | 0 to 100000 | A step with fewer votes waits for the next one. A group of one would show how that person voted. Stays as it is while people vote. |

### Votes and polls

| Setting | Variable | Default | Values | What it does |
| --- | --- | --- | --- | --- |
| Registration for a civic vote closes before its start by | `ROLL_CLOSES_BEFORE_SECONDS` | 1 hour | 60 to 2592000 seconds | The list of voters has to be on Ethereum before the vote starts. On the practice chain two minutes are enough, and that is the default there. Votes whose questions are fixed already keep the time that they have. |
| In polls, people may change their vote until the end | `ALLOW_REVOTE` | no | `1` or `0` | The last one counts. Token polls have a switch of their own for each poll. In a civic vote nobody can vote again. Stays as it is while people vote. |
| Time for objections before a poll is counted | `TALLY_CHALLENGE_SECONDS` | 1 day | 3600 to 2592000 seconds | From the end of a poll until its result is made. Stays as it is while people vote. |

### Token polls

| Setting | Variable | Default | Values | What it does |
| --- | --- | --- | --- | --- |
| Who may start a token poll | `POLL_PROPOSERS` | Only whoever runs this site | `super_admin`, `holders`, `both` | Holders sign their proposal with their wallet. Whoever runs the site can cancel a poll of a holder, and has to give a public reason. |
| Tokens that a holder needs to propose | `POLL_PROPOSAL_THRESHOLD` | 1% | `0.01%` to `100%`, or smallest units | A share of all tokens, such as 1%, or a number of the smallest units (1 token with 18 decimals is 1000000000000000000). |
| What counts towards that | `POLL_PROPOSAL_WEIGHT` | The tokens that somebody holds | `balance`, `votes` |  |
| A holder’s poll starts at the earliest after | `POLL_PROPOSAL_MIN_DELAY_SECONDS` | 1 hour | 0 to 2592000 seconds | Time for others to hear of it. |
| Shortest poll that a holder may propose | `POLL_PROPOSAL_MIN_DURATION_SECONDS` | 1 day | 60 to 31536000 seconds |  |
| Longest poll that a holder may propose | `POLL_PROPOSAL_MAX_DURATION_SECONDS` | 30 days | 60 to 31536000 seconds |  |
| Polls of one holder at the same time | `POLL_PROPOSAL_MAX_ACTIVE` | 3 | 1 to 1000 | Waiting and running ones. |
| Polls of all holders at the same time | `POLL_PROPOSAL_MAX_TOTAL` | 50 | 1 to 10000 | Tokens can move on to another wallet, so one holder alone could otherwise start any number. |
| Most answers to a question in a token poll | `POLL_MAX_OPTIONS` | 32 | 2 to 200 |  |
| Count token polls by themselves when they end | `POLL_AUTO_TALLY` | yes | `1` or `0` | Off: somebody presses a button for each. |

### Signing in

| Setting | Variable | Default | Values | What it does |
| --- | --- | --- | --- | --- |
| Ways to sign in | `SIGN_IN_METHODS` | all | `passkey`, `email`, `wallet`, `document`, `card`, with commas | What people can register and sign in with. Passkeys always work. Taking a way away keeps out everybody who has no other. None marked: all of them. Super admin only, shortly after signing in. |
| Signing in also takes a code from an email | `REQUIRE_EMAIL_MFA` | Yes, as soon as this site can send email | empty, `1`, `0` | It protects accounts whose sign-in method somebody else has got hold of. “Yes” without a working mail service locks everybody out, you too. Super admin only, shortly after signing in. |

### Email

| Setting | Variable | Default | Values | What it does |
| --- | --- | --- | --- | --- |
| Minutes between two notices to the same person | `NOTIFY_DIGEST_MINUTES` | 15 | 0 to 1440 | What happens in between comes in one message. Codes and receipts go out at once. |
| Most notices sent in a minute | `NOTIFY_EMAIL_PER_MINUTE` | 60 | 1 to 10000 | Your mail service has a limit of its own; stay below it. |

### Contact form

| Setting | Variable | Default | Values | What it does |
| --- | --- | --- | --- | --- |
| One message from the same internet address in | `FEEDBACK_RATE_WINDOW_SECONDS` | 1 hour | 3600 to 2592000 seconds | Against floods of messages through the contact form. |
| Refuse messages that are written faster than this | `FEEDBACK_MIN_SUBMIT_MS` | 3 seconds | 0 to 60000 milliseconds | Programs fill in a form at once, people do not. |
| Longest message, in bytes | `FEEDBACK_MAX_BODY_BYTES` | 16,384 | 1024 to 262144 |  |

### Security

| Setting | Variable | Default | Values | What it does |
| --- | --- | --- | --- | --- |
| Look for newer versions of this software | `LOOK_FOR_UPDATES` | yes | `1` or `0` | At most once a day, when an administrator opens Site admin, the site asks GitHub how many changes there are after its own version. GitHub sees the address of this server, and nothing about your site or its votes. |
| Other sites that may show these pages inside their own | `FRAME_ANCESTORS` | none | https addresses, with commas | Addresses such as https://www.example.org, one per line. Each of them could lay something over a ballot, so name only sites that you run yourself. Stays as it is while people vote. Super admin only, shortly after signing in. |
| Other sites that may act for somebody who is signed in here | `CORS_ALLOWED_ORIGINS` | none | https addresses, with commas | For a front end of your own on another address. A page there can do everything that its visitor may do here. Super admin only, shortly after signing in. |
| Look for updates of plugins every | `PLUGIN_UPDATE_INTERVAL_MS` | 12 hours | 0 to 604800000 milliseconds | 0: never. |

<!-- /settings -->

In a small group, early or finely sliced results can show who voted how. Keep the defaults, or raise
them, for anything but a demo. Civic votes have no such steps: only their total is ever opened.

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
| `L1_RPC`, `L1_CHAIN_ID`, `ROLLUP_ADDRESS`, `ROLLUP_DEPLOYMENT_FILE`, `ROLLUP_VERSION`, `ROLLUP_L2_ID`, `ROLLUP_DEPLOY_BLOCK`, `ROLLUP_PRIVATE_KEY`, `OPERATOR_PRIVATE_KEY`, `L1_BROWSER_RPCS`, `L2_RELAY_URL` | `$INSTALL_DIR/voting.json` and the key files next to it | Chosen under "Civic votes: network". Practice chain: the chain in this installation and its public test accounts, which are refused on any other chain. Public network: the contract from [`networks.json`](../../packages/chain-client/networks.json), or one that this site has put on a test network, and keys made on the server. |
| `POLLS_ENABLED`, `VOTING_TOKEN_ADDRESS`, `VOTING_TOKEN_CHAIN_ID`, `VOTING_TOKEN_START_BLOCK`, `TOKEN_RPC_1`, `TOKEN_RPC_1_2` | `$INSTALL_DIR/polls.json` | Chosen under "Token polls: token", after live checks of the token and the RPC. Node only. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, or `SES_FROM_ADDRESS`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | `$INSTALL_DIR/mail.json` | Chosen under "Mail service". Holds the password (mode 600); never sent back to the browser. Node only. |

| Variable | Default | Purpose |
| --- | --- | --- |
| `INSTALL_DIR` | `/install` in the Compose files | A folder that the node and the l2 container share (mode 700). It holds the token between them, the choices about civic votes, token polls and email, and the keys that were made here. Empty (`npm start`): those choices cannot be saved in the browser. **Back it up**: it holds this site's Ethereum keys. |
| `POSTGRES_HOST`, `POSTGRES_PORT` | `db`, `5432` | Only used to build `DATABASE_URL` when it is empty. |
| `RESTART_ON_SETUP` | `1` in the Compose files | The node starts itself anew when one of those choices is saved; the container's restart policy brings it back within seconds. Leave it empty where nothing restarts the process (`npm start`). |
| `OPERATOR_PRIVATE_KEY_SET` | set by the Compose files | Tells the node that `OPERATOR_PRIVATE_KEY` is set for l2 (never the key), so `/setup` leaves the rollup settings alone. |

## Host and URLs

| Variable | Default | Purpose |
| --- | --- | --- |
| `ZK_VOTING_PORT`, `ZK_VOTING_BIND` | `3000`, all addresses (`./setup.sh`: `127.0.0.1`) | Port of the site on this machine, and from where it can be reached. Behind a proxy on the same machine, `127.0.0.1` keeps others from going round it. |
| `COMPOSE_PROFILES` | empty | `https`: this installation gets a certificate for `VOTE_FQDN` by itself (Caddy, ports 80 and 443). |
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
project's inbox or advertise upstream's services. Set them under Site admin > Who runs this site; a value
saved there wins over the variable.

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
| `POSTGRES_USER`, `POSTGRES_DB` | `zkvote` | Role and database in the Postgres that comes with it. |
| `POSTGRES_PASSWORD` | `./setup.sh` makes one | **Secret.** Its password. The database keeps the one that it was started with first. |
| `DATABASE_URL` | from the three above | **Secret.** Another Postgres: `postgres://USER:PASSWORD@HOST:5432/DB`. When set, Node app state (accounts and passkeys, sessions, elections, registrations, ballots, receipts, ceremonies metadata, site settings, plugin state, the explorer chain, the receipt PDF secret) lives in Postgres. Tables are created on boot (`zkv_*`, idempotent migrations). Empty, outside Compose: JSON files in `DATA_DIR`. The active backend is logged at startup and shown in `/health` as `db`. |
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
| `BRAND_NAME`, `BRAND_SHORT_NAME`, `BRAND_TAGLINE` | `ZK-Voting` | Name until someone sets one on `/setup` or in Site admin > Layout & branding. |
| `CLIENT_BRAND_NAME`, `CLIENT_BRAND_SUBTITLE` | empty | With `VOTE_FQDN` set: the name and the line under it, above what Site admin saves. |
| `CLIENT_LOGO_URL`, `CLIENT_BRAND_URL` | empty | With `VOTE_FQDN` set: the header mark, and where it links. A site path or `https://`. |
| `PLUGINS_ALLOW_UPLOAD` | off | `1`: a super admin may upload plugins in Site admin. |
| `PLUGINS_SAFE_MODE` | off | `1`: start with every plugin off, when one of them breaks the site. |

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
| `POLLS_ENABLED` | empty | `1` turns on token-weighted polls. Site admin > Token polls sets it and the token settings below; see [`POLLS.md`](../POLLS.md). |
| `VOTING_TOKEN_ADDRESS`, `VOTING_TOKEN_START_BLOCK`, `TOKEN_RPC_1`, `TOKEN_RPC_1_2` | empty | The one ERC-20, its deployment block, and one or two Ethereum mainnet archive RPC addresses (the second must agree). **`TOKEN_RPC_*` are secrets** when the provider puts a key in the URL. |
| `POLL_TALLY_RPC_CONCURRENCY` | `4` | How many token RPC reads the tally runs at once. Lower it if your RPC provider rate-limits you. |

## Secrets

| Variable | Purpose |
| --- | --- |
| `L2_BALLOT_TOKEN` | Shared by `node` and `l2`, for votes on the first rollup. Empty: they make one on the `install` volume. |
| `RECEIPT_PDF_SECRET` | Key material for locked receipt and outcome PDFs. Empty: the Node creates one and keeps it in Postgres (`zkv_secrets`), or in `$DATA_DIR/receipt-pdf.secret` without `DATABASE_URL`. |
| `CREDENTIAL_PROVIDER_SECRET`, `CREDENTIAL_PROVIDER_ID` | Civil-credential connector. Empty secret means manual officer review. |
| `ROLLUP_PRIVATE_KEY`, `OPERATOR_PRIVATE_KEY` | Ethereum keys of the site's account and of the L2 operator. Empty: made on the server when a public network is chosen. Never in git or an image. The practice chain's public test keys are refused on any other. |

## Email (SMTP or AWS SES)

Site admin > Mail service saves these for you and sends a test email. A value set here wins. SES is used when both are configured.

| Variable | Purpose |
| --- | --- |
| `SMTP_HOST`, `SMTP_FROM` | Both set (and SES not set): mail goes through this SMTP server, from this address. |
| `SMTP_PORT`, `SMTP_SECURE` | Default 587 with STARTTLS required. 465 (or `SMTP_SECURE=1`) is TLS from the start. The password is never sent over a plain connection. |
| `SMTP_USER`, `SMTP_PASSWORD` | **Secret** password. Leave both empty for a relay that needs no sign-in. |
| `SES_FROM_ADDRESS`, `AWS_REGION` | Both set: every non-dev sign-in completes with a 6-digit email code, and Terms PDFs are mailed. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Leave empty to use the host IAM role. |
| `SES_CONFIGURATION_SET`, `SES_ENDPOINT`, `SES_DRY_RUN` | Optional SES tuning. |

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

## Civic votes

Civic votes are on ZkVotingRollupV2, one contract on Ethereum in which every site has an L2 of its
own ([how it works](../L2.md)). Site admin > "Civic votes: network" sets all of this. If one of the
first eight is set in the environment, that page shows them and leaves them alone.

| Variable | Default | Purpose |
| --- | --- | --- |
| `L1_RPC` | as chosen | Ethereum RPC for the node and the operator. |
| `L1_CHAIN_ID` | as chosen | Its chain id; an RPC on another chain is refused. |
| `ROLLUP_ADDRESS` | as chosen | The contract. |
| `ROLLUP_VERSION` | as chosen | `2`, or `1` for the first contract (test chains only). |
| `ROLLUP_L2_ID` | as chosen | Which L2 of the contract is this site's. |
| `ROLLUP_DEPLOY_BLOCK` | as chosen | The contract's first block; nothing before it is read. |
| `ROLLUP_PRIVATE_KEY` | made on the server | **Secret.** The site's account. It puts elections and rolls on Ethereum, and keeps the operator's account filled. |
| `OPERATOR_PRIVATE_KEY` | made on the server | **Secret.** The operator's account, which pays for batches. |
| `ROLLUP_DEPLOYMENT_FILE` | written by the site | A record with address, chain and L2, instead of the variables above. |
| `L1_RPC_AUTH_TOKEN` | empty | **Secret.** Sent to the RPC as `Authorization: Bearer <token>`. |
| `L1_BROWSER_RPCS` | from the network list | Ethereum servers that voters' browsers ask whether a vote is real; public ones, best of different organisations. |
| `L2_RELAY_URL` | empty | A relay that somebody else runs. It passes closed ballots on, so this site never sees from where one came. |
| `ZK_VOTING_NETWORKS_FILE` | empty | Node only. A JSON file merged by `id` over [`networks.json`](../../packages/chain-client/networks.json), to offer a network or a contract of your own. |
| `ROLLUP_V1_DEPLOYMENT_FILE`, `ROLLUP_V1_L1_RPC` | found by itself | The first contract, for votes that are still on it. |
| `ROLLUP_JURISDICTION_ID` | from its record | First contract only. |
| `ROLLUP_TICK_SECONDS` | `15` | How often the node looks after rolls, creations and results. |

The operator (container `l2`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `L2_PROVER` | `build` | Build argument. `none` leaves out the program that proves the count: enough for polls only. |
| `L2_PROVER_CPU` | `native` | Build argument. An image that runs on another machine than the one that builds it needs `x86-64-v3` (processors since about 2015) or `x86-64`. |
| `L2_MEM_LIMIT`, `L2_CPUS` | `0` (no limit) | Limits of the container. Proofs take about 12 GB of memory and every processor there is; the site comes first where both want them. |
| `ZKV_PROVER_WORKERS` | empty | Commands that start provers, separated by `;`, to prove on several machines. |
| `L2_BATCH_SECONDS` | `10` | How often it looks for work. |
| `L2_BATCH_MAX_WAIT_SECONDS` | empty, practice chain 0 | How long ballots wait for a fuller batch. Empty: about twelve batches while a vote is open, and fewer when the ETH would not last to the result ([more](../L2.md#when-batches-are-made)). Each batch costs about 13 million gas, however full. |
| `L2_BATCH_BALLOTS` | `5100` | Ballots in one batch at most. |
| `L2_BATCH_LEAST_BALLOTS` | 5, practice chain 1 | So many ballots of an election go into a batch together, so that no sum on Ethereum is one person's ballot. |
| `L1_CONFIRMATIONS` | 5, practice chain 0 | How many blocks deep a request must be before it counts. |
| `L2_STANDBY_WHEN_UNCONFIGURED` | `true` in the Compose files | Without a network it waits (`/health` says `standby`) and tries again every minute, instead of stopping. |
| `L2_ALLOW_DEGRADED` | empty | `1`: it stays up whatever is wrong; `/health` says `degraded` and why. |
| `L2_URL` | `http://l2:8546` | Where the node finds it. |
| `ZK_VOTING_ALLOW_MOCK_PROOFS` | empty | First contract on the practice chain only. |

## Tailscale sidecar

Only used by `docker-compose.tailscale.yml`. See [Tailscale sidecar](./tailscale.md).

| Variable | Default | Purpose |
| --- | --- | --- |
| `TS_AUTHKEY` | required | Tailscale auth key. |
| `TS_HOSTNAME` | `zk-voting` | Tailnet machine name. |
| `TS_FUNNEL` | `false` | `true` publishes the site to the internet with Funnel. |

## Development only

`ALLOW_DEV_LOGIN`, `ALLOW_SMART_CARD_MOCK`, `ALLOW_CIVIC_ID_MOCK` enable mock sign-in paths for local testing. Dev login is always off when `NODE_ENV=production`, which the Compose files set.

## Retired

These belong to the Groth16 ceremony, which made keys for the project's first circuits. It was retired in December 2026
([what it was](./ceremony.md)). Nothing else reads them, and a new site leaves them all out. The Compose files do not hand them to
the container; an old site that needs one adds it in a `docker-compose.override.yml`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `CEREMONY_ALLOW_NEW` | empty | `1`: the node takes a new ceremony. For the project's own tests. |
| `CEREMONY_DIR` | `$DATA_DIR/ceremonies` | The keys, transcript and exports of each ceremony. |
| `CEREMONY_INPUT_DIR` | `$DATA_DIR/ceremony-inputs` | The `.r1cs` and `.ptau` files a ceremony was made from. |
| `CEREMONY_MAX_ZKEY_MB`, `CEREMONY_MAX_INPUT_MB` | `1024`, `2048` | In MB: the largest contribution and the largest input that can be uploaded. |
| `CEREMONY_ETH_RPC_URL` | empty | **Secret** if it holds an API key. Ethereum **mainnet** RPC addresses for the hash of the beacon's block, with commas (all must agree). `https://` only, except `http://localhost`. Empty: no beacon and no finalizing. |
| `CEREMONY_BEACON_MIN_BLOCKS_AHEAD` | `32` | So many blocks at least must lie between the head and the beacon's block. |
| `ENTROPY_CEREMONY_URL` | empty | The address of a public entropy ceremony. What is no valid address refuses to start. |
| `ZK_ENTROPY` | empty | **Secret.** A `zke1:` entropy string, offered to the super admin on the ceremony's page. A wrong checksum refuses to start; the value is never logged. |
