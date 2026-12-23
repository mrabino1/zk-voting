# Person identity

**NOT FOR PROFIT** — civic public good. Not a commercial product. See [`NOT_FOR_PROFIT.md`](./NOT_FOR_PROFIT.md).

A **person** is one account on one site. They show who they are with a **passkey**, a code to their **email** address, an **Ethereum wallet** (a signature), or the number of a **driver’s licence or passport** that the office has checked. A site chooses which of these it offers: Site admin > Settings > *Ways to sign in* (`SIGN_IN_METHODS`: `passkey`, `email`, `wallet`, `document`, `card`). Passkeys always work. A new site starts with passkeys and email; a site from before December 2026 keeps what it had. A way that is switched off answers `403 WAY_OFF`, but whoever is signed in may still add it to their account. **Smart cards** (`card`), and registering a licence oneself, are mock-ups for tests and demos.

**Signing in takes a code from an email as well**, as soon as the site can send email. `REQUIRE_EMAIL_MFA` changes that. With an email address or a document number it always takes one ([Codes by email](#codes-by-email)).

On the roll of a vote is a **number that the person’s own device has made**. It is never the active address, a name, a credential id, or the number of a licence or passport. In civic votes it is another one for every vote ([Passkeys](./PASSKEYS.md)).

The site does **not** store **images** of passports or licences, or their **full numbers**. It keeps a keccak hash of `kind|issuer|normalizedNumber`. This is **not** commercial identity verification that a court would accept.

```
Person (one account)
  ├── authMethods[]     email | web3 | smart_card | civic_id | passkey
  ├── emails[]          up to 5; exactly one `primary` when any exist: codes and Terms go there
  ├── credentials[]     up to 5 WebAuthn passkeys (any of them can sign in)
  ├── smart cards[]     up to 5; each has status active | revoked | expired
  ├── civic IDs[]       up to 5 driver’s licences / passports (hash only)
  ├── ethAccounts[]     many signature- or registrar-verified addresses
  ├── activeEthAddress  exactly one (or none until the first address is verified)
  └── pinHash           scrypt of a 4–8 digit vote PIN, for polls (never stored in the clear)
```

---

## Uniqueness

| Binding | Rule |
| --- | --- |
| Authenticator (email, credential id, wallet, card fingerprint, civic-id hash) | Belongs to at most one person (`METHOD_OWNED`). |
| Emails per person | At most **5** (`EMAIL_CAP`). Exactly one is `primary` whenever any email exists. |
| Passkeys per person | At most **5** (`PASSKEY_CAP`). Any of them can complete WebAuthn login. |
| Ethereum address | Belongs to at most one person (`ADDRESS_OWNED`). Self-service adds require a wallet signature (`SIGNATURE_REQUIRED`). |
| Smart card / civic ID | Belongs to at most one person (`METHOD_OWNED`). Up to **5** live smart cards and **5** live licences/passports (`SMART_CARD_CAP` / `CIVIC_ID_CAP`). Revoked or expired slots can be replaced. |
| Optional registrar `personKeyHash` | keccak256 of a token from the civil file. Unique (`PERSON_KEY_OWNED`). The site stores the hash, never a legal name. |

These rules keep one authenticator from having two accounts. They do not keep one human from having two: **that the same person is not on a roll twice, the registrar has to see.**

Signing a Web3 challenge with a wallet that is **already a web3 auth method** logs that person in (`POST /api/identity/web3/verify` does this as a bind+session side effect, then asks for the code when required). Dedicated returning-user login is `POST /api/auth/web3/challenge` then `POST /api/auth/web3/login`. Signing a wallet that is only on someone else’s **internal** `ethAccounts` list does **not** register you as them on the bind route; it returns `ADDRESS_OWNED`. The login route resolves that address to the bound Person when you control the key.

---

## Codes by email

1. The first factor succeeds (email address, Ethereum signature, document number, or passkey).
2. If the person has no email yet, the client collects one (`POST /api/auth/mfa/email`).
3. The site sends a 6-digit code through its mail service (any SMTP server, or Amazon SES).
4. `POST /api/auth/mfa/verify` `{ code }` sets the session cookie. Until then there is only the cookie `zk-voting.mfa`.

A code is good for 10 minutes and 5 tries (`OTP_INVALID`, then `OTP_LOCKED`). The next one can be asked for after 30 seconds (`OTP_COOLDOWN`). To one address go at most 8 codes an hour at the asking of one internet address, and 40 in all (`OTP_TOO_MANY`).

Without a setting the code is required once the environment names a mail service (`SMTP_HOST` and `SMTP_FROM`, or `SES_FROM_ADDRESS` and `AWS_REGION`) or one is saved in Site admin > Mail service. `NODE_ENV=test` leaves it out except for emails and documents, unless `REQUIRE_EMAIL_MFA=1`. Dev login (`ALLOW_DEV_LOGIN`, never in production) asks for nothing.

---

## Vote PIN

**Polls ask for it, and votes that are still on the first contract. Civic votes and token polls do not.** It has **4–8 digits** and is not a sign-in password. The site stores a **scrypt hash**, never the digits. Weak values (all the same digit, straight sequences) are rejected.

**When they hand in the ballot** the person taps the PIN on a phone keypad (3×3 with 0 at the bottom). The **geometry stays the same**; the **digits on the keys are shuffled for that person and challenge** so a watcher cannot copy a tap pattern. Keyboard typing and paste are disabled in the UI.

**Change anytime** with the current PIN (`POST /api/me/pin` `{ pin, currentPin, confirmPin }`).

**Forgot PIN** works like a forgotten password: a code by email, then a new PIN on the standard keypad.

1. Signed in: `POST /api/me/pin/forgot`. Signed out: `POST /api/pin/forgot` `{ email }`.
2. The site sends a 6-digit code (`purpose: pin-reset`).
3. `POST /api/auth/mfa/verify` `{ code }` opens 15 minutes (`pinResetGranted`).
4. `POST /api/me/pin` `{ pin, confirmPin }` — the current PIN is not required in that time.

`POST /api/elections/:id/vote-pass` requires a `pinToken`, good once and for 5 minutes, from `POST /api/me/pin/verify` `{ pin, purpose: "vote" }`. Missing PIN is `403 PIN_REQUIRED`, missing token `403 PIN_TOKEN_REQUIRED`. After 5 wrong tries it waits 30 seconds (`429 PIN_LOCKED`). The ballot itself (`POST …/vote`) comes without session and PIN.

---

## How each method binds and logs in

### Email (username)

**Register:** `POST /api/identity/email/start` `{ email, handle? }` → code → `POST /api/auth/mfa/verify`. The first address becomes **primary**. Further addresses (up to 5) are added the same way while signed in.

**Login:** `POST /api/auth/email/start` `{ email }` → code to **that** address → verify. Unknown emails are `404 UNKNOWN_CREDENTIAL` (does not create a person).

**Primary:** `POST /api/me/emails/primary` `{ id }` or `{ email }` makes that bound address primary and clears the previous one. `DELETE /api/me/emails/:id` cannot remove the primary (`PRIMARY_REQUIRED`); set another primary first. `GET /api/me/emails` and `GET /api/me` / `GET /api/me/identity` list every address and which is primary.

Codes after a passkey, wallet or document, and the Terms PDF, go to the **primary** address. Caps are constants in the code (`MAX_EMAILS_PER_PERSON = 5`); there are no environment variables for them.

### Web3 wallet

**Register / bind**

1. `POST /api/identity/web3/challenge` `{ address }` → SIWE-like bind message (nonce stored on the site).
2. Wallet `personal_sign`s that message.
3. `POST /api/identity/web3/verify` `{ address, signature }` reconstructs the message from the **stored** challenge (the client message is not trusted).
4. Adds `web3` auth method **and** an internally verified ETH account (signature is the verification). First account becomes active. Then the code by email when required.

Further wallets while signed in: `POST /api/identity/web3/challenge` then `POST /api/me/eth-accounts` `{ address, signature }`. Unsigned `POST /api/me/eth-accounts` is `SIGNATURE_REQUIRED`. A registrar may still attest an address with `POST /api/persons/:id/eth-accounts` (`verifiedBy: registrar`).

**Login (returning user)**

1. `POST /api/auth/web3/challenge` `{ address }` → SIWE-like **login** message (different text from bind; stored nonce).
2. Wallet `personal_sign`s that message.
3. `POST /api/auth/web3/login` `{ address, signature }` verifies against the stored message and resolves the Person who already has that web3 method or verified ETH address. Unknown wallets are `404 UNKNOWN_CREDENTIAL` — login does not create a person. Then the code by email when required.

### Driver’s licence or passport (`civic_id`)

Photo ID that the office has looked at. Hash only: `keccak256(utf8("zk-voting:civic_id:v1|{kind}|{issuer}|{number}"))`.

- Kinds: `drivers_license` | `passport`.
- The registrar records it (`POST /api/persons/:id/methods`) and may send `documentNumber` and `expiresAt`; the site hashes the number and **does not keep** it.
- Login: `POST /api/auth/civic-id/login` `{ kind, issuer, documentNumber }` recomputes the hash. The number is no secret: it says who, and proves nothing. So a code always goes to the primary email address, and an account without one cannot sign in this way (`404 UNKNOWN_CREDENTIAL`). Revoked or expired documents cannot sign in.
- Registering one oneself is a mock-up: `{ mock: true }` with `ALLOW_CIVIC_ID_MOCK=1` (or the one for smart cards), outside production or on a demo.
- A person may hold several licences (for example an old state and a new state). Officers revoke the expired one by hand until a provider is configured.

### Smart card

**Nobody can sign in with a real card yet:** the site cannot check its X.509 certificate. A registrar can record one with `POST /api/persons/:id/methods` `{ type: "smart_card", fingerprint, expiresAt? }` (a hex digest, or keccak256 of a PEM), and revoke it.

- Binding and signing in (`/api/identity/smart-card/…`, `/api/auth/smart-card/…`) work only with `{ mock: true }` and `ALLOW_SMART_CARD_MOCK=1` (outside production or on a demo) or `NODE_ENV=test`.
- Officers list every card at `GET /api/office/credentials` and revoke with `POST /api/persons/:id/methods/:methodId/revoke`. **Revoked or expired cards are `403 CREDENTIAL_REVOKED` / `CREDENTIAL_EXPIRED`.**

### Passkey

WebAuthn resident credential. A person may register **up to 5** passkeys (`PASSKEY_CAP` on the 6th). `POST /api/auth/passkey/register/begin` then `finish` records a `passkey` auth method, then the code by email when required. Returning users call `POST /api/auth/passkey/login/begin` then `finish` with **any** of their credentials. `GET /api/me/passkeys` lists them; `DELETE /api/me/passkeys/:credentialId` unbinds one. See [`PASSKEYS.md`](./PASSKEYS.md).

---

## Election registration (request → civil approval)

Identifying a person (email, passkey, wallet, licence) is **not** the same as being on an election roll.

1. The person signs in, and their device makes the number for the roll. `POST /api/elections/:id/register` `{ identityCommitment }` sends it. For a civic vote it is an entry that is only for this vote; anything else is `400 BAD_ENTRY`.
2. If they are not a clerk/registrar of that election’s jurisdiction, the site stores a **pending** request (`202 PENDING_REVIEW`) and puts nothing on the roll.
3. A **registrar or clerk** of that jurisdiction (or `platform_admin`) reviews the request, with the licences that the person has shown, then `POST .../registration-requests/:requestId/approve` or `deny`.
4. With the approval the number (never a name) is on the roll. In a poll the person can vote once the roll is frozen and the window is open; in a civic vote once the roll is on L1 and the vote has started.

In a **poll** officers may also put a number on the roll themselves, in the back office (kiosk / clerk desk). In a **civic vote** only the person’s own device can make the entry, and vote with it.

### When the roll closes, and what the voter is told

**A civic vote** takes new people until `ROLL_CLOSES_BEFORE_SECONDS` before its `startTime` (an hour; 2 minutes on the practice chain). Then the whole roll goes to L1 at once. From there on requests, approvals and new devices are refused with `409 ROLL_CLOSED`. Somebody can still be taken off until two thirds of that time are over (`ROLL_FINAL` after that). On the first contract registration is open until the start itself, and each approval goes to L1 within some seconds. **A poll** takes people until its roll is frozen (`ROLL_FROZEN`).

`GET /api/elections/:id` returns `me.rollStage`, so that the register page says what is true:

| `rollStage` | Meaning |
| --- | --- |
| `on_l1` | On the roll that is on L1. The person can vote once voting opens. |
| `waiting_l1` | Approved. The roll goes to L1 when registration has closed (first contract: at the next tick). |
| `approved` | On the site's roll (polls, and civic votes that are not on L1 yet). |
| `pending` | Waiting for a registrar or clerk. |
| `too_late` | Asked or approved, but registration closed before the place reached L1. |
| `closed` / `disqualified` / `not_registered` | As named. |

`me.rollClosesAt` is the time. The page of the vote in the office shows how many people are admitted, how many wait for a decision, and when registration closes.

### Bulk roll tools (registrar or clerk of the jurisdiction)

- **Eligibility list.** `POST /api/elections/:id/roll/eligibility-list` `{ list, dryRun, replace }`
  takes a pasted CSV or one entry per line: email addresses or external voter ids. Voter ids are
  stored only as `keccak256(id)` and match a person whose registrar `personKeyHash` is the same
  hash. The default is a dry run that returns counts, invalid lines and how many waiting requests
  it would approve; `dryRun: false` saves it and approves those requests. A later request from a
  listed person is approved at once (`201 PRE_APPROVED`). `.../eligibility-list/invite` emails each
  listed address once with a link to `/register?election=…`. The explorer records counts only.
- **Copy a roll.** `POST /api/elections/:id/roll/copy-from` `{ sourceElectionId, dryRun }` takes over the
  people of an earlier election of the same jurisdiction who opted in
  (`POST /api/me/roll-carryover { optIn: true }`) or who are on the new election's eligibility list.
  Poll: their commitments are copied, and they are on the roll. Civic vote: every vote needs a new entry, so they
  are approved in advance (`inAdvance: true`) and get a notice to confirm with their passkey. Ballots are never read.
- **Bulk review.** `POST /api/elections/:id/roll/bulk` `{ action: approve | deny, filter, requestIds, dryRun }`
  with filters `onEligibilityList`, `hasCredential` and `requestedBefore`. Dry run first.
  Lost-device requests are never in a bulk action.

Every approval keeps `reviewedBy` (the officer, marked "bulk" or "eligibility list") and an
explorer `register` event, as for a single approval. For a civic vote that event does not have the entry in it:
together with its time that would tell who came when.

### "I lost my device"

The right to vote is in the passkey. In a civic vote a passkey that is synced to another device of the same person votes
there as well, and nothing is lost; a poll needs the browser in which they registered. If the passkey is gone, so is the
number on the roll, and a plain request is refused (`ALREADY_REGISTERED`). Then, **before registration closes only**:

1. The voter signs in another way (email) and creates a new passkey on the new device.
2. `POST /api/elections/:id/roll/recovery/start` emails a 6-digit code to the primary address
   (15 minutes, 5 tries, one use). Without a mail service this does not work (`503 MAIL_DISABLED`).
3. `POST /api/elections/:id/roll/recovery` `{ identityCommitment, code }` stores a request of
   kind `recovery` with the old and new commitments (`202`). Nothing changes yet.
4. A registrar or clerk reviews it like any request (credentials are listed) and approves it one
   by one. Approval is one step: the old commitment is disqualified (reason code 4,
   `DUPLICATE_IDENTITY`, evidence hash of the request id), the new one is added, and the
   person's link moves to it. To L1 goes only the new one (first contract: both).

Trade-off: anyone who controls both the person's account and their email can ask to move
their vote to a device they hold. The officer approval is the check; offices should ask
for ID again, as for a first registration. The officer sees the old and new commitments and the
person (as for any registration), never a ballot. After the roll closes there is no recovery.

---

## Credential provider (manual today)

`GET /api/config` `identity.credentialProvider.mode` is `manual` until `CREDENTIAL_PROVIDER_SECRET` is set (then `manual+webhook`). A later DMV / AAMVA / national-eID system should `POST /api/integrations/credentials/status` with that secret (header `x-zk-voting-provider-secret` or `Authorization: Bearer`) and `{ civicIdHash | fingerprint | methodId, status, expiresAt, reason }`. The Person model does not change. Unset secret → `501 CREDENTIAL_PROVIDER_MANUAL`.

---

## HTTP

```
GET  /api/identity/methods
GET  /api/config                      (identity.methods, identity.credentialProvider, auth.*: what this site offers here and now)

POST /api/auth/email/start
POST /api/auth/web3/challenge
POST /api/auth/web3/login
POST /api/auth/smart-card/challenge   (mock only)
POST /api/auth/smart-card/login       (mock only)
POST /api/auth/civic-id/login
POST /api/auth/passkey/login/begin
POST /api/auth/passkey/login/finish
POST /api/auth/mfa/email
POST /api/auth/mfa/resend
POST /api/auth/mfa/verify
GET  /api/auth/mfa/status
POST /api/auth/logout

POST /api/identity/email/start
POST /api/identity/web3/challenge
POST /api/identity/web3/verify
POST /api/identity/smart-card/challenge  (mock only)
POST /api/identity/smart-card/verify     (mock only)
POST /api/identity/civic-id/verify       (mock only)

GET  /api/me/identity
GET  /api/me/emails
POST /api/me/emails/primary          ({ id } or { email }; exactly one primary)
DELETE /api/me/emails/:id            (not the primary — PRIMARY_REQUIRED)
GET  /api/me/passkeys
DELETE /api/me/passkeys/:credentialId
GET  /api/me/eth-accounts
POST /api/me/eth-accounts            (signature required)
POST /api/me/eth-accounts/active
GET  /api/me/credentials
POST /api/me/pin/keypad             ({ purpose: setup | verify | vote }; vote/verify scramble digits)
POST /api/me/pin                    (set or change; currentPin unless pinResetGranted)
POST /api/me/pin/verify             ({ pin, purpose: vote } → one-use pinToken)
POST /api/me/pin/forgot             (signed in; code by email)
POST /api/pin/forgot                ({ email }; code by email, then set a new PIN)

GET  /api/elections/:id/registration-requests
POST /api/elections/:id/register     (voter → 202 pending; officer → 201 on the roll)
POST /api/elections/:id/registration-requests/:requestId/approve
POST /api/elections/:id/registration-requests/:requestId/deny
GET  /api/elections/:id/roll/eligibility-list          (counts only)
POST /api/elections/:id/roll/eligibility-list          ({ list, dryRun=true, replace })
POST /api/elections/:id/roll/eligibility-list/invite   (emails each listed address once)
POST /api/elections/:id/roll/copy-from                 ({ sourceElectionId, dryRun=true })
POST /api/elections/:id/roll/bulk                      ({ action, filter, requestIds, dryRun=true })
POST /api/elections/:id/roll/recovery/start            (voter; emails a code)
POST /api/elections/:id/roll/recovery                  (voter; { identityCommitment, code })
POST /api/me/roll-carryover                            ({ optIn })

GET  /api/office/credentials         (clerk / registrar)
GET  /api/persons/:id/identity
POST /api/persons/:id/person-key      (registrar)
POST /api/persons/:id/methods         (registrar; type email | web3 | smart_card | civic_id | passkey)
POST /api/persons/:id/methods/:methodId/review
POST /api/persons/:id/methods/:methodId/revoke
POST /api/integrations/credentials/status   (provider secret; 501 until configured)
```

Passkey begin/finish stay under `/api/auth/passkey/*`. Wallet **login** is `/api/auth/web3/*`. Identity **bind** routes stay under `/api/identity/*` so registration cannot be confused with returning-user login.

---

## Privacy

**Nothing of a person is on chain.** L1 has the roll of a civic vote as a list of numbers, and one nullifier for each ballot, which nobody can match with them.

Public ballot rows of polls are `{ nullifier, ballotHash, electionId, relayer }`. No `userId`, no choice, no identity commitment, no active ETH address on the vote; they appear hourly ([`BLOCK_EXPLORER.md`](./BLOCK_EXPLORER.md#hourly-disclosure-polls)). Numbers of licences and passports never appear in the site's data. For officials: [`how_voters_privacy_is_protected.md`](./how_voters_privacy_is_protected.md).
