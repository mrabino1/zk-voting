# Person identity

**NOT FOR PROFIT** — civic public good. Not a commercial product. See [`/NOT_FOR_PROFIT.md`](../NOT_FOR_PROFIT.md).

A **person** is one Node user. They are uniquely identified. They may prove who they are with **email**, an **Ethereum wallet** (signature verification), a **smart-card reader** (PIV, CAC, national eID), a **driver’s license or passport** (hashed civic ID), or a **passkey**. Several Ethereum addresses may be **internally verified** (each extra address must **sign a challenge**). **Exactly one** Ethereum address is **active**. A person may bind **multiple** smart cards and **multiple** driver’s licenses / passports. Civil officers inspect each card or license and **revoke** it when that civil registration has expired. A later third-party DMV / eID connector can POST the same status; until then review is **manual**.

**Every sign-in path completes with email MFA** (a 6-digit code sent by **AWS SES**). Dev login on a local host can skip MFA. `NODE_ENV=test` skips MFA on non-email factors unless `REQUIRE_EMAIL_MFA=1` so existing passkey/web3 tests stay green.

The vote Merkle leaf is still an **identity commitment**. It is never the active address, never a name, never a credential id, and never a license or passport number.

This Node does **not** store passport or license **images** or **full document numbers**. Civic ID is a keccak hash of `kind|issuer|normalizedNumber`. It is **not** court-ready commercial identity verification.

```
Person (one Node user)
  ├── authMethods[]     email | web3 | smart_card | civic_id | passkey
  ├── emails[]          up to 5; exactly one `primary` when any exist
  ├── email             MFA/SES default = the primary address
  ├── credentials[]     up to 5 WebAuthn passkeys (any of them can sign in)
  ├── smart cards[]     up to 5; each has status active | revoked | expired
  ├── civic IDs[]       up to 5 driver’s licenses / passports (hash only)
  ├── ethAccounts[]     many signature- or registrar-verified addresses
  ├── activeEthAddress   exactly one (or none until the first address is verified)
  └── pinHash            scrypt of a 4–8 digit vote PIN (never stored in the clear)
```

---

## Uniqueness

| Binding | Rule |
| --- | --- |
| Authenticator (email, credential id, wallet, card fingerprint, civic-id hash) | Belongs to at most one person (`METHOD_OWNED`). |
| Emails per person | At most **5** (`EMAIL_CAP`). Exactly one is `primary` whenever any email exists. |
| Passkeys per person | At most **5** (`PASSKEY_CAP`). Any of them can complete WebAuthn login. |
| Ethereum address | Belongs to at most one person (`ADDRESS_OWNED`). Self-service adds require a wallet signature (`SIGNATURE_REQUIRED`). |
| Smart card / civic ID | Belongs to at most one person (`METHOD_OWNED`). Up to **5** live smart cards and **5** live licenses/passports (`SMART_CARD_CAP` / `CIVIC_ID_CAP`). Revoked or expired slots can be replaced. |
| Optional registrar `personKeyHash` | keccak256 of a civil-file token. Unique (`PERSON_KEY_OWNED`). The Node stores the hash, never a legal name. |

Signing a Web3 challenge with a wallet that is **already a web3 auth method** logs that person in (`POST /api/identity/web3/verify` still does this as a bind+session side effect, then MFA when required). Dedicated returning-user login is `POST /api/auth/web3/challenge` then `POST /api/auth/web3/login`. Signing a wallet that is only on someone else’s **internal** `ethAccounts` list does **not** register you as them on the bind route; it returns `ADDRESS_OWNED`. The login route resolves that address to the bound Person when you control the key.

---

## Email MFA (AWS SES)

1. First factor succeeds (email address, Ethereum signature, smart-card mock/attest, civic-id hash, or passkey).
2. If the person has no email yet, the client collects one (`POST /api/auth/mfa/email`).
3. The Node emails a 6-digit code via **SESv2** (`SES_FROM_ADDRESS` + `AWS_REGION`, default AWS credential chain).
4. `POST /api/auth/mfa/verify` `{ code }` sets the session cookie. The pending MFA cookie is `zk-voting.mfa` (10 minutes, 5 attempts).

When `SES_FROM_ADDRESS` and `AWS_REGION` are set, `requireEmailMfa` is on for production. Tests default it off (capture mailer still drives the **email** first-factor path, which always uses OTP). `REQUIRE_EMAIL_MFA=1` forces MFA in tests.

Dev login (`ALLOW_DEV_LOGIN`) never requires MFA.

---

## Vote PIN

Every person sets a **4–8 digit vote PIN** while they set up their profile. It is not a sign-in password. The Node stores a **scrypt hash**, never the digits. Weak values (all the same digit, straight sequences) are rejected.

**At ballot submit** the person taps that PIN on a phone keypad (3×3 with 0 at the bottom). The **geometry stays the same**; the **digits on the keys are shuffled for that person and challenge** so a watcher cannot copy a tap pattern. Keyboard typing and paste are disabled in the UI.

**Change anytime** with the current PIN (`POST /api/me/pin` `{ pin, currentPin, confirmPin }`).

**Forgot PIN** is the same idea as forgot password: email MFA, then set a new PIN on the standard keypad.

1. Signed in: `POST /api/me/pin/forgot`. Signed out: `POST /api/pin/forgot` `{ email }`.
2. SES 6-digit code (`purpose: pin-reset`).
3. `POST /api/auth/mfa/verify` `{ code }` grants a short PIN-reset window (`pinResetGranted`).
4. `POST /api/me/pin` `{ pin, confirmPin }` — current PIN is not required during that window.

A **signed-in** `POST /api/elections/:id/vote` requires a one-use `pinToken` from `POST /api/me/pin/verify` `{ pin, purpose: "vote" }`. Missing PIN is `403 PIN_REQUIRED`. Missing token is `403 PIN_TOKEN_REQUIRED`. Relays without a session (existing Node tests / demo accepts) are unchanged.

---

## How each method binds and logs in

### Email (username)

**Register:** `POST /api/identity/email/start` `{ email, handle? }` → SES code → `POST /api/auth/mfa/verify`. The first address becomes **primary**. Further addresses (up to 5) are added the same way while signed in.

**Login:** `POST /api/auth/email/start` `{ email }` → SES code to **that** address → verify. Unknown emails are `404 UNKNOWN_CREDENTIAL` (does not create a person).

**Primary:** `POST /api/me/emails/primary` `{ id }` or `{ email }` makes that bound address primary and clears the previous one. `DELETE /api/me/emails/:id` cannot remove the primary (`PRIMARY_REQUIRED`); set another primary first. `GET /api/me/emails` and `GET /api/me` / `GET /api/me/identity` list every address and which is primary.

Login/MFA after passkey, wallet, smart card, or civic ID, and the Terms PDF, send to the **primary** address by default. Caps are code constants (`MAX_EMAILS_PER_PERSON = 5`); no extra env vars.

### Web3 wallet

**Register / bind**

1. `POST /api/identity/web3/challenge` `{ address }` → SIWE-like bind message (nonce stored on the Node).
2. Wallet `personal_sign`s that message.
3. `POST /api/identity/web3/verify` `{ address, signature }` reconstructs the message from the **stored** challenge (the client message is not trusted).
4. Adds `web3` auth method **and** an internally verified ETH account (signature is the verification). First account becomes active. Then email MFA when required.

Further wallets while signed in: `POST /api/identity/web3/challenge` then `POST /api/me/eth-accounts` `{ address, signature }`. Unsigned `POST /api/me/eth-accounts` is `SIGNATURE_REQUIRED`. A registrar may still attest an address with `POST /api/persons/:id/eth-accounts` (`verifiedBy: registrar`).

**Login (returning user)**

1. `POST /api/auth/web3/challenge` `{ address }` → SIWE-like **login** message (different text from bind; stored nonce).
2. Wallet `personal_sign`s that message.
3. `POST /api/auth/web3/login` `{ address, signature }` verifies against the stored message and resolves the Person who already has that web3 method or verified ETH address. Unknown wallets are `404 UNKNOWN_CREDENTIAL` — login does not create a person. Then email MFA when required.

### Smart-card reader

Kiosk or clerk desk. Fingerprint is a hex digest or keccak256 of a PEM. Live X.509 path verification is **not** in this Node build.

- Self-service mock: `{ mock: true }` only when `ALLOW_SMART_CARD_MOCK=1` or `NODE_ENV=test`.
- Production: registrar `POST /api/persons/:id/methods` `{ type: "smart_card", fingerprint, expiresAt? }`.
- Returning-user login: `POST /api/auth/smart-card/challenge` then `POST /api/auth/smart-card/login` (does not create a person), then email MFA. **Revoked or expired cards are `403 CREDENTIAL_REVOKED` / `CREDENTIAL_EXPIRED`.**
- Officers list every card at `GET /api/office/credentials` and revoke with `POST /api/persons/:id/methods/:methodId/revoke`.

### Driver’s license or passport (`civic_id`)

Socially certified photo ID. Hash only: `keccak256(utf8("zk-voting:civic_id:v1|{kind}|{issuer}|{number}"))`.

- Kinds: `drivers_license` | `passport`.
- Self-service mock: `{ mock: true }` when `ALLOW_CIVIC_ID_MOCK=1` (or smart-card mock / tests).
- Production: registrar attest. The registrar may send `documentNumber` and `expiresAt`; the Node hashes the number and **does not persist** it.
- Login: `POST /api/auth/civic-id/login` `{ kind, issuer, documentNumber }` recomputes the hash. Then email MFA. Revoked or expired documents cannot sign in.
- A person may hold several licenses (for example an old state and a new state). Officers revoke the expired one by hand until a provider is configured.

### Passkey

WebAuthn resident credential. A person may register **up to 5** passkeys (`PASSKEY_CAP` on the 6th). `POST /api/auth/passkey/register/begin` then `finish` records a `passkey` auth method, then MFA when required. Returning users call `POST /api/auth/passkey/login/begin` then `finish` with **any** of their credentials. `GET /api/me/passkeys` lists them; `DELETE /api/me/passkeys/:credentialId` unbinds one. See [`PASSKEYS.md`](./PASSKEYS.md).

---

## Election registration (request → civil approval)

Identifying a person (email, passkey, wallet, card, license) is **not** the same as being on an election roll.

1. The person signs in and `POST /api/elections/:id/register` `{ identityCommitment }`.
2. If they are not a clerk/registrar of that election’s jurisdiction, the Node stores a **pending** request (`202 PENDING_REVIEW`) and does **not** insert the Merkle leaf.
3. A **registrar or clerk** of that jurisdiction (or `platform_admin`) reviews the request, including each smart card and driver’s license, then `POST .../registration-requests/:requestId/approve` or `deny`.
4. Approve inserts the identity commitment (never a name). The voter may then cast a ballot once the roll is frozen and the window is open.

Officers may still insert a commitment immediately from the back office (kiosk / clerk desk). That path is the civil actor acting, not self-service.

### When the roll closes, and what the voter is told

A civic vote on L1 takes new voters only until its `startTime`. From then on the Node refuses
new requests, approvals and officer inserts with `409 ROLL_CLOSED`, and the rollup tick freezes
the Node roll too. `GET /api/elections/:id` returns `me.rollStage` so the register page says what
is true:

| `rollStage` | Meaning |
| --- | --- |
| `on_l1` | The commitment is in a `registerVoters` call on L1. The voter can vote once voting opens. |
| `waiting_l1` | Approved here; the Node sends it to L1 at the next tick, before voting opens. |
| `approved` | On the Node roll (polls, and civic votes not yet published). |
| `pending` | Waiting for a registrar or clerk. |
| `too_late` | Approved or requested, but voting opened before it reached L1. |
| `closed` / `disqualified` / `not_registered` | As named. |

The voter's notice for a civic vote says "Approved — waiting to be sent to L1", never just
"registered". Officers see the count of approvals not yet on L1 and of waiting requests in the
Guardians and tally panel, with a warning in the last 24 hours before voting opens.

### Bulk roll tools (registrar or clerk of the jurisdiction)

- **Eligibility list.** `POST /api/elections/:id/roll/eligibility-list` `{ list, dryRun, replace }`
  takes a pasted CSV or one entry per line: email addresses or external voter ids. Voter ids are
  stored only as `keccak256(id)` and match a person whose registrar `personKeyHash` is the same
  hash. The default is a dry run that returns counts, invalid lines and how many waiting requests
  it would approve; `dryRun: false` saves it and approves those requests. A later request from a
  listed person is approved at once (`201 PRE_APPROVED`). `.../eligibility-list/invite` emails each
  listed address once with a link to `/register?election=…`. The explorer records counts only.
- **Copy a roll.** `POST /api/elections/:id/roll/copy-from` `{ sourceElectionId, dryRun }` re-uses
  identity commitments from an earlier election of the same jurisdiction for people who opted in
  (`POST /api/me/roll-carryover { optIn: true }`) or who are on the new election's eligibility list.
  Only the commitment is copied; ballots are never read.
- **Bulk review.** `POST /api/elections/:id/roll/bulk` `{ action: approve | deny, filter, requestIds, dryRun }`
  with filters `onEligibilityList`, `hasCredential` and `requestedBefore`. Dry run first.
  Lost-device requests are never in a bulk action.

Every approval keeps `reviewedBy` (the officer, marked "bulk" or "eligibility list") and an
explorer `register` event, as for a single approval.

### "I lost my device"

The vote identity comes from the passkey's PRF output, so a lost passkey means a lost identity
commitment, and the plain request path is closed once a person is on the roll
(`ALREADY_REGISTERED`). Recovery, before the roll closes only:

1. The voter signs in another way (email), creates a new passkey on the new device.
2. `POST /api/elections/:id/roll/recovery/start` emails a 6-digit code to the primary address
   (15 minutes, 5 tries, one use).
3. `POST /api/elections/:id/roll/recovery` `{ identityCommitment, code }` stores a request of
   kind `recovery` with the old and new commitments (`202`). Nothing changes yet.
4. A registrar or clerk reviews it like any request (credentials are listed) and approves it one
   by one. Approval is one step: the old commitment is disqualified (reason code 4,
   `DUPLICATE_IDENTITY`, evidence hash of the request id), the new one is added, and the
   person's link moves to it. On L1 both go out through the next roll sync.

Trade-off: anyone who controls both the person's Node account and their email can ask to move
their vote identity to a device they hold. The officer approval is the check; offices should ask
for ID again, as for a first registration. The officer sees the old and new commitments and the
person (as for any registration), never a ballot. After the roll closes there is no recovery.

---

## Credential provider (manual today)

`GET /api/config` `identity.credentialProvider.mode` is `manual` until `CREDENTIAL_PROVIDER_SECRET` is set. A later DMV / AAMVA / national-eID system should `POST /api/integrations/credentials/status` with that secret and `{ civicIdHash | fingerprint | methodId, status, expiresAt, reason }`. The Person model does not change. Unset secret → `501 CREDENTIAL_PROVIDER_MANUAL`.

---

## HTTP

```
GET  /api/identity/methods
GET  /api/config                      (identity.methods, identity.credentialProvider, auth.emailLogin, auth.requireEmailMfa, auth.emailMfaVendor=ses)

POST /api/auth/email/start
POST /api/auth/web3/challenge
POST /api/auth/web3/login
POST /api/auth/smart-card/challenge
POST /api/auth/smart-card/login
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
POST /api/identity/smart-card/challenge
POST /api/identity/smart-card/verify
POST /api/identity/civic-id/verify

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
POST /api/me/pin/forgot             (signed in; SES code)
POST /api/pin/forgot                ({ email }; SES code, then set a new PIN)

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
POST /api/persons/:id/methods         (registrar; type email | web3 | smart_card | civic_id | passkey)
POST /api/persons/:id/methods/:methodId/review
POST /api/persons/:id/methods/:methodId/revoke
POST /api/integrations/credentials/status   (provider secret; 501 until configured)
```

Passkey begin/finish stay under `/api/auth/passkey/*`. Wallet **login** is `/api/auth/web3/*`. Identity **bind** routes stay under `/api/identity/*` so registration cannot be confused with returning-user login.

---

## On chain

`smart-contracts/src/PersonRegistry.sol` — `personId` is `bytes32` (never a name). `verifyAddress` / `setActive` are registrar/admin. Globally unique via `personOf[account]`. Not a substitute for `VoterRegistry`; it only answers which EOA or smart account this person is using for gasless ops.

---

## Privacy

Public ballot rows remain `{ nullifier, ballotHash, electionId, relayer }`. No `userId`, no choice, no identity commitment, no active ETH address on the vote. Hourly disclosure is unchanged ([`ARCHITECTURE.md`](./ARCHITECTURE.md)). Civic document numbers never appear in `zk-voting.json`. Commander brief: [`how_voters_privacy_is_protected.md`](../how_voters_privacy_is_protected.md).
