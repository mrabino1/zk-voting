# ZK-Voting bot API

> NOT FOR PROFIT — civic public good. Not a commercial product. No token. No fees to voters.

A person signs in at `/me` and creates one or more API keys. An external bot reads this guide, `GET /api`, or `GET /api/openapi.json`, then calls the JSON API with a key. The key can use the routes below, up to its level and the roles that person already holds.

## Authentication

Send either header:

- `Authorization: Bearer rk_…`
- `X-Api-Key: rk_…`

The secret is displayed once, in the create response, and cannot be shown again. Only a SHA-256 hash is stored. Revoked and expired keys receive `401`. A read-only key that calls a write receives `403` with `code` `API_KEY_SCOPE`.

Create and revoke from the profile while the browser session is signed in:

```http
POST /api/me/api-keys
Content-Type: application/json
Cookie: zk-voting.sid=…

{ "name": "assistant", "level": "read", "expiresIn": "30d" }
```

`level` is `read`, `voter`, or `officer`. `expiresIn` is `7d`, `30d`, `90d`, `180d`, `365d`, or `never`. The default expiration is `30d`. The default level is `read`. An API key cannot call `POST /api/me/api-keys`. A voter or officer key can revoke with `DELETE /api/me/api-keys/:id`.

Creating a key sends the transactional template `api_key.created` to the account contact email, or the primary email when no contact email is set. The message says an API key was created. If the person did not create it, they contact support as soon as possible at `/feedback` and revoke the key on `/me`. The email does not contain the API key.

## Levels

- `read` (Read-only). GET and HEAD, plus receipt and outcome verification. Cannot create, vote, register, email, or change a profile.
- `voter` (Voter). Read-only plus this person’s own actions: contact email, vote PIN, registration request, ballot submit, identity methods, notifications, feedback, and outcome subscriptions.
- `officer` (Officer). Voter plus the clerk, registrar, disqualification officer, tally operator, election staff, and platform admin routes this account is already allowed to call. A key does not add a role the person does not hold.

WebAuthn ceremonies need a WebAuthn client. Email and Ethereum sign-in can be completed by a bot that can read mail or sign. A personal API key is the path that skips that ceremony. Sign-in routes refuse an API key so a key cannot mint a browser session.

## Identifiers

Path parameters named `id`, `partyId`, `requestId`, `methodId`, and `electionId` are UUIDs. A sequential integer is rejected with `400` and `code` `ID_NOT_UUID`. Counting `1`, `2`, `3` would reveal how many people, contests, keys, or other records exist.

The numeric `localElectionId` (the poll circuit’s uint256) and a civic vote’s `rollupElectionId` on L1 are fields inside the election object. Neither is a path id. Human short links `/v/{code}` and `/e/{code}` redirect to `/vote/{uuid}` and are not accepted on `/api/elections/:id`.

These path values are not record counts: `questionId` and `optionId` are ballot labels, `guardians/:index` is a ceremony slot, `/api/mail/templates/:id` is a template name, and `/api/pages/:slug` is a public page slug. A new jurisdiction is assigned a UUID.

## Calling the API

```bash
curl -sS \
  -H "Authorization: Bearer $ZK_VOTING_API_KEY" \
  -H "Accept: application/json" \
  "$ORIGIN/api/me"
```

JSON errors look like `{ "error": "…", "nfp": true, "code": "…" }`. Successful JSON includes `"nfp": true`. Ballot choice is never a response field. Public turnout publishes hourly from the first ballot, after the hour closes, the disclosure delay elapses, and the block meets the floor.

Machine-readable copies:

- `GET /api/openapi.json`
- `GET /api/llms.txt`
- `GET /api?format=json`
- Repo guide: `docs/BOT_API.md`

## Routes

### Status

- `GET /health` (key read). Process health, writer mode, chain id, and the hourly disclosure window.
- `GET /api/health` (key read). Same payload as GET /health.
- `GET /api/config` (key read). Public Node configuration: voting hostname, chain, polls flag, identity caps, ballot types, receipt portal, and outcome portal.
### Documentation

- `GET /api` (key read). Human documentation for this bot API. Send Accept: application/json, or ?format=json, for a machine index of the same routes.
- `GET /api/openapi.json` (key read). OpenAPI 3 description of every route listed here.
- `GET /api/llms.txt` (key read). Plain-text guide for a language model that will call this API.
- `GET /llms.txt` (key read). Same plain-text guide as GET /api/llms.txt.
### Sign-in

- `POST /api/auth/passkey/register/begin` (API key refused). Begin WebAuthn registration. An API key is refused here. A bot that already has a key does not need this ceremony. Body: handle, acceptedTerms.
- `POST /api/auth/passkey/register/finish` (API key refused). Finish WebAuthn registration and start email MFA when MFA is on. Body: WebAuthn credential, handle, email.
- `POST /api/auth/passkey/login/begin` (API key refused). Begin WebAuthn sign-in. Body: handle.
- `POST /api/auth/passkey/login/finish` (API key refused). Finish WebAuthn sign-in. Sets the session cookie after MFA.
- `POST /api/auth/web3/challenge` (API key refused). Issue a sign-in challenge for a bound Ethereum address. Body: address.
- `POST /api/auth/web3/login` (API key refused). Submit the Ethereum signature for that challenge. Body: address, signature.
- `POST /api/auth/email/start` (API key refused). Start email sign-in. The one-time code arrives by transactional email. Body: email.
- `POST /api/auth/smart-card/challenge` (API key refused). Issue a smart-card sign-in challenge.
- `POST /api/auth/smart-card/login` (API key refused). Complete smart-card sign-in.
- `POST /api/auth/civic-id/login` (API key refused). Sign in with a hashed driver license or passport already bound to the person.
- `GET /api/auth/mfa/status` (API key refused). Whether this sign-in still waits for a code by email, and whether one was sent.
- `POST /api/auth/mfa/email` (API key refused). Send or confirm the email factor during sign-in.
- `POST /api/auth/mfa/resend` (API key refused). Resend the email one-time code.
- `POST /api/auth/mfa/verify` (API key refused). Verify the email one-time code and receive the session cookie. Body: code.
- `POST /api/auth/logout` (API key refused). End the browser session. An API key is refused here.
- `GET /api/auth/session` (API key refused). Session cookie profile. Prefer GET /api/me with an API key.
### Profile

- `GET /api/me` (key read, signed in). The signed-in person: handle, role, identity summary, jurisdiction grants, and election registration status. Choice is never included.
- `GET /api/session` (key read, signed in). Same payload as GET /api/me.
- `PATCH /api/me/contact-email` (key voter, signed in). Set or clear the contact email used for operator notices and the API-key alert. Body: contactEmail.
- `GET /api/notifications` (key read, signed in). In-app notices for this person, newest first.
- `POST /api/notifications/:id/read` (key voter, signed in). Mark one notice read.
- `GET /api/me/notification-prefs` (key read, signed in). Which kinds of notice also come by email (voting, duties, alerts), and the language they are written in.
- `PUT /api/me/notification-prefs` (key voter, signed in). Choose email or in-app only for each kind of notice, and the notice language. Body: voting, duties, alerts (email | inapp), locale.
### API keys

- `GET /api/me/api-keys` (key read, signed in). List this account’s API keys. The secret is never returned. Revoked and expired keys stay in the list.
- `POST /api/me/api-keys` (API key refused). Create a key from a browser session on /me. Body fields: name, level (read, voter, or officer), expiresIn (7d, 30d, 90d, 180d, 365d, or never; default 30d). The secret is displayed once and cannot be retrieved again. The account email says a key was created and does not include the key. Body: name, level, expiresIn.
- `DELETE /api/me/api-keys/:id` (key voter, signed in). Revoke one of this account’s keys. Later calls with that secret are rejected.
### Vote PIN

- `POST /api/me/pin/keypad` (key voter, signed in). Issue the scrambled phone keypad used to enter the vote PIN.
- `POST /api/me/pin` (key voter, signed in). Set the 4–8 digit vote PIN. Body: pin.
- `POST /api/me/pin/verify` (key voter, signed in). Verify the vote PIN and receive a short-lived pinToken for POST /api/elections/:id/vote. Body: pin.
- `POST /api/me/pin/forgot` (key voter, signed in). Start a PIN reset for the signed-in person. Completes with email MFA.
- `POST /api/pin/forgot` (key voter). Start a PIN reset from an email address. Sends a one-time code. Body: email.
### Identity

- `GET /api/identity/methods` (key read). Identity method types a person may bind: email, passkey, Web3, smart card, driver license, passport.
- `GET /api/me/identity` (key read, signed in). Full identity view for the signed-in person: emails, passkeys, Ethereum addresses, civic credentials. No trapdoor and no PIN.
- `POST /api/identity/email/start` (key voter, signed in). Start binding another email. One email is primary. Cap is 5. Body: email.
- `POST /api/identity/web3/challenge` (key voter, signed in). Challenge used to prove control of an Ethereum address before it is bound. Body: address.
- `POST /api/identity/web3/verify` (key voter, signed in). Bind a signature-verified Ethereum address. Only one address is active. Body: address, signature.
- `POST /api/identity/smart-card/challenge` (key voter, signed in). Challenge for binding a smart card.
- `POST /api/identity/smart-card/verify` (key voter, signed in). Bind a smart card after the reader signs the challenge.
- `POST /api/identity/civic-id/verify` (key voter, signed in). Bind a hashed driver license or passport. Images and full document numbers are not stored.
- `GET /api/me/emails` (key read, signed in). Email methods on this person.
- `POST /api/me/emails/primary` (key voter, signed in). Choose the primary email. Exactly one email is primary. Body: id or email.
- `DELETE /api/me/emails/:id` (key voter, signed in). Remove one email method.
- `GET /api/me/passkeys` (key read, signed in). Passkeys bound to this person, including each credential COSE algorithm. Cap is 5.
- `DELETE /api/me/passkeys/:credentialId` (key voter, signed in). Remove one passkey.
- `GET /api/me/eth-accounts` (key read, signed in). Verified Ethereum addresses and which one is active.
- `POST /api/me/eth-accounts` (key voter, signed in). Submit the signature that binds an Ethereum address. Body: address, signature.
- `POST /api/me/eth-accounts/active` (key voter, signed in). Switch the single active Ethereum address. Body: address.
- `GET /api/me/credentials` (key read, signed in). Smart cards and civic documents on this person.
- `POST /api/persons/:id/person-key` (key officer, signed in). Registrar or clerk binds the person key for someone on their jurisdiction.
- `POST /api/persons/:id/methods` (key officer, signed in). Officer adds an identity method to a person in their jurisdiction.
- `POST /api/persons/:id/eth-accounts` (key officer, signed in). Officer records an Ethereum address on a person. Body: address.
- `POST /api/persons/:id/eth-accounts/active` (key officer, signed in). Officer switches the person’s active Ethereum address. Body: address.
- `GET /api/persons/:id/identity` (key read, signed in). Registrar or clerk reads a person’s identity. A read-only key still needs that officer grant.
- `GET /api/office/credentials` (key read, signed in). Credentials waiting for civil-officer review.
- `POST /api/persons/:id/methods/:methodId/review` (key officer, signed in). Approve or reject a smart card or civic document. Body: decision.
- `POST /api/persons/:id/methods/:methodId/revoke` (key officer, signed in). Revoke an expired card or license. Revocation is an event.
- `POST /api/integrations/credentials/status` (API key refused). Credential-provider status callback. Uses the host provider secret header, not a personal API key. An API key is refused.
### Elections

- `GET /api/elections` (key read). Published elections. Counts follow the hourly disclosure rule.
- `POST /api/elections` (key officer, signed in). Clerk creates an election in a jurisdiction they already serve. Body: title, jurisdictionId, startTime, cutoffTime, questions or ballot, electionType (0 poll, 1 vote; omitted means poll). electionType is immutable.
- `GET /api/elections/:id` (key read). One election. When the caller is signed in, includes that person’s registration status. Choice is never included.
- `PATCH /api/elections/:id` (key officer, signed in). Clerk edits the ballot before the roll is frozen.
- `PUT /api/elections/:id` (key officer, signed in). Same edit as PATCH.
- `DELETE /api/elections/:id` (key officer, signed in). Clerk deletes an unused election. Body confirmTitle must match the saved title. Refused after freeze, registration, a ballot, or publication on the rollup. Body: confirmTitle.
- `GET /api/elections/:id/info` (key read). Voter-facing questions, options, and supporting info.
- `GET /api/elections/:id/info/:questionId/:optionId` (key read). One option and its external links.
- `GET /api/elections/:id/results` (key read). Plurality or IRV results from the final tally. Empty of option counts before tally. A poll may include almost-live hourly choice sums after the results gate. A vote stays empty of those sums. Excluded ballots are not counted.
- `GET /api/elections/:id/summary` (key read). Short public status: state, window, disclosed ballot count, links.
- `GET /api/elections/:id/ballots` (key read). Disclosed ballot proofs for closed hours. Choice is not a field.
- `GET /api/elections/:id/artifacts` (key read). Auditor pack: roots, counts, and public checks. No Node private database.
- `GET /api/elections/:id/tally-key` (key read). Public tally ceremony view. The Node does not return a tally private key.
- `GET /api/elections/:id/staff` (key read, signed in). Election staff list. Caller must already be staff for that election.
- `POST /api/elections/:id/staff` (key officer, signed in). Platform admin approves election staff. Body: handle or userId.
- `DELETE /api/elections/:id/staff` (key officer, signed in). Platform admin revokes election staff. Body: handle or userId.
- `GET /api/elections/:id/registrations` (key read, signed in). Clerk, registrar, or disqualification officer lists the roll and requests.
- `GET /api/elections/:id/registration-requests` (key read, signed in). Clerk or registrar lists registration requests. Filter with ?status=.
- `POST /api/elections/:id/register` (key voter, signed in). Voter asks to join the roll. A registrar or clerk of that jurisdiction must approve. Body: identityCommitment.
- `POST /api/elections/:id/registration-requests/:requestId/approve` (key officer, signed in). Clerk or registrar approves a registration request and inserts the commitment.
- `POST /api/elections/:id/registration-requests/:requestId/deny` (key officer, signed in). Clerk or registrar declines a registration request. Body: reason.
- `POST /api/elections/:id/freeze` (key officer, signed in). Clerk freezes the eligible and disqualification roots.
- `POST /api/elections/:id/vote` (key voter). Submit a ballot. A signed-in voter must send pinToken from POST /api/me/pin/verify. The body is a proof plus ciphertext. Choice is not a public field. A second ballot for the same nullifier is rejected unless re-vote is enabled. When it is on, the replacement is counted only in the final tally, and a published poll block stays as first published. A read-only key is refused. Body: proof, public inputs, ciphertext, pinToken, identityCommitment when an external party is active.
- `GET /api/elections/:id/proxies` (key read). Proxy voting settings (off by default; not a secret ballot from the proxy), counts, the appointment list when the election makes it public (always for its clerk and registrars), and your own appointments when signed in.
- `POST /api/elections/:id/proxies` (key voter, signed in). A member on the roll appoints another member on the same roll as their proxy. The proxy must accept. No chains; a proxy holds at most maxPerProxy. Refused once the member took their own vote pass or after the appointment deadline. Body: proxy (handle or email).
- `POST /api/elections/:id/proxies/:appointmentId/accept` (key voter, signed in). The named proxy accepts. The proxy then takes the member's vote pass with POST /vote-pass and onBehalfOf.
- `POST /api/elections/:id/proxies/:appointmentId/decline` (key voter, signed in). The named proxy declines.
- `POST /api/elections/:id/proxies/:appointmentId/revoke` (key voter, signed in). The member who appointed the proxy revokes it, any time before the proxy takes the vote pass.
- `POST /api/elections/:id/proxies/:appointmentId/office-revoke` (clerk or registrar, signed in). An election officer revokes a proxy appointment. The reason is kept on the record; its hash goes on the explorer. Body: reason.
- `POST /api/elections/:id/disqualify` (key officer, signed in). Disqualification officer applies a coded reason and an evidence hash. Body: identityCommitment, reasonCode, evidenceHash.
- `POST /api/elections/:id/disqualify/revoke` (key officer, signed in). Disqualification officer records a revocation event.
- `POST /api/elections/:id/revoke` (key officer, signed in). Same revocation event as /disqualify/revoke.
- `GET /api/elections/:id/envelopes` (key read, signed in). Tally operator reads encrypted envelopes after cutoff. Plaintext choice is not stored.
- `POST /api/elections/:id/guardians` (key officer, signed in). Tally operator enrolls a guardian in the opens-ballots ceremony. Non-production cryptography.
- `POST /api/elections/:id/guardians/deals` (key officer, signed in). Tally operator posts a guardian deal.
- `GET /api/elections/:id/guardians/:index/inbox` (key read). Encrypted shares addressed to one enrolled guardian index.
- `POST /api/elections/:id/guardians/partials` (key officer, signed in). Tally operator submits partial decryptions of the full aggregate after cutoff.
- `POST /api/elections/:id/choice-blocks/partials` (key officer, signed in). Tally operator submits partial decryptions for one published poll hour block. A vote has no block. The response is the guardian index and the block id. Body: blockId, index, partials tagged for that block aggregate.
- `POST /api/elections/:id/tally` (key officer, signed in). Tally operator posts the tally after cutoff. Invented counts that do not match opened ballots are rejected for opens-ballots.
### Rollup

- `GET /api/elections/:id/rollup` (key read). A civic vote on ZkVotingRollup: L1 status, guardians and their commitments, the final sum once closed, and the certified totals.
- `GET /api/elections/:id/rollup/ballot-context` (key read). What a browser needs to encrypt a ballot: L1 election id, chain id, rollup address, joint key, options.
- `GET /api/elections/:id/rollup/receipts/:nullifier` (key read). Where a ballot is: pending, committed or settled on L1 (batch number and transaction), or rejected.
- `POST /api/elections/:id/rollup/receipts` (key read). The same, with the nullifier in the body so it does not end up in a web address or a log. Body: { nullifier }. This is what the site uses.
- `POST /api/elections/:id/rollup/prepare` (clerk or tally_operator, signed in). Set the guardian threshold and the anonymity floor of a civic vote before it is published. Body: threshold, minBallots.
- `POST /api/elections/:id/rollup/guardians` (tally_operator, signed in). Before the vote is published: enroll a guardian by Baby Jubjub identity key, or invite one by email (they make their key in the browser at /guardian/:id). Body: label, identityKey [x, y] | email.
- `GET /api/elections/:id/rollup/guardians/roster` (tally_operator or clerk, signed in). Guardian roster with invite status, deadlines and the audit trail of enrolments, removals and replacements.
- `PUT /api/elections/:id/rollup/guardians/schedule` (tally_operator or clerk, signed in). Set the guardian deadlines (register, commit, receive, decrypt) as unix seconds or ISO dates. Body: deadlines { register, commit, receive, decrypt }.
- `DELETE /api/elections/:id/rollup/guardians/:index` (tally_operator, signed in). Remove a mis-enrolled guardian before the vote is published. Later guardians move up one number. Audited. Body: reason.
- `PUT /api/elections/:id/rollup/guardians/:index` (tally_operator, signed in). Replace who holds a guardian seat before the vote is published: a new identity key or a new email invite. Audited. Body: identityKey [x, y] | email, label, reason.
- `POST /api/elections/:id/rollup/guardians/:index/reinvite` (tally_operator, signed in). Send a fresh invite link to an invited guardian. The old link stops working.
- `POST /api/elections/:id/rollup/guardians/accept` (key voter, signed in). Accept a guardian invite (single-use token from the invite link). The account becomes the guardian of that one seat. Body: token.
- `GET /api/elections/:id/rollup/guardians/me` (key voter, signed in). The guardian seats the signed-in account holds in this vote, with the deadlines.
- `POST /api/elections/:id/rollup/guardians/:index/key` (guardian of this seat or tally_operator, signed in). Register the public identity key for a guardian seat before the vote is published. Body: identityKey [x, y].
- `POST /api/elections/:id/rollup/guardians/:index/received` (guardian of this seat or tally_operator, signed in). Report that this guardian checked the key-ceremony shares addressed to them. Body: disputes.
- `POST /api/elections/:id/rollup/publish` (clerk, signed in). Create the vote on L1 (createElection) with its guardians, threshold, window and anonymity floor.
- `POST /api/elections/:id/rollup/guardians/:index/commit` (guardian of this seat or tally_operator, signed in). Relay a guardian-signed Feldman commitment to L1. The node cannot forge it.
- `POST /api/elections/:id/rollup/mailbox` (guardian of this seat or tally_operator, signed in). Leave a sealed key-ceremony share for another guardian. Only that guardian can open it. Body: from, to, box.
- `GET /api/elections/:id/rollup/mailbox/:index` (guardian of this seat or tally_operator, signed in). The sealed key-ceremony shares addressed to one guardian.
- `POST /api/elections/:id/rollup/disputes/:action` (guardian of this seat or tally_operator, signed in). Relay a guardian-signed key-ceremony dispute to L1: open, complain, reveal or expire.
- `POST /api/elections/:id/rollup/finalize-key` (any guardian of this vote or tally_operator, signed in). Fix the joint key on L1 and send the roll.
- `POST /api/elections/:id/rollup/roll/sync` (registrar or clerk, signed in). Send new registrations and disqualifications to L1 now (the node also does this on its tick until voting opens).
- `POST /api/elections/:id/rollup/close` (key voter, signed in). Close a civic vote on L1 after its cutoff. Anyone may; the node also does this on its tick.
- `POST /api/elections/:id/rollup/guardians/:index/shares` (guardian of this seat or tally_operator, signed in). Relay a guardian's Chaum-Pedersen decryption shares for the final sum. Body: shares.
- `POST /api/elections/:id/rollup/finalize` (key voter, signed in). Compute the totals from public L1 data and have L1 check and certify them. Anyone signed in may; the node also does this on its tick.
### External parties

- `GET /api/elections/:id/parties` (key read). External eligibility parties for an election. Endpoint URLs are included only for staff.
- `POST /api/elections/:id/parties` (key officer, signed in). Election staff registers an external eligibility party. Body: name, mode, operatorHandle.
- `POST /api/elections/:id/parties/check` (key officer, signed in). Staff checks whether a commitment is cleared to cast. Body: identityCommitment.
- `PATCH /api/elections/:id/parties/:partyId` (key officer, signed in). Staff changes a party status. Body: status.
- `GET /api/elections/:id/parties/:partyId/rejections` (key read, signed in). Staff lists party rejections.
- `POST /api/elections/:id/parties/:partyId/reject` (key officer, signed in). Staff or the party operator records a rejection. Body: identityCommitment, reasonCode, evidenceHash.
- `POST /api/elections/:id/parties/:partyId/clear` (key officer, signed in). Staff or the party operator clears a rejection. Body: identityCommitment, evidenceHash.
- `POST /api/elections/:id/parties/:partyId/attest` (key officer, signed in). Staff or the party operator attests a commitment. Body: identityCommitment, expiresAt, evidenceHash.
### Jurisdictions

- `GET /api/jurisdictions` (key read). Jurisdictions on this Node. Officer lists are included only for officers.
- `POST /api/jurisdictions` (key officer, signed in). Platform admin creates a jurisdiction. Body: name, metadataURI. The Node assigns a UUID id; a caller cannot choose it..
- `GET /api/jurisdictions/:id` (key read). One jurisdiction.
- `PUT /api/jurisdictions/:id/l1` (key officer, signed in). Platform admin maps a local jurisdiction to its L1 jurisdiction id on ZkVotingRollup. Empty uses the node default. Body: l1JurisdictionId (0x + 64 hex).
- `GET /api/jurisdictions/:id/roles` (key read, signed in). Officers granted on a jurisdiction. Caller must already be an officer.
- `POST /api/jurisdictions/:id/roles` (key officer, signed in). Platform admin grants clerk, registrar, disqualification officer, tally operator, or election staff. Body: role, handle or userId.
- `DELETE /api/jurisdictions/:id/roles` (key officer, signed in). Platform admin revokes a jurisdiction grant. Body: role, handle or userId.
- `POST /api/admin/roles` (key officer, signed in). Same grant as POST /api/jurisdictions/:id/roles. Body: jurisdictionId, role, handle or userId.
- `POST /api/admin/grant` (key officer, signed in). Alias of POST /api/admin/roles. Body: jurisdictionId, role, handle or userId.
- `GET /api/users` (key read, signed in). Platform admin lists accounts and their jurisdiction grants. A read-only key may list. It cannot change roles.
- `PATCH /api/users/:id` (key officer, signed in). Platform admin sets a role the account is already allowed to grant: voter, observer, clerk, registrar, disqualification_officer, tally_operator, or election_staff. Body: role.
- `GET /api/reason-codes` (key read). Public disqualification reason catalog.
### Pages

- `GET /api/pages` (key read). Published public pages and the shared-contract site view.
- `GET /api/pages/:slug` (key read). One published page.
- `GET /api/site` (key read). Public site record, including pinned contract addresses.
- `GET /api/office/site` (key read, signed in). Clerk reads the office site record.
- `PATCH /api/office/site` (key officer, signed in). Clerk pins shared contract addresses. Environment pins win over the stored site.
- `GET /api/office/pages` (key read, signed in). Clerk lists CMS pages, including drafts they may edit.
- `POST /api/office/pages` (key officer, signed in). Clerk creates a page.
- `GET /api/office/pages/:id` (key read, signed in). Clerk reads one CMS page.
- `PATCH /api/office/pages/:id` (key officer, signed in). Clerk edits a CMS page.
- `DELETE /api/office/pages/:id` (key officer, signed in). Clerk deletes a CMS page.
### Terms

- `GET /api/terms` (key read). Current Terms of Use metadata and whether the caller has accepted this PDF hash.
- `GET /api/terms.pdf` (key read). Terms PDF bytes. SHA-256 is in the X-Pdf-SHA256 header.
- `GET /terms.pdf` (key read). Same Terms PDF as GET /api/terms.pdf.
- `POST /api/terms/view` (key voter). Record that the signed-in person viewed the Terms.
- `POST /api/terms/accept` (key voter, signed in). Accept the current Terms. Acceptance stores the SHA-256 of the PDF bytes. Body: acceptedTerms.
### Feedback

- `GET /api/feedback` (key read). Feedback form limits, categories, and whether the operator inbox is configured.
- `POST /api/feedback` (key voter). Send one feedback message. This is also how a person contacts support. Rate-limited. A read-only key is refused because the call sends mail. Body: category, name, email, message, acceptedTerms.
### Receipts

- `GET /api/receipts/metrics` (key read). Public receipt metrics and hourly turnout. No candidate and no option.
- `POST /api/receipts/verify` (key read). Check a hash-only receipt or its locked PDF. Returns whether the ballot counted. Never returns a choice. Body: proof or receipt text, or PDF bytes.
- `POST /api/receipts/email` (key voter, signed in). Email the voter their hash-only receipt after the ballot is accepted.
- `POST /api/receipts/pdf` (key voter, signed in). Download the locked receipt PDF for a ballot this caller may access.
### Outcomes

- `GET /api/outcomes` (key read). Every election grouped before, during, and after voting. No unofficial option counts during the open window.
- `GET /api/outcomes/:id` (key read). One election’s public outcome monitor.
- `GET /api/outcomes/reports` (key read). Issued official outcome reports.
- `GET /api/outcomes/reports/:id` (key read). One official outcome report record.
- `GET /api/outcomes/reports/:id/pdf` (key read). Locked official outcome PDF.
- `POST /api/outcomes/verify` (key read). Check an official outcome PDF was not modified. Body: pdf bytes or id.
- `GET /api/me/outcome-subscriptions` (key read, signed in). Elections whose official PDF this person will be emailed. Subscription is opt-in; voting never subscribes anyone.
- `PUT /api/me/outcome-subscriptions/:electionId` (key voter, signed in). Subscribe or confirm a subscription to an official outcome PDF.
- `POST /api/me/outcome-subscriptions` (key voter, signed in). Subscribe the caller to an election’s official outcome PDF. Body: electionId.
- `GET /api/admin/outcome-report-template` (key read, signed in). Platform admin reads the official outcome PDF template. QR and hash seals stay required.
- `PATCH /api/admin/outcome-report-template` (key officer, signed in). Platform admin edits template copy. QR and hash seals cannot be removed.
- `POST /api/admin/outcome-report-template/preview` (key officer, signed in). Platform admin previews the outcome PDF template.
### Explorer

- `GET /api/explorer/disclosure` (key read). Hourly disclosure window the explorer uses.
- `GET /api/explorer/blocks` (key read). Poll explorer blocks.
- `GET /api/explorer/blocks/:n` (key read). One poll explorer block.
- `GET /api/explorer/txs/:hash` (key read). One poll explorer row. Ballot plaintext is not a field.
- `GET /api/explorer/nullifiers/:value` (key read). Whether a nullifier was accepted. The nullifier does not reveal the choice or the person.
- `GET /api/explorer/search` (key read). Search blocks, transactions, and elections.
- `GET /api/explorer/elections/:id` (key read). Explorer view of one election.
- `GET /api/explorer/rollup` (key read). What the L2 operator has brought to Ethereum for civic votes: each batch with its time, how many ballots and requests it holds, its L1 transactions, and whether it is final. status.trustedSettlement true: the contract believes the operator and checks no proof. first: the same for the first contract, while this site has votes on it. No ballots, no names, no live ballot count.
### Polls

- `GET /api/polls` (key read). Token polls when POLLS_ENABLED is on. Polls are signal, not binding elections. Omitted from the Node when the flag is off. Drafts are not listed. Archived polls are hidden unless ?archived=only or ?archived=all.
- `GET /api/polls/:id` (key read). One token poll. A draft answers 404. state is ANNOUNCED, SCHEDULED, OPEN, CLOSED, TALLYING, TALLIED, or CANCELLED. A cancelled poll carries the public reason. corrections lists any notice that supersedes a published resultHash.
- `POST /api/polls` (API key refused). Create a draft token poll. The site owner account only, in a signed-in browser. An API key is refused. The draft is not public until it is scheduled. Body: title, pollType, options, startTime, cutoffTime, weightSource, holdFrom start or vote (balance_hold: tokens held since voting opened, or since the ballot), weighting, snapshotTime or snapshotBlock (erc20_votes), quorum, passThresholdBps, minBallotWeight, summary, body, tags, discussionUrl, jurisdictionId (optional label).
- `PATCH /api/polls/:id` (API key refused). Edit a draft, announced, or scheduled poll. The site owner account only, in a signed-in browser. An API key is refused. An announced or scheduled poll gets a new pollParamsHash. An announced snapshotTime cannot move (409 SNAPSHOT_ANNOUNCED). Body: any create field.
- `DELETE /api/polls/:id` (API key refused). Delete a draft. The site owner account only, in a signed-in browser. An API key is refused. A scheduled or open poll is cancelled instead.
- `POST /api/polls/:id/schedule` (API key refused). Publish a draft and commit pollParamsHash. The site owner account only, in a signed-in browser. An API key is refused. A start time in the past is refused with START_IN_PAST unless startNow is true. An erc20_votes poll with a future snapshotTime becomes ANNOUNCED until that block is final. Body: startNow (optional).
- `POST /api/polls/:id/resolve-snapshot` (API key refused). Fix the snapshot block of an announced erc20_votes poll now, if a finalized block is past snapshotTime. The site owner account only, in a signed-in browser. An API key is refused. The Node also does this on its own.
- `POST /api/polls/:id/cancel` (API key refused). Cancel an announced, scheduled, or open poll. The site owner account only, in a signed-in browser. An API key is refused. The reason is public. Accepted ballots are kept and never tallied. Body: reason.
- `POST /api/polls/:id/archive` (API key refused). Archive or unarchive a tallied or cancelled poll. The site owner account only, in a signed-in browser. An API key is refused. An archived poll is hidden from the default list and still opens by id. Body: archived (default true).
- `POST /api/polls/:id/corrections` (API key refused). Publish a correction notice for a tallied poll. The site owner account only, in a signed-in browser. An API key is refused. The stored result is not edited. The notice names the resultHash it supersedes and the public reason. Body: reason, correctedOutcome (optional), replacementResultHash (optional).
- `GET /api/polls/:id/weight` (key read). Read-only token weight for an address. The Node does not move tokens. erc20_votes reports getPastVotes at the Ethereum snapshot.
- `GET /api/polls/:id/delegates` (key read). Delegates with nonzero getPastVotes at an erc20_votes snapshot. Absent on balance-hold polls.
- `GET /api/polls/:id/snapshot-proof` (key read). Poseidon membership proof that an address and its voting power are in the snapshot root. Query: address.
- `GET /api/polls/:id/typed-data` (key read). EIP-712 typed data a holder signs, with its digest (what a Safe or other ERC-1271 wallet signs over). The message shows the poll title and the chosen labels and covers pollParamsHash. Query: address, choices (format 1) or answers as JSON (format 2: several questions, approval or weighted).
- `POST /api/polls/:id/typed-data` (key read). The same typed data, with the selection in the body: { address, choices } or { address, answers: [{ questionId, choices, shares }] }, optional issuedAt.
- `POST /api/polls/proposals/typed-data` (key read). POLL_PROPOSERS=holders or both: the EIP-712 TokenPollProposal an ERC-20 holder signs. Body: { proposer, params, issuedAt? }. Answers with draftHash and digest. Nothing is stored.
- `POST /api/polls/proposals` (key voter). POLL_PROPOSERS=holders or both: create and schedule a poll from a holder's signed proposal. The holder needs POLL_PROPOSAL_THRESHOLD at the latest finalized block. An erc20_votes proposal needs a snapshotTime in the future. No account on this site is required.
- `POST /api/polls/:id/ballots` (key voter). Submit a signed token-poll ballot. No account on this site is required. A read-only key is refused.
- `POST /api/polls/:id/tally` (key officer, signed in). A tally operator (for the poll jurisdiction or the whole site) or a platform admin posts the official tally of a closed token poll. Other accounts receive 403. Counts come from accepted ballots. A cancelled poll is never tallied.
- `GET /api/polls/:id/results` (key read). Token poll results after tally.
- `GET /api/polls/:id/artifacts` (key read). Token poll auditor pack.
- `GET /api/polls/:id/ballots.json` (key read). Disclosed token-poll ballots.
- `GET /api/polls/:id/outcome.pdf` (key read). Token poll outcome PDF.
### Delegates

- `GET /api/delegates` (key read). Delegate directory for the host token (with polls on). Each signed profile with its getPastVotes voting power at the latest finalized Ethereum block, delegator count from the replayed DelegateChanged logs when ready, and how many signed delegations wait for it. Withdrawn and hidden profiles are left out.
- `POST /api/delegates/typed-data` (key read). The exact EIP-712 DelegateProfile (or, with withdraw: true, DelegateProfileWithdrawal) to sign, with the normalized fields and the digest. Sends nothing. Body: delegate, name, statement (Markdown), links (http(s), up to 5), issuedAt (optional), withdraw (optional).
- `POST /api/delegates` (key voter). Publish or replace a delegate profile signed by the delegate address (ordinary signature or ERC-1271). A newer issuedAt replaces the profile and adds one to its revision. The address must hold the token or have voting power. No account on this site is required. Body: delegate, name, statement, links, issuedAt, signature.
- `GET /api/delegates/:address` (key read). One address: its profile (or null), voting power at the latest finalized block, delegator count, and its queue of signed delegations. A hidden profile shows the public reason only.
- `POST /api/delegates/:address/withdraw` (key voter). Withdraw a delegate profile with a signed DelegateProfileWithdrawal from the same address. Body: issuedAt, signature.
- `POST /api/delegates/:address/moderation` (API key refused). Hide a delegate profile with a public reason, or show it again. The site owner account only, in a signed-in browser. An API key is refused. Logged in the site audit log. Body: hidden (default true), reason.
- `GET /api/delegates/delegation-typed-data` (key read). The token's own EIP-712 Delegation(delegatee, nonce, expiry) for delegateBySig: domain from ERC-5267 eip712Domain() or name(), version 1, chain id and the token; nonce is nonces(holder). Query: holder, delegatee, expiry (optional, default a week).
- `POST /api/delegates/delegations` (key voter). Queue a signed delegateBySig message. The Node checks that it recovers to the holder, that the nonce is current, that it has not expired and that the holder holds the token. The Node never sends it: anyone may submit it on chain from their own wallet and pay the gas. Body: holder, delegatee, nonce, expiry, signature (65-byte, not ERC-1271).
- `GET /api/delegates/delegations` (key read). Signed delegations, re-checked against the token on read: pending, done (the holder now delegates to the delegatee), stale (the nonce was used), expired, or superseded. Query: delegatee, holder, status (default pending, or all).
### Landing page

- `GET /api/landing` (key read). The published landing page for this caller: sections (already filtered by audience), sanitized header and footer HTML, and the custom CSS address. With ?preview=1 an account that holds edit_layout gets the draft instead; anyone else still gets the published page.
  Response example: `{"landing":{"version":1,"sections":[{"id":"intro","type":"intro","visible":true,"audience":"all","langs":[],"cssClass":"","anchor":"","props":{"kicker":"","heading":"","lede":""}}]},"headerHtml":"","footerHtml":"","hasCustomCss":false,"preview":false,"cssVersion":"e3b0c44298fc1c14","cssUrl":null,"nfp":true}`
- `GET /site/custom.css` (key read). The published custom CSS (text/css, ETag). ?preview=1 returns the draft to an account that holds edit_layout.
- `GET /site/:file` (key read). Versioned custom CSS, /site/custom-<hash>.css, as linked from every public page (cached as immutable).
- `GET /api/landing/draft` (key read, account holds edit_layout, signed in). The draft theme (landing sections, css, headerHtml, footerHtml) with revision, meta (published version, fork files, source), warnings, the section schema and limits. The ETag header is the revision. When there is no draft, the draft equals the published theme.
  Response example: `{"draft":{"landing":{"version":1,"sections":[]},"css":"","headerHtml":"","footerHtml":""},"revision":7,"meta":{"revision":7,"hasDraft":true,"publishedVersion":3,"source":"published"},"warnings":[],"nfp":true}`
- `PUT /api/landing/draft` (key officer, account holds edit_layout, signed in). Replace the draft. Parts you leave out keep their draft value. Validated exactly like the editor, an import or a fork file. Send If-Match: "<revision>" or baseRevision; a stale revision gets 409 REVISION_CONFLICT. Nothing goes live until publish. Body: landing { sections[] }, css, headerHtml, footerHtml, baseRevision.
  Request example: `{"baseRevision":7,"landing":{"sections":[{"id":"welcome","type":"hero","props":{"heading":"Welcome to the Springfield vote","buttons":[{"label":"Register","href":"/register"}]}}]},"css":".landing-hero { border-radius: 1rem; }"}`
  Response example: `{"revision":8,"draft":{"landing":{"version":1,"sections":["…"]}},"warnings":[],"nfp":true}`
- `POST /api/landing/draft/sections` (key officer, account holds edit_layout, signed in). Add one section to the draft (at position, default the end). A missing or taken id is replaced with a new one. Returns 201 with sectionId. Body: section { id?, type, visible, audience, langs, cssClass, anchor, props }, position, baseRevision.
  Request example: `{"baseRevision":8,"position":1,"section":{"type":"rich_text","props":{"markdown":"## Polling places\n\nOpen **7am to 8pm**. See [the FAQ](/faq)."}}}`
  Response example: `{"sectionId":"rich-text-1","revision":9,"nfp":true}`
- `PATCH /api/landing/draft/sections/:sectionId` (key officer, account holds edit_layout, signed in). Update one draft section: visible, audience, langs, cssClass, anchor, and props (merged into the current props). The type cannot change. Body: visible, audience, langs, cssClass, anchor, props, baseRevision.
  Request example: `{"baseRevision":9,"visible":false,"props":{"heading":"New heading"}}`
- `DELETE /api/landing/draft/sections/:sectionId` (key officer, account holds edit_layout, signed in). Delete one draft section. Send If-Match with the revision.
- `POST /api/landing/draft/sections/:sectionId/move` (key officer, account holds edit_layout, signed in). Move one draft section up or down by one, or to a position (0 is the top). Body: direction (up or down) or to, baseRevision.
  Request example: `{"baseRevision":10,"direction":"up"}`
  Response example: `{"sectionId":"rich-text-1","position":0,"revision":11,"nfp":true}`
- `POST /api/landing/draft/sections/:sectionId/duplicate` (key officer, account holds edit_layout, signed in). Copy one draft section just below itself (the copy gets a new id and no anchor). Body: baseRevision.
- `POST /api/landing/publish` (key officer, account holds edit_layout, signed in). Make the draft live on "/" and every public page, and keep it in the history (last 20 versions). Written to the site-admin audit log. Body: baseRevision.
  Request example: `{"baseRevision":11}`
  Response example: `{"version":4,"revision":12,"nfp":true}`
- `POST /api/landing/discard` (key officer, account holds edit_layout, signed in). Throw the draft away. The published page does not change. Body: baseRevision.
- `POST /api/landing/reset` (key officer, account holds edit_layout, signed in). Go back to the fork default: the files in site/ (landing.json, custom.css, header.html, footer.html) or the built-in page. Drops the draft and the published theme; the history stays. Body: baseRevision.
- `GET /api/landing/history` (key read, account holds edit_layout, signed in). The last 20 published versions: version, publishedAt, by, keyId, section count, CSS size.
- `GET /api/landing/history/:version` (key read, account holds edit_layout, signed in). One published version with its full theme.
- `POST /api/landing/history/:version/restore` (key officer, account holds edit_layout, signed in). Copy a published version into the draft. With publish true it goes live at once. Body: publish, baseRevision.
- `GET /api/landing/export` (key read, account holds edit_layout, signed in). Download the published theme (or ?source=draft) as one JSON theme file another fork can import.
  Response example: `{"format":"zk-voting-theme","formatVersion":1,"name":"","exportedAt":"2026-12-13T12:00:00.000Z","theme":{"landing":{"version":1,"sections":["…"]},"css":"","headerHtml":"","footerHtml":""}}`
- `POST /api/landing/import` (key officer, account holds edit_layout, signed in). Import a theme file into the draft, validated exactly like a normal save. Publish to make it live. Body: the theme file (format zk-voting-theme), or { file, baseRevision }.
### Mail

- `GET /api/mail/templates` (key read, signed in). Platform admin lists operator mail templates stored on the Node. Mail is never written on chain.
- `GET /api/mail/templates/:id` (key read, signed in). Platform admin previews one operator mail template, including api_key.created.
- `GET /api/mail/outbox` (key read, signed in). Platform admin lists queued operator mail. Bodies stay on the detail route.
- `GET /api/mail/outbox/:id` (key read, signed in). Platform admin reads one outbox message, including text and HTML.

Routes that are not listed here reject a personal API key.

Civic public good. Not a commercial product.
