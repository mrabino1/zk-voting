# Operator guide

**NOT FOR PROFIT** — civic public good. Not a commercial product. See [`/NOT_FOR_PROFIT.md`](./NOT_FOR_PROFIT.md).

Running a site day by day: votes, guardians, the L2, money, alerts, logs and keys. How to install, update and back up one: [`self-hosting/`](./self-hosting/README.md).

This software may be run **at cost** by a government, county clerk, union, cooperative, or volunteer. It must not be sold as SaaS, wrapped in a token, or used to skim voter or jurisdiction funds. Voters never pay. Cost ranges: [`voting_cost_estimate.md`](./voting_cost_estimate.md).

**Nobody outside this project has audited it yet.** Civic votes run on the practice chain that comes with every installation, or on a test network. Hold nothing binding with it before that.

---

## What you are operating

1. **`apps/node`** — the site: pages for voters, guardians and the office, the HTTP API, the count of polls, and everything that prepares a civic vote and puts it on Ethereum (L1). Its state is in Postgres (or JSON without `DATABASE_URL`).
2. **`l2/rollup`** — the operator of the site's own L2: takes the ballots of civic votes, puts them into batches, and brings those to L1 with proofs. The prover (`prover`, Rust) is in the same container; [other machines](./self-hosting/prover.md) can help.
3. **`../smart-contracts/`** — `ZkVotingRollupV2`, one contract on each network for everybody's L2s ([design](../../docs/proposals/ROLLUP-V2.md)). Votes from before December 2026 are on the first one, `ZkVotingRollup`, until they are counted.
4. **`circuits/`** — The project's first circuits (Circom, Groth16). Retired: nothing that is counted uses them.

A civic vote's record is on L1. If the site is gone, what is there stays, and others can bring the vote to its end ([When something goes wrong](./L2.md#when-something-goes-wrong)).

| Where | What for |
| --- | --- |
| **Office** (`/office`) | Votes and polls: make one, invite guardians, admit people, see what comes next. In the reader's language |
| **Site admin** (`/site-admin`) | The site: what is still to do, settings, name and looks, texts, emails, mail service, network and proofs for civic votes, people and roles, Terms, plugins, backup, audit log |
| **Back office** (`/back-office`) | Every other tool: all options of a ballot, lists of who may vote, identity documents, polls with guardians, votes on the first contract, notifications |
| **Platform admin** (`/admin`) | Bodies (jurisdictions) and their officers, token polls, operator alerts, the layout of official outcome PDFs |

---

## The site's address (`VOTE_FQDN`)

A jurisdiction that runs this repo publishes the site on a **subdomain it controls**, for example `vote.example.org`. Voters open it, passkeys are bound to it, and official links use it. Choose it before anybody registers: with another one, everybody has to register again.

`./setup.sh` asks for the name and writes `VOTE_FQDN`. Create a DNS `A`, `AAAA`, or `CNAME` for it that points at this host. HTTPS comes with the installation (Caddy, ports 80 and 443), or from your own proxy (`--own-proxy`). On Coolify the name is the domain of the service `node`. Empty: only on this computer (`RP_ID` stays `localhost`).

| Derived setting | When `VOTE_FQDN` is set |
| --- | --- |
| `RP_ID` | Becomes the FQDN. The template value `localhost` does not override it. Set `RP_ID` to another public hostname only when the relying party must be a parent of the subdomain. |
| `WEBAUTHN_ORIGINS` | `https://<VOTE_FQDN>` is always accepted, including when the env list is still the localhost default. |
| `PUBLIC_BASE_URL` | Defaults to `https://<VOTE_FQDN>` when empty (official-outcome QR codes, links in emails). |

```bash
curl -fsS http://127.0.0.1:3000/health       # "voteFqdn": "vote.example.org"
curl -fsS http://127.0.0.1:3000/api/config   # "vote": { "fqdn": "vote.example.org", "origin": "https://vote.example.org", ... }
```

The value is a bare hostname. `https://vote.example.org`, a port, or a path is rejected at startup.

`RP_ID`, when it is a public parent of the request host (the host equals it or ends with `.<RP_ID>`), stays the relying party for that host. Otherwise the request hostname is the RP ID, so a rotating test host does not share passkeys with the production name. `WEBAUTHN_HOST_SUFFIXES` is an optional comma-separated list of parent domains. A request is allowed when its host is `VOTE_FQDN`, its origin is already in `WEBAUTHN_ORIGINS`, `RP_ID` is a suffix of the host, or the host matches one of those suffixes. Any other `Host` keeps the configured RP ID and origins. The ceremony stores that RP ID and origin list and verifies the attestation against the stored values.

## The first administrator

`/setup` always requires a setup code before it creates the super admin. The code is never included in an HTTP response.

- `./setup.sh` makes one, writes it into `voting_node/.env` (`SETUP_TOKEN`), and prints it as part of the link to `/setup`. Whoever opens that link first gets the site. On Coolify it is `SERVICE_PASSWORD_SETUP`. It stays valid until a super admin exists, so a failed attempt can be retried.
- When `SETUP_TOKEN` is unset, the process mints a one-time code at boot and prints it only on the process log. Restarting before the super admin is created replaces it. A successful claim invalidates it.

The seeded super admin handle cannot be claimed through `/register`. Dev sign-in stays off in production.

### Platform super admin

On an empty store the site seeds one `platform_super_admin`. A later boot does not create a second one. The person claims it on `/setup`, with a passkey. **Make a second super admin soon** (Site admin > Roles & users), or register a second passkey: if the only one is lost, nobody can run the site.

| Env | Role |
| --- | --- |
| `ADMIN_HANDLE` | Handle seeded as `platform_super_admin` when the store has none. Default `admin`. Does not add another user if a super admin already exists. |
| `SUPER_ADMIN_EMAIL` | Contact email for that person. Empty: leave `contactEmail` as it was set in the app. Set: the active writer stores it on every boot, so a new value rotates the inbox. Not a valid email: the process refuses to start. Runtime env only, never a Docker build arg. |

`/feedback` and operator alerts go to that `contactEmail`. Info logs show a masked address, not the full one.

---

## Votes and polls

**Office > New vote** (`/office/new`) asks for the questions, the times, and how it is counted. The page of the vote (`/office/votes/<id>`) then always says what comes next. The form with every option is in the back office (**Clerk**), and in the API it is `POST /api/elections`.

- A **poll** is counted by the site. If it was made in the office, its roll closes by itself at the start (if nobody is admitted by then, the page of the vote asks you what to do), and it is counted by itself one day after its end (`TALLY_CHALLENGE_SECONDS`); until then somebody can object. For a poll from the back office somebody presses **Freeze roll**, and counts it later.
- A **civic vote** is counted on L1. The [next section](#civic-votes) has its steps.

**People.** They register on the page of the vote, and you admit them. Whoever is on a list that you have entered (email addresses or member numbers) is admitted at once. Make sure that everybody is who they say they are, and is there only once: no computer can check that for you. More tools for large rolls are [below](#registration-and-identity).

**Changing it.** Questions and times can change until voting opens or, in a civic vote, until the guardians sign. After that the API answers 409 (`ROLL_FROZEN`, `BALLOT_LOCKED`).

**Calling it off.** On the page of the vote, in the back office (**Clerk > Cancel or archive**), or with `POST /api/elections/:id/cancel` `{ reason }`. It takes a public reason of 10 characters or more. The site then takes no registrations, shows the reason instead of the ballot, and tells everybody on the roll. It cannot be undone. A poll can be called off until its end. **A civic vote only until its start:** it is cancelled on L1 first, and once it has started nobody can stop it, not even you (`STARTED_ON_L1`). If something is badly wrong with a running vote, tell the guardians: without them its result stays closed.

**Archive.** `POST /api/elections/:id/archive` / `unarchive`, or the button on its page, for an election past its cutoff, tallied or cancelled. `GET /api/elections` hides archived elections; `?archived=1` lists only those and `?archived=all` both. The public results list has a "Show archived elections" link.

**Proxy voting (member elections).** Off by default. For a poll (a co-op, HOA, union or club with a hand-kept
roll), the clerk can tick **Proxy voting** on the back-office form,
or send `proxyVoting: { enabled: true, maxPerProxy, deadline, disclosure }` on
`POST /api/elections` or `PATCH /api/elections/:id` before the roll is frozen. The settings are
part of `ballotSpecHash` and lock once anyone is appointed (`PROXY_SETTINGS_LOCKED`). Members
appoint, accept and revoke on the register page; the proxy then votes from the ballot page
("Vote on behalf of …", `/vote/:id?onBehalfOf=<appointment>`). Officers see and revoke
appointments (with a reason) under Registrar > Proxy appointments
(`POST /api/elections/:id/proxies/:appointmentId/office-revoke`). With proxy voting on, every
ballot needs a vote pass and a pass needs a signed-in member on the roll. Tell members plainly:
a proxy ballot is not secret from the proxy, and appointments are public unless `disclosure` is
`officers`. A civic vote refuses proxy voting (`PROXY_NOT_SUPPORTED`).

The site's numeric `localElectionId` and a civic vote's `rollupElectionId` on L1 are different numbers.

## Civic votes

### Before the first one

Choose the network on `/setup`, or later under **Site admin > Civic votes: network**, whenever no civic vote is going on: the practice chain, or a public test network. On a public network the site makes two accounts, starts its own L2, and needs nobody's approval:

| Account | Key on the volume `install` | Does |
| --- | --- | --- |
| The site's | `node.key` | Owns the L2, puts votes and rolls on L1, cancels them. **Send ETH to this one.** |
| The operator's | `operator.key` | Brings batches, proofs and results to L1. The site fills it up from its own |

The same page shows how much ETH is left, and for how many more votes that is enough. Voters and guardians never pay. **Whoever loses the volume `install` loses both accounts and the L2** ([Backups](./self-hosting/backups.md)).

To take ETH out again, import the key into a wallet such as MetaMask and send it from there: `docker compose exec node cat /install/node.key`,
and the same for `operator.key`. Do it when no civic vote is going on. Whoever sees such a key owns the account and the L2.

Choose real proofs or a contract that takes this server's word. With real ones somebody has to make them: this server, or [another machine](./self-hosting/prover.md) (**Site admin > Civic votes: proofs**). Without a prover, ballots are taken but no result appears.

### A vote, step by step

1. **Make it** in the office and choose *Civic vote*. It has at most 4 questions with one answer each, and at most 8 answers in all. Voters answer every question, so add an answer such as *Abstain* where they may skip one.
2. **Invite guardians**: at least 2, at most 16, people who do not all depend on you. Each gets a link by email that works once, within 14 days; if the site cannot send email, the page shows the link and you send it. The guardian signs in, chooses a passphrase, and presses *Make my key*. Their browser makes the key and saves it as a file. File and passphrase together open the key on any device. **Without them their part is lost, and nobody can bring it back.**
3. **Set the rules**: how many guardians open the result (2 to 8; a majority if you say nothing), and how many ballots a result needs (at least 5).
4. **Fix it and let the guardians sign.** Each presses *Make my part*, and when all have, *Check everything and sign*, both in the same browser. Before signing they compare the check code by telephone: if it differs, somebody was shown something else. To change something now, press *Stop*; the guardians keep their keys and sign again.
5. After the last signature the site puts the vote on L1 by itself. **From then on nobody can change it, not even you.**
6. **Registration** closes an hour before the start (`ROLL_CLOSES_BEFORE_SECONDS`; 2 minutes on the practice chain). Then the whole roll goes to L1 at once, by itself.
7. **Voting** opens and closes by itself. The voter's device makes the ballot and its proof; there is no PIN and no voting pass. If a passkey cannot carry the voter's key, only the browser in which they registered can vote; the page says so.
8. **The result.** The operator brings the end to L1, and the guardians get a message. Each presses *Open my part of the result*. As soon as enough have, the operator posts the total with a proof that L1 checks. With fewer ballots than you required, the total stays closed for good. If too few guardians come within 90 days, there is no result.

Guardians who prefer a terminal find the commands for each step on the office's page of the vote, under **A guardian who works in a terminal** (`npm run desk -- join <room>`, then `deal`, `sign` and `open`). They send you the files that these write, and you hand them in on the same page; nothing in them is secret. Guardians get reminders ([below](#notifications-and-operator-alerts)), and you can set deadlines for them.

### The end of a vote

**Ethereum takes the ballots of a vote for a quarter of an hour after its end, and never again.** That is in the contract, so that nobody can add ballots later. What this site has not brought there by then is lost. So:

- Fifteen minutes before the end the operator brings everything to L1 that it has. If the server fails after that, only the ballots of the last minutes are at stake.
- When something is in the way around the end of a vote, the super admin gets an urgent alert, by email as well: the L2 does not run, the Ethereum server does not answer, or there is no ETH.
- `./update.sh` changes nothing from ten minutes before the end of a vote until twenty minutes after it. Do not restart the server by hand in that time either.
- Should ballots be lost all the same, the office, the super admin and everybody who looks at the result read how many. Then decide whether the vote has to be held again.

### Votes on the first contract

Votes that were on `ZkVotingRollup` when the site was updated go on there until they are counted; new ones are never made there. Their steps stay in the back office under **Guardians and tally**: guardians use the same page (`/guardian/<election id>`) or `npm run guardian:rollup` (in `apps/node`), and the site syncs the roll until the start, closes the vote after its end, and posts the totals once enough guardians have opened their part. Voters of these take a vote pass, and the table of **L1 jurisdictions** in `/admin` concerns only them. The practice chain has to stay for as long as they run.

### The L2 operator

`node rollup/main.mjs` in the service `l2` (`npm run l2:operator` outside Docker). It takes its settings from what `/setup` has saved, starts anew when they change, and waits in standby until there are any. Its files are on `l2-data`; **make a backup once a civic vote has started** ([why](./self-hosting/backups.md#when-only-the-files-of-the-l2-are-lost)). If it is away for some seconds, voters' devices send their ballots again by themselves. If it stays away, others can go on for it: [L2](./L2.md#when-something-goes-wrong).

```bash
docker compose logs -f l2
curl -fsS http://127.0.0.1:3000/l2/v2/status     # "troubles" is empty when all is well
```

When the Ethereum server wants a password, set `L1_RPC_AUTH_TOKEN`: L1 JSON-RPC calls then send `Authorization: Bearer <token>`. The value is never logged.

### Several bodies on one site

One site can serve several jurisdictions (`/admin` > **Jurisdictions**), each with its own officers and roll. All their civic votes are on the site's one L2.

---

## What the site does by itself

### Notifications and operator alerts

**Notifications.** Every notice shows on the person's own page (*My desk*) and in the back office under *Notifications*. Each person chooses there, per kind, whether it also comes by email (`GET`/`PUT /api/me/notification-prefs`). The default is email for all three kinds; a person without an address gets notices on the site only. Notices and emails are written in the language the person last used the site in.

| Kind | Who | What |
| --- | --- | --- |
| Voting | Voters on the roll | Voting opened · closes in 24 hours · closed · results published. Also what becomes of their registration: asked, admitted, not admitted, taken off, a new device, the vote called off. |
| Duties | Registrars and clerks | One digest a day per election while registration requests wait (only when new ones arrived). |
| Duties | Clerks and election staff | Voting closed · results published · guardian reminders from the second stage on. |
| Duties | Guardians | Make your part · check and sign · open the result: each only to those who have not done it yet. Reminders escalate: at once to the guardians, after 24 hours also to the clerks and staff, after 72 hours also to the super admin, marked urgent. A guardian without an account gets the email all the same. |
| Duties | Super admin and tally operators (ERC-20 polls) | Poll scheduled · open · closes in 24 hours · closed · tally due (reminders after 24 and 72 hours) · tallied · tally failed (a real error, not "close block not final yet"; at most once an hour). |
| Alerts | Super admin | What needs somebody (below). |

How it works: a small event bus (`src/events.mjs`). A scan every minute (`src/lifecycle.mjs`) turns clock times into events (opened, closing soon, closed) and records each in a ledger so nothing is sent twice, including after a restart. The first scan on a site only records what is already true, so an update does not mail everyone about past elections.

**Email pacing.** Notices go through the same mail service as sign-in codes. Per person, at most one message per `NOTIFY_DIGEST_MINUTES` (default 15); several notices in that window go out as one digest. The whole site sends at most `NOTIFY_EMAIL_PER_MINUTE` (default 60) a minute; the rest wait. Both are in Site admin > Settings. Urgent notices (escalated guardian reminders, failed tallies, critical alerts) skip the per-person wait but not the cap. A message that fails is retried twice, then dropped. Without a mail service nothing is queued: notices stay on the site.

**Operator alerts.** The site keeps alert records — severity (notice, warning, critical), source, first seen, last seen, how many times, resolved — and shows open ones as a banner at the top of the back office and `/admin`, for platform admins and the clerks and staff who run elections. The banner also shows the site's ETH and the state of the L2. The super admin can mark an alert resolved; most resolve themselves when the check passes again.

Checks run every `NOTIFY_SCAN_SECONDS` (default 60) on the active writer:

| Alert | When |
| --- | --- |
| The site is running out of ETH (warning) / has too little (critical) | Not enough for one more civic vote at today's prices, or less than the minimum that you have set on `/admin` · less than a quarter of a vote. Both accounts count together. |
| The Ethereum server does not answer (critical) | The balance cannot be read. |
| The L2 is not healthy | It says degraded, starting or standby (warning), it cannot be reached (critical), or something has kept it from its work for three minutes (warning): the alert says what. |
| The last ballots of a vote are at risk (critical) | From fifteen minutes before the end of a civic vote until fifteen after it, when the L2 cannot be reached or says what keeps it from its work. See [The end of a vote](#the-end-of-a-vote). |
| Ballots came too late (critical) | The operator had ballots that did not get to L1 in time. It says how many. It stays until you mark it as resolved. |
| Writer lease lost (critical) | This copy was the writer and no longer holds the lease. It refuses changes; the alert still shows and still posts to the webhook. |
| Emails fail (warning) | A send failed since the last check. Clears after a successful send. |
| A vote does not go on | The background work failed three times in a row for one election (critical when it says there is too little money). Clears on the next good try. |

A new alert, or one that becomes more severe, sends one notice to the super admin (email per their settings, urgent when critical). A critical alert still open after 24 hours is sent once more. Repeats only update *last seen* and the count.

**Alert webhook.** Optional. Set `ALERT_WEBHOOK_URL`, or (when that is unset) the *Alert webhook URL* on `/admin`. Each new, escalated, reminded or resolved alert is POSTed as JSON:

```json
{ "nfp": true, "event": "alert.raised", "node": { "name": "<site name>", "url": "<PUBLIC_BASE_URL>" },
  "alert": { "id": "…", "key": "l1_balance", "severity": "warning", "source": "l1", "message": "…",
             "firstSeenAt": 0, "lastSeenAt": 0, "count": 1, "resolvedAt": null }, "at": "…" }
```

`event` is `alert.raised`, `alert.escalated`, `alert.reminder`, `alert.resolved`, or `test` (the *Send a test* button). Set `ALERT_WEBHOOK_SECRET` to add `x-zk-voting-signature: sha256=<HMAC-SHA256 of the body>`. Nothing in the payload names this project or its maintainers; a fork's alerts go only where its own operator points them. The same panel sets an optional minimum balance in ETH, and *Check now* runs the checks at once. API (super admin): `GET /api/ops/alerts`, `POST /api/ops/alerts/check`, `POST /api/ops/alerts/:id/resolve`, `GET`/`PUT /api/ops/alert-settings`, `POST /api/ops/alert-settings/test`.

### Two containers during a deploy

On a platform that overlaps the old and the new container, only the holder of the writer lease writes. The other one stands by: `/health` is HTTP 200 with `"mode":"standby"`, reads work, and writes get 503 `maintenance handover` until it takes over. Do not require `mode=active` in a probe. The L2 has no lease and must not be overlapped. [Rolling updates](./self-hosting/rolling-updates.md); failure modes: [`ROLLING_UPDATES.md`](./ROLLING_UPDATES.md).

### A demo (`IS_DEMO`)

`IS_DEMO` marks the disposable public demo. **If the variable is not set, this install is not a demo.** Only `true` or `1`, in any case, is one. Blank, `false`, `0`, and any unrecognised value are not (an unrecognised value is logged). A real site leaves it unset; `./setup.sh` does not touch it.

When `IS_DEMO=true`, the node schedules one monthly soft-delete. Even UTC months (January, March, …) soft-delete sessions and attributable poll ballots of logins already flagged by the abuse rule in `apps/node/src/demoPurge.mjs`. Odd UTC months (February, April, …) soft-delete user-data rows and keep the election shells, the super-admin account, and setup state. Rows stay in the store with `is_deleted=true`. No job is registered when `IS_DEMO` is not exactly that true value, and the job body checks again and does nothing.

---

## What everybody can see

### Block explorer

`/explorer`. **Rollup batches** (`/explorer#/rollup`, `GET /api/explorer/rollup`) lists what the L2 has brought to L1. The poll explorer (`GET /api/explorer/blocks`) shows what happened in block N: commitments, nullifiers, reason codes, tallies — **not** ballot choices. Votes and turnout of polls publish hourly from the first ballot, on a block `DISCLOSURE_DELAY_SECONDS` (default 1800) after that hour closes. `RESULTS_MIN_VOTES` (default **100** voters) gates per-choice counts only. Blocks smaller than `DISCLOSURE_MIN_BLOCK_VOTES` (default 10) merge forward, and a published block stays as first published. A person leaving a voting office at 08:59 cannot be matched to a 09:00 tick; the block is 09:30 at the earliest. All three are in Site admin > Settings, and stay as they are while people vote. More: [`BLOCK_EXPLORER.md`](./BLOCK_EXPLORER.md).

### Outcomes monitor

`/outcomes` (alias `/monitor`), `GET /api/outcomes` and `GET /api/outcomes/:id`: every election before, during and after voting. During voting it shows disclosed turnout only, never unofficial option counts. The final count appears only after it is posted.

For a civic vote it asks L1 (`verification.l1`): does this site show the questions, options and times that the guardians have signed, has every guardian signed, do the counts add up, and does the contract check real proofs? A server that does not answer is reported, not treated as a failure. For a poll it runs the public auditor pack ([`AUDITOR.md`](./AUDITOR.md)). This is neither `/receipt` nor `/elections/:id/results`.

After the end **and** a final count, the site issues a locked **official outcome PDF** (how many people voted for each option, when voting started, when it ended). Subscribing to that email is opt-in on `/me`; casting a ballot never creates a subscription. Platform admin customizes letterhead and intro on `/admin`; the QR verification mark and SHA-256 / HMAC seals cannot be removed. Anyone can drop the file (or scan the QR at `/o/<reportId>`) on `/outcomes/verify` to confirm the bytes still match.

---

## People and their accounts

### Signing in

A new site offers **passkeys** and **email codes**. Site admin > Settings > *Ways to sign in* (`SIGN_IN_METHODS`) adds Ethereum wallets, and numbers of licences or passports that the office has checked, with a code by email. A site from before December 2026 keeps the ways it had. Registering a licence oneself, and smart cards, are mock-ups: they exist only outside production or on a demo.

As soon as the site can send email, signing in with anything takes a **6-digit code from an email** as well. *Signing in also takes a code from an email* (`REQUIRE_EMAIL_MFA`) changes that. **Yes without a working mail service locks everybody out, you too.**

People may have up to **5** passkeys and **5** email addresses. Exactly one address is **primary** and gets codes and the Terms. Polls also ask for a **vote PIN** (4–8 digits, on a keypad whose digits are shuffled per person); civic votes do not.

`ALLOW_DEV_LOGIN=1` (or `NODE_ENV=test`) opens `POST /api/auth/dev-login` for local tests. It asks for nothing. A site that people use must leave it off.

Every request, answer and error code: [`IDENTITY.md`](./IDENTITY.md), [`PASSKEYS.md`](./PASSKEYS.md).

### Registration and identity

A voter’s request is **pending** until a registrar or clerk of that election’s jurisdiction approves or denies it. For large rolls the Registrar panel in the back office has an **eligibility list** import (emails or external voter ids, preview first; listed people are approved as soon as they ask, and can be invited by email), **copy the roll** from an earlier election (opted-in or listed people only), and **bulk approve / deny** with filters.

What stands on the roll of a civic vote only the voter's own device can make, anew for each vote. So people whom you copy are approved in advance, and confirm once on the page of the vote. A voter who lost their passkey asks from the register page ("I lost my device"); the request shows as "Lost device" and is approved one by one, before registration closes.

Smart cards and driver’s licenses / passports (up to **5** live of each) are listed at `GET /api/office/credentials`. Officers revoke an expired civil registration with `POST /api/persons/:id/methods/:methodId/revoke`. Login on a revoked or expired credential is `403 CREDENTIAL_REVOKED` / `CREDENTIAL_EXPIRED`.

A later DMV / AAMVA / national-eID connector can `POST /api/integrations/credentials/status` with `CREDENTIAL_PROVIDER_SECRET` (header `x-zk-voting-provider-secret` or `Authorization: Bearer`). Unset secret → `501 CREDENTIAL_PROVIDER_MANUAL`: review is by hand until it is set. `CREDENTIAL_PROVIDER_ID` is the provider's id on updates (`manual` by default).

### Taking somebody off the roll

Only the jurisdiction's disqualification officers may do that. Every mark has a **reason code** from the public catalog, an evidence **hash**, issuer and timestamp. No silent deletes: revocation is an event.

- **Civic vote:** possible until shortly before the start. If registration has closed already, the roll on L1 is written once more. In the last third of the time between the end of registration and the start (the last 20 of 60 minutes) that would come too late, so the site refuses it (`ROLL_FINAL`).
- **Poll:** marks after the roll freeze are refused unless the poll was created with `lateUpdateAllowed` (default false, discouraged).

The operator's job is to keep the site and its L2 up and its account funded — not to decide who is eligible.

### Terms of Use (`/terms`)

The software comes with a template, `apps/node/legal/terms.md`, with gaps to fill in. **Write your own under Site admin > Terms of Use before you let people in, and have a lawyer read it.** It cannot be published while gaps or the note of the template are in it.

- Every version is kept for good, with the file that people got: a PDF, or a text file where the PDF's font lacks the letters. An update of the software never touches your text.
- A new version either asks everybody to agree again at their next sign-in, or is marked as a correction and does not. Nobody is kept from voting by that.
- Agreeing (the checkbox on `/register`, or “I agree” on `/terms`) records **who, when, which version, the SHA-256 of the file and of the text, and whether it was emailed**. New people cannot register without it (`TERMS_REQUIRED`). `GET /api/terms` has no personal data.
- The file goes to the person by email when they agree, and once more to everybody at their next sign-in after a new version. A message that fails does not stop the sign-in; the next one tries again.

### Feedback (`/feedback`)

`POST /api/feedback` emails the super admin. The message is not stored, not part of any vote, and not logged.

**Inbox.** The super admin's `contactEmail`, or their sign-in email if there is none ([Platform super admin](#platform-super-admin)). Without an address, or without a mail service, the site **fails closed**: it logs a warning, returns `503 FEEDBACK_UNAVAILABLE`, and the visitor sees “Feedback cannot be delivered right now. Please try again later.”

The visitor must tick the checkbox that feedback becomes the property of the project’s legal owner (`400 ASSIGNMENT_REQUIRED` otherwise). That acceptance (time, Terms version, both hashes) is in the email and on one log line, without the message, the name, or the reply address. The email may include User-Agent and Accept-Language. It does not include an IP address, a cookie, a voter id, or any election field.

**Rate limit.** One **accepted** submission per IP per hour, in memory on that process. The next one gets `429` with `Retry-After`. A missing checkbox, honeypot hit, too-fast submit or oversized body does not count. The limits are in Site admin > Settings > Contact form. `TRUST_PROXY=1` behind a reverse proxy makes the limit use the client's address; `./setup.sh` sets it.

### Mail service

Any SMTP server, or Amazon SES, under Site admin > Mail service, or with `SMTP_*` / `SES_FROM_ADDRESS` and `AWS_REGION` in the environment. SES wins when both are there. Send yourself a test before you save. The words of every email are under Site admin > Emails.

---

## Ballot unlinkability

Goal: nothing the site writes, relays, logs or emails ties a ballot to an account, session, email address or place on the roll.

### Civic votes

- **The ballot says nothing about its voter.** Their device encrypts it to the guardians and proves that somebody on the roll makes it, once, without saying who. The number that stops a second ballot (the nullifier) comes from a secret that only that person's passkey gives. Nobody can tell whose it is, or that two votes come from the same person.
- **It arrives without a name.** It goes to `/l2/v2/ballots` with no cookie, session, PIN or voting pass. The site hands it to the L2 before its accounts and its log come into play, and neither of them writes down who sent it. Devices fetch the whole roll and the whole list of ballots, never one entry.
- **The receipt stays on the voter's device.** The site has no copy.
- **What is left is the network.** Whoever runs the server can see from which address a ballot comes, and compare it with somebody who is signed in. A **relay** that somebody else runs takes that away: it passes the ballots on, sealed and mixed ([L2](./L2.md#run-an-election)). Name it on `/setup` (*More: voters' browsers and a relay*) or as `L2_RELAY_URL`.
- Voters' devices also ask public Ethereum servers whether the vote is real. Those see that an address looks at this vote, and no ballot.

### Polls

These hold for polls, and for votes that are still on the first contract:

- **Vote pass, then a cookie-less ballot.** Checks that need to know who is
  voting (session, a place on the roll, vote PIN, external-party clearance of the
  identity commitment) run on `POST /api/elections/:id/vote-pass`. The browser sends only
  an RSA-blinded value (RSA-FDH, domain `zk-voting.vote-pass.v1`, bound to the
  election id). It unblinds the signature locally and casts on
  `POST /api/elections/:id/vote` with `credentials: "omit"`, sending
  `{ token, signature }`. The Node checks the signature but cannot tell which
  issuance it came from. Spent passes are stored as a hash only, in a
  collection with no user id or time, and written before the ballot is relayed. Every
  election has its own key: a file under `$DATA_DIR/election-keys/vote-pass-rsa/`, or the
  `vote-pass-rsa:<election id>` row in `zkv_secrets`. `GET /api/elections/:id/vote-pass`
  serves the public half, and its fingerprint (`votePassKeyHash`) is on the public election
  record. The browser refuses a key with another fingerprint. A ballot without a pass gets
  `403 VOTE_PASS_REQUIRED`.
  Older backups may still hold `votePassTags` keyed with `receiptPdfSecret`.
  Those tags tie a pass to a nullifier. Purge them. Current data keeps spent
  passes only as an unlinked hash list (`votePassSpent`), and load deletes
  leftover tags and `spentPassHash` fields.
- **Poll book.** `votePassIssued` holds, per election, sorted hashes of the
  voters who took a vote pass, so a restart cannot issue a second pass. It
  records who took part, never which pass or ballot is theirs (the pass is
  blind). It also holds a hash of the blinded value, so that a voter whose
  answer was lost gets the same signature again instead of losing the vote.
  Whoever deletes it lets people take a second pass.
- **Proxy voting.** A proxy takes a member's pass with `onBehalfOf`; the poll book entry is the
  member's, so the member and the proxy cannot both take it. The appointment row
  (`proxyAppointments`) records that it was used, never which ballot: the pass is still blind.
- **No identity on the ballot request.** `sanitizeVoteBody` strips
  `identityCommitment`, `userId`, `pinToken`, `userOpHash`, `address`,
  `credentialId` and choice keys. The API-key "last used" stamp is not touched
  on a ballot request. The passkey wallet's UserOp hash is salted per
  authorization and never leaves the browser.
- **No timing or order join.** `acceptedAt` is floored to the disclosure
  interval (hourly by default). Ballot rows are inserted at a random position.
  The Postgres `updated_at` column is floored to the hour for `votes`,
  `receipts`, `envelopes`, `votePassSpent`, `votePassIssued` and `elections`. The Node's own access log skips
  `POST /api/elections/:id/vote` and every receipt lookup entirely: no line, no timestamp.
- **No subscription on vote.** Casting never creates an outcome-PDF
  subscription; it is opt-in on `/me`. Legacy `vote-default` rows are relabelled
  `legacy-default` and their timestamps floored to the day on load.
- **Receipts.** Download is the default. Emailing a copy is opt-in
  (`optIn: true` and an explicit address; no session fallback). The email holds
  the election and the holder token only, with no nullifier, `ballotHash`,
  `userOpHash`, time or attachment. Nothing about the send (`emailHint`,
  `emailedAt`) is written to the receipt row, and the in-memory mail log does
  not keep it outside tests.
- **No plaintext ballots.** A ciphertext that decodes as readable JSON is
  refused with `400 PLAINTEXT_BALLOT`. `ZKV_ALLOW_PLAINTEXT_BALLOTS=1`
  (`allowPlaintextBallots`) turns that off for ranked/IRV demos and tests only.
  It is **NON-PRODUCTION**. The Node does not copy a decoded ranking into `rankingPayload`.

### `/vote` log policy (operators must enforce)

The HTTPS that comes with the installation (Caddy) keeps no access log, and the site logs none of these requests. For everything of your own in front of it:

- Do not log client IP, cookies, `Authorization`, user agent or request body
  for `POST /api/elections/*/vote`, or for anything under `/l2/` and `/l1`, at any layer:
  reverse proxy (nginx, Caddy, Traefik), load balancer (ALB, Cloudflare), WAF, APM or packet capture.
  Disable access logs for these paths, or strip them to method, path and status
  with the timestamp truncated to the hour.
- Do not keep request-level logs for `POST /api/elections/*/vote-pass` next to
  ballot data. If you keep them, keep them apart and short-lived.
- Do not run a session-sticky load balancer on these paths. Do not add tracing
  headers or request ids that are also set on signed-in requests.
- Support dumps and backups of `zk-voting.json` / `zkv_rows` must not be joined
  with proxy logs.

### Residual risks (Node side)

- An operator watching live traffic can still guess by timing: a pass issued at
  12:00:01 and a ballot at 12:00:03 from the same network. The browser keeps
  the pass, so a voter who wants more distance can wait or use another network
  before casting. For civic votes a relay closes most of this; polls have none.
- Enough guardians together with the L2's data could open single ballots of a civic vote.
  They still do not say whose they are.
- A malicious operator could serve a different vote-pass public key to each
  voter and tag them. The browser compares the key with the fingerprint on the
  public election record, but the same operator serves that record. So the
  receipt prints the fingerprint: voters and auditors who compare it from
  several devices will notice.
- A malicious operator could change the page itself. See
  [`how_voters_privacy_is_protected.md`](./how_voters_privacy_is_protected.md#5-honest-limits).
- A voter who opts into the receipt email gives their mail provider the holder
  token. With the token, `/api/receipts/verify` returns the nullifier. The
  tally does not open that ballot, so the token does not reveal the option.
  It can still show that the person voted.
- Plurality totals of polls are an aggregate decryption. A ranked tally opens
  each sealed ranking and runs IRV (recomputable, not ZK proof-verified; no verified shuffle).

## Secrets and production

- **On the volume `install`**: `node.key` and `operator.key`, the keys of the site's accounts on L1, and with them the ETH and the L2; the L2 ballot token; the mail password; the hashes of the codes of machines for proofs. The site makes them itself. Back them up, and show them to nobody.
- **In `voting_node/.env`** (readable for you alone, ignored by git): the password of the database, the setup code, and whatever you add. `ROLLUP_PRIVATE_KEY` and `OPERATOR_PRIVATE_KEY` there win over the keys on `install`. Do not paste RPC URLs with a key in them into issues.
- **Never put a key into an image.** [`.dockerignore`](../.dockerignore) keeps `.git`, `node_modules`, `.env` and keys, `backups/`, Foundry `out/` `cache/` `broadcast/`, `apps/node/data`, and Circom trusted-setup files (`.ptau`, `.zkey`) out of the build. Host-specific mounts belong in `docker-compose.override.yml`.
- `RECEIPT_PDF_SECRET` (or, when it is empty, a secret that the site makes itself and keeps in the database, without Postgres in `$DATA_DIR/receipt-pdf.secret`) is the HMAC / PDF owner-password material for locked vote-receipt PDFs **and** official outcome PDFs. It is not a voter password; readers open the PDF without one. Editing remains forbidden.
- A poll without guardians (`site_key`, the default) has its tally key on this Node: the `poll-tally-key:<election id>` row in `zkv_secrets`, or a file under `$DATA_DIR/election-keys/poll-tally-key/`. Back it up with the rest: without it the poll cannot be counted. Whoever has the key and the ballots can open single ballots, so keep both as private as the database password.
- Do not edit a poll tally in the store after roll freeze. A civic result is on L1; nothing in the site's store can change it.
- `opens_ballots` elections run a **Feldman t-of-n** guardian ceremony (`p256-feldman-dkg-v1`). The Node stores public commitments and shares encrypted to each guardian’s transport key. It does not store a tally private key. After cutoff, `t` guardians decrypt the **summed** option ciphertexts (`aggregate:<option>`), not each ballot. The guardian CLI refuses a per-ballot partial on the AG ciphertext. See [`TALLY_GUARDIANS.md`](./TALLY_GUARDIANS.md). The ceremony is NON-PRODUCTION. Do not use it for a binding election. Ranked questions (polls, or sealed votes with the `sealedRankedChoice` opt-in) also need one `ranking:<rankingId>` partial per sealed `RK` ranking envelope, keyed by a random id; the guardian CLI emits them from the `rankings` list and skips excluded and deleted envelopes. Ranked choice on a sealed vote is an opt-in per-election setting (`sealedRankedChoice`, off by default, bound into `ballotSpecHash`; turning it on requires acknowledging a disclosure that voters also see). Polls always allow it. The voter seals the full ranking in a fixed-size `RK` envelope (one size per election) and its hash is folded into the proven AG tag, so it cannot be swapped after casting. Ranking hashes are published with the poll's hourly disclosure blocks. After cutoff, `t` guardians post `ranking:<rankingId>` partials, keyed by a random per-ballot id (never the nullifier); the opened set is published in sorted order. Trade-off: until a verified shuffle exists, guardians see each individual ranking in plaintext (not who cast it). The opened ranking carries the first-choice tag randomness `r` (needed for the cast-time first-choice check), so whoever opens the rankings (the Node, or `t` colluding guardians) can also match each ranking to its encrypted ballot, and so to that ballot's nullifier and hourly block (not to the voter's identity). `r` itself is never published in the opened set or the results. IRV is recomputable but not ZK-proven. Coercion: a voter who keeps `r` can show a coercer which on-chain ballot is theirs and then point to their ranking in the published set; a distinctive ranking pattern is a further coercion risk.

## Results on L1

A civic vote's result comes to L1 with a proof that the guardians' parts open the final encrypted sum to exactly these totals, and the contract checks it (`postResult`). With fewer ballots than required it says *withheld*. There is no separate certification step and no tally hash to post. Polls are not on L1.

The practice chain, and a contract that takes this server's word, accept every result: there the proof is not checked, and the pages say so.

Everybody can check a civic vote. The site does it on the page of the result (see [Outcomes monitor](#outcomes-monitor)). Whoever does not want to believe the site takes the program `verify-vote`, with the address of any page of the vote and an Ethereum server of their choice ([`AUDITOR.md`](./AUDITOR.md#civic-votes-verify-vote)). It is in the container as well. For votes on the practice chain that is the only place where it works, because nobody else can reach that chain:

```bash
docker compose exec node node ../../tools/auditor/cli.mjs verify-vote http://127.0.0.1:3000/elections/ID --rpc http://l1:8545
```

Exit code 0: in order. 3: in order, but only practice, because the contract believes the site. 2: not in order. 1: it could not be checked. Votes on the first contract take `verify-rollup`, and polls `export-node` and `verify`; both are in the same guide.

---

## Working on the code

### Branches

| Line | Branch | Meaning |
| --- | --- | --- |
| Development / staging | `test/unstable` | Newest features. May break. |
| Production | `master` | What sites run. Changes reach it only after they have run on `test/unstable`. |

### `system_actions.sh`

A menu for developers, and for a site that runs **without Docker** (pm2 or systemd). Run it from `voting_node/`. A site that `./setup.sh` has installed is updated with `./update.sh`: `deploy-*` here needs Node.js and makes no backup.

```bash
./system_actions.sh              # interactive menu
./system_actions.sh help

# Git workflow
./system_actions.sh 1            # fetch + pull, npm install, npm run dev
./system_actions.sh 2 my-feature # create feature/my-feature from test/unstable
./system_actions.sh 3            # merge feature/* into test/unstable and push
./system_actions.sh 4            # merge test/unstable → master (type MERGE)

# Development without Postgres and Compose: they read the JSON store and local ports
./system_actions.sh 5            # store counts
./system_actions.sh 6            # Node / L2 / L1 reachability
./system_actions.sh 7            # local Node users (handle + role)

# Host
./system_actions.sh status       # branch, SHA, dirty, pm2/systemd/compose
./system_actions.sh checkout-dev
./system_actions.sh checkout-prod
./system_actions.sh deploy-dev   # test/unstable: fetch, ff-only pull, npm install, build, restart
./system_actions.sh deploy-prod  # same on master; confirms
./system_actions.sh restart
./system_actions.sh logs
./system_actions.sh health       # GET $ZK_VOTING_HEALTH_URL (default :3000/health)
```

`4` only **merges and pushes git**. It does not install, build, or restart. `deploy-prod` **asks for confirmation** unless you pass `--yes`, which you should not wire to an unattended cron for a live election. Deploy refuses a **dirty worktree**: commit or stash first. It restarts **pm2**, else the **systemd** unit, else **docker compose** (with a build); if none is configured, it warns.

Environment overrides: `ZK_VOTING_DEV_BRANCH`, `ZK_VOTING_PROD_BRANCH`, `ZK_VOTING_APP_NAME`, `ZK_VOTING_PM2_NAME`, `ZK_VOTING_SYSTEMD_UNIT`, `ZK_VOTING_HEALTH_URL`, `ZK_VOTING_PORT`, `ZK_VOTING_LOG_LINES`, `ZK_VOTING_HOST`, `ZK_VOTING_L2_HEALTH_URL`.

### Run and test

Node.js 24.7+, from `voting_node/`:

```bash
npm ci
npm run dev          # the site on :3000 (JSON store under apps/node/data/)
npm run test:node    # its tests; whole votes in real browsers need Chrome
npm test             # everything: also the L2 and the contracts (Foundry), and the auditor
```

Civic votes need a chain, the contract and an operator as well: [`l2/README.md`](../l2/README.md#run) has the commands. The pages are vanilla JS in `apps/node/public/`, without a bundler. Poll circuits (optional tools): `npm run circuits:status`, [`circuits/HASH_SCHEME.md`](../circuits/HASH_SCHEME.md).
