// NOT FOR PROFIT — civic public good, not a commercial product.
// Public bot catalog. This file is the source for GET /api, OpenAPI, and
// the LLM guide. Host-only administration routes are omitted on purpose.

import { brandName } from './branding.mjs';
import {
  API_KEY_DEFAULT_EXPIRATION,
  API_KEY_EXPIRATIONS,
  API_KEY_LEVELS,
  apiKeyLevelAllows,
} from './apiKeys.mjs';

export const BOT_DOC_BANNED = /platform_super_admin|super[\s_-]?admin/i;

function op(method, path, minLevel, fields) {
  return {
    method,
    path,
    minLevel,
    auth: Boolean(fields.auth),
    apiKey: fields.apiKey !== false,
    gate: fields.gate || '',
    tag: fields.tag,
    summary: fields.summary,
    body: fields.body || '',
    ...(fields.example ? { example: fields.example } : {}),
  };
}

const R = (path, fields) => op('GET', path, 'read', fields);
const V = (method, path, fields) => op(method, path, 'voter', fields);
const O = (method, path, fields) => op(method, path, 'officer', fields);

/** Token-poll administration: browser session of the site owner, never a key. */
const OWN = 'The site owner account only, in a signed-in browser. An API key is refused.';

/** Non-mutating POST lookups a read-only key may call. */
function lookup(path, fields) {
  return op('POST', path, 'read', fields);
}

export const BOT_OPERATIONS = [
  R('/health', {
    tag: 'Status',
    summary: 'Process health, writer mode, chain id, and the hourly disclosure window.',
  }),
  R('/api/health', {
    tag: 'Status',
    summary: 'Same payload as GET /health.',
  }),
  R('/api/config', {
    tag: 'Status',
    summary:
      'Public Node configuration: voting hostname, chain, polls flag, identity caps, ballot types, receipt portal, and outcome portal.',
  }),
  R('/api', {
    tag: 'Documentation',
    summary:
      'Human documentation for this bot API. Send Accept: application/json, or ?format=json, for a machine index of the same routes.',
  }),
  R('/api/openapi.json', {
    tag: 'Documentation',
    summary: 'OpenAPI 3 description of every route listed here.',
  }),
  R('/api/llms.txt', {
    tag: 'Documentation',
    summary: 'Plain-text guide for a language model that will call this API.',
  }),
  R('/llms.txt', {
    tag: 'Documentation',
    summary: 'Same plain-text guide as GET /api/llms.txt.',
  }),

  V('POST', '/api/auth/passkey/register/begin', {
    tag: 'Sign-in',
    apiKey: false,
    summary:
      'Begin WebAuthn registration. An API key is refused here. A bot that already has a key does not need this ceremony.',
    body: 'handle, acceptedTerms',
  }),
  V('POST', '/api/auth/passkey/register/finish', {
    tag: 'Sign-in',
    apiKey: false,
    summary: 'Finish WebAuthn registration and start email MFA when MFA is on.',
    body: 'WebAuthn credential, handle, email',
  }),
  V('POST', '/api/auth/passkey/login/begin', {
    tag: 'Sign-in',
    apiKey: false,
    summary: 'Begin WebAuthn sign-in.',
    body: 'handle',
  }),
  V('POST', '/api/auth/passkey/login/finish', {
    tag: 'Sign-in',
    apiKey: false,
    summary: 'Finish WebAuthn sign-in. Sets the session cookie after MFA.',
  }),
  V('POST', '/api/auth/web3/challenge', {
    tag: 'Sign-in',
    apiKey: false,
    summary: 'Issue a sign-in challenge for a bound Ethereum address.',
    body: 'address',
  }),
  V('POST', '/api/auth/web3/login', {
    tag: 'Sign-in',
    apiKey: false,
    summary: 'Submit the Ethereum signature for that challenge.',
    body: 'address, signature',
  }),
  V('POST', '/api/auth/email/start', {
    tag: 'Sign-in',
    apiKey: false,
    summary: 'Start email sign-in. The one-time code arrives by transactional email.',
    body: 'email',
  }),
  V('POST', '/api/auth/smart-card/challenge', {
    tag: 'Sign-in',
    apiKey: false,
    summary: 'Issue a smart-card sign-in challenge.',
  }),
  V('POST', '/api/auth/smart-card/login', {
    tag: 'Sign-in',
    apiKey: false,
    summary: 'Complete smart-card sign-in.',
  }),
  V('POST', '/api/auth/civic-id/login', {
    tag: 'Sign-in',
    apiKey: false,
    summary: 'Sign in with a hashed driver license or passport already bound to the person.',
  }),
  R('/api/auth/mfa/status', {
    tag: 'Sign-in',
    apiKey: false,
    summary: 'Whether this sign-in still waits for a code by email, and whether one was sent.',
  }),
  V('POST', '/api/auth/mfa/email', {
    tag: 'Sign-in',
    apiKey: false,
    summary: 'Send or confirm the email factor during sign-in.',
  }),
  V('POST', '/api/auth/mfa/resend', {
    tag: 'Sign-in',
    apiKey: false,
    summary: 'Resend the email one-time code.',
  }),
  V('POST', '/api/auth/mfa/verify', {
    tag: 'Sign-in',
    apiKey: false,
    summary: 'Verify the email one-time code and receive the session cookie.',
    body: 'code',
  }),
  V('POST', '/api/auth/logout', {
    tag: 'Sign-in',
    apiKey: false,
    auth: true,
    summary: 'End the browser session. An API key is refused here.',
  }),
  R('/api/auth/session', {
    tag: 'Sign-in',
    apiKey: false,
    auth: true,
    summary: 'Session cookie profile. Prefer GET /api/me with an API key.',
  }),

  R('/api/me', {
    tag: 'Profile',
    auth: true,
    summary:
      'The signed-in person: handle, role, identity summary, jurisdiction grants, and election registration status. Choice is never included.',
  }),
  R('/api/session', {
    tag: 'Profile',
    auth: true,
    summary: 'Same payload as GET /api/me.',
  }),
  V('PATCH', '/api/me/contact-email', {
    tag: 'Profile',
    auth: true,
    summary: 'Set or clear the contact email used for operator notices and the API-key alert.',
    body: 'contactEmail',
  }),
  R('/api/notifications', {
    tag: 'Profile',
    auth: true,
    summary: 'In-app notices for this person, newest first.',
  }),
  V('POST', '/api/notifications/:id/read', {
    tag: 'Profile',
    auth: true,
    summary: 'Mark one notice read.',
  }),
  R('/api/me/notification-prefs', {
    tag: 'Profile',
    auth: true,
    summary: 'Which kinds of notice also come by email (voting, duties, alerts), and the language they are written in.',
  }),
  V('PUT', '/api/me/notification-prefs', {
    tag: 'Profile',
    auth: true,
    summary: 'Choose email or in-app only for each kind of notice, and the notice language.',
    body: 'voting, duties, alerts (email | inapp), locale',
  }),
  R('/api/me/api-keys', {
    tag: 'API keys',
    auth: true,
    summary: 'List this account’s API keys. The secret is never returned. Revoked and expired keys stay in the list.',
  }),
  V('POST', '/api/me/api-keys', {
    tag: 'API keys',
    auth: true,
    apiKey: false,
    summary:
      'Create a key from a browser session on /me. Body fields: name, level (read, voter, or officer), expiresIn (7d, 30d, 90d, 180d, 365d, or never; default 30d). The secret is displayed once and cannot be retrieved again. The account email says a key was created and does not include the key.',
    body: 'name, level, expiresIn',
  }),
  V('DELETE', '/api/me/api-keys/:id', {
    tag: 'API keys',
    auth: true,
    summary: 'Revoke one of this account’s keys. Later calls with that secret are rejected.',
  }),
  V('POST', '/api/me/pin/keypad', {
    tag: 'Vote PIN',
    auth: true,
    summary: 'Issue the scrambled phone keypad used to enter the vote PIN.',
  }),
  V('POST', '/api/me/pin', {
    tag: 'Vote PIN',
    auth: true,
    summary: 'Set the 4–8 digit vote PIN.',
    body: 'pin',
  }),
  V('POST', '/api/me/pin/verify', {
    tag: 'Vote PIN',
    auth: true,
    summary: 'Verify the vote PIN and receive a short-lived pinToken for POST /api/elections/:id/vote.',
    body: 'pin',
  }),
  V('POST', '/api/me/pin/forgot', {
    tag: 'Vote PIN',
    auth: true,
    summary: 'Start a PIN reset for the signed-in person. Completes with email MFA.',
  }),
  V('POST', '/api/pin/forgot', {
    tag: 'Vote PIN',
    summary: 'Start a PIN reset from an email address. Sends a one-time code.',
    body: 'email',
  }),

  R('/api/identity/methods', {
    tag: 'Identity',
    summary: 'Identity method types a person may bind: email, passkey, Web3, smart card, driver license, passport.',
  }),
  R('/api/me/identity', {
    tag: 'Identity',
    auth: true,
    summary: 'Full identity view for the signed-in person: emails, passkeys, Ethereum addresses, civic credentials. No trapdoor and no PIN.',
  }),
  V('POST', '/api/identity/email/start', {
    tag: 'Identity',
    auth: true,
    summary: 'Start binding another email. One email is primary. Cap is 5.',
    body: 'email',
  }),
  V('POST', '/api/identity/web3/challenge', {
    tag: 'Identity',
    auth: true,
    summary: 'Challenge used to prove control of an Ethereum address before it is bound.',
    body: 'address',
  }),
  V('POST', '/api/identity/web3/verify', {
    tag: 'Identity',
    auth: true,
    summary: 'Bind a signature-verified Ethereum address. Only one address is active.',
    body: 'address, signature',
  }),
  V('POST', '/api/identity/smart-card/challenge', {
    tag: 'Identity',
    auth: true,
    summary: 'Challenge for binding a smart card.',
  }),
  V('POST', '/api/identity/smart-card/verify', {
    tag: 'Identity',
    auth: true,
    summary: 'Bind a smart card after the reader signs the challenge.',
  }),
  V('POST', '/api/identity/civic-id/verify', {
    tag: 'Identity',
    auth: true,
    summary: 'Bind a hashed driver license or passport. Images and full document numbers are not stored.',
  }),
  R('/api/me/emails', {
    tag: 'Identity',
    auth: true,
    summary: 'Email methods on this person.',
  }),
  V('POST', '/api/me/emails/primary', {
    tag: 'Identity',
    auth: true,
    summary: 'Choose the primary email. Exactly one email is primary.',
    body: 'id or email',
  }),
  V('DELETE', '/api/me/emails/:id', {
    tag: 'Identity',
    auth: true,
    summary: 'Remove one email method.',
  }),
  R('/api/me/passkeys', {
    tag: 'Identity',
    auth: true,
    summary: 'Passkeys bound to this person, including each credential COSE algorithm. Cap is 5.',
  }),
  V('DELETE', '/api/me/passkeys/:credentialId', {
    tag: 'Identity',
    auth: true,
    summary: 'Remove one passkey.',
  }),
  R('/api/me/eth-accounts', {
    tag: 'Identity',
    auth: true,
    summary: 'Verified Ethereum addresses and which one is active.',
  }),
  V('POST', '/api/me/eth-accounts', {
    tag: 'Identity',
    auth: true,
    summary: 'Submit the signature that binds an Ethereum address.',
    body: 'address, signature',
  }),
  V('POST', '/api/me/eth-accounts/active', {
    tag: 'Identity',
    auth: true,
    summary: 'Switch the single active Ethereum address.',
    body: 'address',
  }),
  R('/api/me/credentials', {
    tag: 'Identity',
    auth: true,
    summary: 'Smart cards and civic documents on this person.',
  }),
  O('POST', '/api/persons/:id/person-key', {
    tag: 'Identity',
    auth: true,
    summary: 'Registrar or clerk binds the person key for someone on their jurisdiction.',
  }),
  O('POST', '/api/persons/:id/methods', {
    tag: 'Identity',
    auth: true,
    summary: 'Officer adds an identity method to a person in their jurisdiction.',
  }),
  O('POST', '/api/persons/:id/eth-accounts', {
    tag: 'Identity',
    auth: true,
    summary: 'Officer records an Ethereum address on a person.',
    body: 'address',
  }),
  O('POST', '/api/persons/:id/eth-accounts/active', {
    tag: 'Identity',
    auth: true,
    summary: 'Officer switches the person’s active Ethereum address.',
    body: 'address',
  }),
  R('/api/persons/:id/identity', {
    tag: 'Identity',
    auth: true,
    summary: 'Registrar or clerk reads a person’s identity. A read-only key still needs that officer grant.',
  }),
  R('/api/office/credentials', {
    tag: 'Identity',
    auth: true,
    summary: 'Credentials waiting for civil-officer review.',
  }),
  O('POST', '/api/persons/:id/methods/:methodId/review', {
    tag: 'Identity',
    auth: true,
    summary: 'Approve or reject a smart card or civic document.',
    body: 'decision',
  }),
  O('POST', '/api/persons/:id/methods/:methodId/revoke', {
    tag: 'Identity',
    auth: true,
    summary: 'Revoke an expired card or license. Revocation is an event.',
  }),
  V('POST', '/api/integrations/credentials/status', {
    tag: 'Identity',
    apiKey: false,
    summary:
      'Credential-provider status callback. Uses the host provider secret header, not a personal API key. An API key is refused.',
  }),

  R('/api/elections', {
    tag: 'Elections',
    summary: 'Published elections. Counts follow the hourly disclosure rule.',
  }),
  O('POST', '/api/elections', {
    tag: 'Elections',
    auth: true,
    summary: 'Clerk creates an election in a jurisdiction they already serve.',
    body: 'title, jurisdictionId, startTime, cutoffTime, questions or ballot, electionType (0 poll, 1 vote; omitted means poll). electionType is immutable'
  }),
  R('/api/elections/:id', {
    tag: 'Elections',
    summary: 'One election. When the caller is signed in, includes that person’s registration status. Choice is never included.',
  }),
  O('PATCH', '/api/elections/:id', {
    tag: 'Elections',
    auth: true,
    summary: 'Clerk edits the ballot before the roll is frozen.',
  }),
  O('PUT', '/api/elections/:id', {
    tag: 'Elections',
    auth: true,
    summary: 'Same edit as PATCH.',
  }),
  O('DELETE', '/api/elections/:id', {
    tag: 'Elections',
    auth: true,
    summary:
      'Clerk deletes an unused election. Body confirmTitle must match the saved title. Refused after freeze, registration, a ballot, or publication on the rollup.',
    body: 'confirmTitle',
  }),
  R('/api/elections/:id/info', {
    tag: 'Elections',
    summary: 'Voter-facing questions, options, and supporting info.',
  }),
  R('/api/elections/:id/info/:questionId/:optionId', {
    tag: 'Elections',
    summary: 'One option and its external links.',
  }),
  R('/api/elections/:id/results', {
    tag: 'Elections',
    summary: 'Plurality or IRV results from the final tally. Empty of option counts before tally. A poll may include almost-live hourly choice sums after the results gate. A vote stays empty of those sums. Excluded ballots are not counted.',
  }),
  R('/api/elections/:id/summary', {
    tag: 'Elections',
    summary: 'Short public status: state, window, disclosed ballot count, links.',
  }),
  R('/api/elections/:id/ballots', {
    tag: 'Elections',
    summary: 'Disclosed ballot proofs for closed hours. Choice is not a field.',
  }),
  R('/api/elections/:id/artifacts', {
    tag: 'Elections',
    summary: 'Auditor pack: roots, counts, and public checks. No Node private database.',
  }),
  R('/api/elections/:id/tally-key', {
    tag: 'Elections',
    summary: 'Public tally ceremony view. The Node does not return a tally private key.',
  }),
  R('/api/elections/:id/staff', {
    tag: 'Elections',
    auth: true,
    summary: 'Election staff list. Caller must already be staff for that election.',
  }),
  O('POST', '/api/elections/:id/staff', {
    tag: 'Elections',
    auth: true,
    summary: 'Platform admin approves election staff.',
    body: 'handle or userId',
  }),
  O('DELETE', '/api/elections/:id/staff', {
    tag: 'Elections',
    auth: true,
    summary: 'Platform admin revokes election staff.',
    body: 'handle or userId',
  }),
  R('/api/elections/:id/registrations', {
    tag: 'Elections',
    auth: true,
    summary: 'Clerk, registrar, or disqualification officer lists the roll and requests.',
  }),
  R('/api/elections/:id/registration-requests', {
    tag: 'Elections',
    auth: true,
    summary: 'Clerk or registrar lists registration requests. Filter with ?status=.',
  }),
  V('POST', '/api/elections/:id/register', {
    tag: 'Elections',
    auth: true,
    summary: 'Voter asks to join the roll. A registrar or clerk of that jurisdiction must approve.',
    body: 'identityCommitment',
  }),
  O('POST', '/api/elections/:id/registration-requests/:requestId/approve', {
    tag: 'Elections',
    auth: true,
    summary: 'Clerk or registrar approves a registration request and inserts the commitment.',
  }),
  O('POST', '/api/elections/:id/registration-requests/:requestId/deny', {
    tag: 'Elections',
    auth: true,
    summary: 'Clerk or registrar declines a registration request.',
    body: 'reason',
  }),
  O('POST', '/api/elections/:id/freeze', {
    tag: 'Elections',
    auth: true,
    summary: 'Clerk freezes the eligible and disqualification roots.',
  }),
  V('POST', '/api/elections/:id/vote', {
    tag: 'Elections',
    summary:
      'Submit a ballot. A signed-in voter must send pinToken from POST /api/me/pin/verify. The body is a proof plus ciphertext. Choice is not a public field. A second ballot for the same nullifier is rejected unless re-vote is enabled. When it is on, the replacement is counted only in the final tally, and a published poll block stays as first published. A read-only key is refused.',
    body: 'proof, public inputs, ciphertext, pinToken, identityCommitment when an external party is active',
  }),
  R('/api/elections/:id/proxies', {
    tag: 'Elections',
    summary:
      'Proxy voting settings (off by default; not a secret ballot from the proxy), counts, the appointment list when the election makes it public (always for its clerk and registrars), and your own appointments when signed in.',
  }),
  V('POST', '/api/elections/:id/proxies', {
    tag: 'Elections',
    auth: true,
    summary:
      'A member on the roll appoints another member on the same roll as their proxy. The proxy must accept. No chains; a proxy holds at most maxPerProxy. Refused once the member took their own vote pass or after the appointment deadline.',
    body: 'proxy (handle or email)',
  }),
  V('POST', '/api/elections/:id/proxies/:appointmentId/accept', {
    tag: 'Elections',
    auth: true,
    summary: 'The named proxy accepts. The proxy then takes the member\'s vote pass with POST /vote-pass and onBehalfOf.',
  }),
  V('POST', '/api/elections/:id/proxies/:appointmentId/decline', {
    tag: 'Elections',
    auth: true,
    summary: 'The named proxy declines.',
  }),
  V('POST', '/api/elections/:id/proxies/:appointmentId/revoke', {
    tag: 'Elections',
    auth: true,
    summary: 'The member who appointed the proxy revokes it, any time before the proxy takes the vote pass.',
  }),
  O('POST', '/api/elections/:id/proxies/:appointmentId/office-revoke', {
    tag: 'Elections',
    auth: true,
    gate: 'clerk or registrar',
    summary: 'An election officer revokes a proxy appointment. The reason is kept on the record; its hash goes on the explorer.',
    body: 'reason',
  }),
  O('POST', '/api/elections/:id/disqualify', {
    tag: 'Elections',
    auth: true,
    summary: 'Disqualification officer applies a coded reason and an evidence hash.',
    body: 'identityCommitment, reasonCode, evidenceHash',
  }),
  O('POST', '/api/elections/:id/disqualify/revoke', {
    tag: 'Elections',
    auth: true,
    summary: 'Disqualification officer records a revocation event.',
  }),
  O('POST', '/api/elections/:id/revoke', {
    tag: 'Elections',
    auth: true,
    summary: 'Same revocation event as /disqualify/revoke.',
  }),
  R('/api/elections/:id/envelopes', {
    tag: 'Elections',
    auth: true,
    summary: 'Tally operator reads encrypted envelopes after cutoff. Plaintext choice is not stored.',
  }),
  O('POST', '/api/elections/:id/guardians', {
    tag: 'Elections',
    auth: true,
    summary: 'Tally operator enrolls a guardian in the opens-ballots ceremony. Non-production cryptography.',
  }),
  O('POST', '/api/elections/:id/guardians/deals', {
    tag: 'Elections',
    auth: true,
    summary: 'Tally operator posts a guardian deal.',
  }),
  R('/api/elections/:id/guardians/:index/inbox', {
    tag: 'Elections',
    summary: 'Encrypted shares addressed to one enrolled guardian index.',
  }),
  O('POST', '/api/elections/:id/guardians/partials', {
    tag: 'Elections',
    auth: true,
    summary: 'Tally operator submits partial decryptions of the full aggregate after cutoff.',
  }),
  O('POST', '/api/elections/:id/choice-blocks/partials', {
    tag: 'Elections',
    auth: true,
    summary:
      'Tally operator submits partial decryptions for one published poll hour block. A vote has no block. The response is the guardian index and the block id.',
    body: 'blockId, index, partials tagged for that block aggregate',
  }),
  O('POST', '/api/elections/:id/tally', {
    tag: 'Elections',
    auth: true,
    summary: 'Tally operator posts the tally after cutoff. Invented counts that do not match opened ballots are rejected for opens-ballots.',
  }),

  R('/api/elections/:id/rollup', {
    tag: 'Rollup',
    summary: 'A civic vote on ZkVotingRollup: L1 status, guardians and their commitments, the final sum once closed, and the certified totals.',
  }),
  R('/api/elections/:id/rollup/ballot-context', {
    tag: 'Rollup',
    summary: 'What a browser needs to encrypt a ballot: L1 election id, chain id, rollup address, joint key, options.',
  }),
  R('/api/elections/:id/rollup/receipts/:nullifier', {
    tag: 'Rollup',
    summary: 'Where a ballot is: pending, committed or settled on L1 (batch number and transaction), or rejected.',
  }),
  lookup('/api/elections/:id/rollup/receipts', {
    tag: 'Rollup',
    summary: 'The same, with the nullifier in the body so it does not end up in a web address or a log. Body: { nullifier }. This is what the site uses.',
  }),
  O('POST', '/api/elections/:id/rollup/prepare', {
    tag: 'Rollup',
    auth: true,
    gate: 'clerk or tally_operator',
    summary: 'Set the guardian threshold and the anonymity floor of a civic vote before it is published.',
    body: 'threshold, minBallots',
  }),
  O('POST', '/api/elections/:id/rollup/guardians', {
    tag: 'Rollup',
    auth: true,
    gate: 'tally_operator',
    summary:
      'Before the vote is published: enroll a guardian by Baby Jubjub identity key, or invite one by email (they make their key in the browser at /guardian/:id).',
    body: 'label, identityKey [x, y] | email',
  }),
  O('GET', '/api/elections/:id/rollup/guardians/roster', {
    tag: 'Rollup',
    auth: true,
    gate: 'tally_operator or clerk',
    summary: 'Guardian roster with invite status, deadlines and the audit trail of enrolments, removals and replacements.',
  }),
  O('PUT', '/api/elections/:id/rollup/guardians/schedule', {
    tag: 'Rollup',
    auth: true,
    gate: 'tally_operator or clerk',
    summary: 'Set the guardian deadlines (register, commit, receive, decrypt) as unix seconds or ISO dates.',
    body: 'deadlines { register, commit, receive, decrypt }',
  }),
  O('DELETE', '/api/elections/:id/rollup/guardians/:index', {
    tag: 'Rollup',
    auth: true,
    gate: 'tally_operator',
    summary: 'Remove a mis-enrolled guardian before the vote is published. Later guardians move up one number. Audited.',
    body: 'reason',
  }),
  O('PUT', '/api/elections/:id/rollup/guardians/:index', {
    tag: 'Rollup',
    auth: true,
    gate: 'tally_operator',
    summary: 'Replace who holds a guardian seat before the vote is published: a new identity key or a new email invite. Audited.',
    body: 'identityKey [x, y] | email, label, reason',
  }),
  O('POST', '/api/elections/:id/rollup/guardians/:index/reinvite', {
    tag: 'Rollup',
    auth: true,
    gate: 'tally_operator',
    summary: 'Send a fresh invite link to an invited guardian. The old link stops working.',
  }),
  V('POST', '/api/elections/:id/rollup/guardians/accept', {
    tag: 'Rollup',
    auth: true,
    summary: 'Accept a guardian invite (single-use token from the invite link). The account becomes the guardian of that one seat.',
    body: 'token',
  }),
  V('GET', '/api/elections/:id/rollup/guardians/me', {
    tag: 'Rollup',
    auth: true,
    summary: 'The guardian seats the signed-in account holds in this vote, with the deadlines.',
  }),
  V('POST', '/api/elections/:id/rollup/guardians/:index/key', {
    tag: 'Rollup',
    auth: true,
    gate: 'guardian of this seat or tally_operator',
    summary: 'Register the public identity key for a guardian seat before the vote is published.',
    body: 'identityKey [x, y]',
  }),
  V('POST', '/api/elections/:id/rollup/guardians/:index/received', {
    tag: 'Rollup',
    auth: true,
    gate: 'guardian of this seat or tally_operator',
    summary: 'Report that this guardian checked the key-ceremony shares addressed to them.',
    body: 'disputes',
  }),
  O('POST', '/api/elections/:id/rollup/publish', {
    tag: 'Rollup',
    auth: true,
    gate: 'clerk',
    summary: 'Create the vote on L1 (createElection) with its guardians, threshold, window and anonymity floor.',
  }),
  V('POST', '/api/elections/:id/rollup/guardians/:index/commit', {
    tag: 'Rollup',
    auth: true,
    gate: 'guardian of this seat or tally_operator',
    summary: 'Relay a guardian-signed Feldman commitment to L1. The node cannot forge it.',
  }),
  V('POST', '/api/elections/:id/rollup/mailbox', {
    tag: 'Rollup',
    auth: true,
    gate: 'guardian of this seat or tally_operator',
    summary: 'Leave a sealed key-ceremony share for another guardian. Only that guardian can open it.',
    body: 'from, to, box',
  }),
  V('GET', '/api/elections/:id/rollup/mailbox/:index', {
    tag: 'Rollup',
    auth: true,
    gate: 'guardian of this seat or tally_operator',
    summary: 'The sealed key-ceremony shares addressed to one guardian.',
  }),
  V('POST', '/api/elections/:id/rollup/disputes/:action', {
    tag: 'Rollup',
    auth: true,
    gate: 'guardian of this seat or tally_operator',
    summary: 'Relay a guardian-signed key-ceremony dispute to L1: open, complain, reveal or expire.',
  }),
  V('POST', '/api/elections/:id/rollup/finalize-key', {
    tag: 'Rollup',
    auth: true,
    gate: 'any guardian of this vote or tally_operator',
    summary: 'Fix the joint key on L1 and send the roll.',
  }),
  O('POST', '/api/elections/:id/rollup/roll/sync', {
    tag: 'Rollup',
    auth: true,
    gate: 'registrar or clerk',
    summary: 'Send new registrations and disqualifications to L1 now (the node also does this on its tick until voting opens).',
  }),
  V('POST', '/api/elections/:id/rollup/close', {
    tag: 'Rollup',
    auth: true,
    summary: 'Close a civic vote on L1 after its cutoff. Anyone may; the node also does this on its tick.',
  }),
  V('POST', '/api/elections/:id/rollup/guardians/:index/shares', {
    tag: 'Rollup',
    auth: true,
    gate: 'guardian of this seat or tally_operator',
    summary: 'Relay a guardian\'s Chaum-Pedersen decryption shares for the final sum.',
    body: 'shares',
  }),
  V('POST', '/api/elections/:id/rollup/finalize', {
    tag: 'Rollup',
    auth: true,
    summary: 'Compute the totals from public L1 data and have L1 check and certify them. Anyone signed in may; the node also does this on its tick.',
  }),

  R('/api/elections/:id/parties', {
    tag: 'External parties',
    summary: 'External eligibility parties for an election. Endpoint URLs are included only for staff.',
  }),
  O('POST', '/api/elections/:id/parties', {
    tag: 'External parties',
    auth: true,
    summary: 'Election staff registers an external eligibility party.',
    body: 'name, mode, operatorHandle',
  }),
  O('POST', '/api/elections/:id/parties/check', {
    tag: 'External parties',
    auth: true,
    summary: 'Staff checks whether a commitment is cleared to cast.',
    body: 'identityCommitment',
  }),
  O('PATCH', '/api/elections/:id/parties/:partyId', {
    tag: 'External parties',
    auth: true,
    summary: 'Staff changes a party status.',
    body: 'status',
  }),
  R('/api/elections/:id/parties/:partyId/rejections', {
    tag: 'External parties',
    auth: true,
    summary: 'Staff lists party rejections.',
  }),
  O('POST', '/api/elections/:id/parties/:partyId/reject', {
    tag: 'External parties',
    auth: true,
    summary: 'Staff or the party operator records a rejection.',
    body: 'identityCommitment, reasonCode, evidenceHash',
  }),
  O('POST', '/api/elections/:id/parties/:partyId/clear', {
    tag: 'External parties',
    auth: true,
    summary: 'Staff or the party operator clears a rejection.',
    body: 'identityCommitment, evidenceHash',
  }),
  O('POST', '/api/elections/:id/parties/:partyId/attest', {
    tag: 'External parties',
    auth: true,
    summary: 'Staff or the party operator attests a commitment.',
    body: 'identityCommitment, expiresAt, evidenceHash',
  }),

  R('/api/jurisdictions', {
    tag: 'Jurisdictions',
    summary: 'Jurisdictions on this Node. Officer lists are included only for officers.',
  }),
  O('POST', '/api/jurisdictions', {
    tag: 'Jurisdictions',
    auth: true,
    summary: 'Platform admin creates a jurisdiction.',
    body: 'name, metadataURI. The Node assigns a UUID id; a caller cannot choose it.',
  }),
  R('/api/jurisdictions/:id', {
    tag: 'Jurisdictions',
    summary: 'One jurisdiction.',
  }),
  O('PUT', '/api/jurisdictions/:id/l1', {
    tag: 'Jurisdictions',
    auth: true,
    summary: 'Platform admin maps a local jurisdiction to its L1 jurisdiction id on ZkVotingRollup. Empty uses the node default.',
    body: 'l1JurisdictionId (0x + 64 hex)',
  }),
  R('/api/jurisdictions/:id/roles', {
    tag: 'Jurisdictions',
    auth: true,
    summary: 'Officers granted on a jurisdiction. Caller must already be an officer.',
  }),
  O('POST', '/api/jurisdictions/:id/roles', {
    tag: 'Jurisdictions',
    auth: true,
    summary: 'Platform admin grants clerk, registrar, disqualification officer, tally operator, or election staff.',
    body: 'role, handle or userId',
  }),
  O('DELETE', '/api/jurisdictions/:id/roles', {
    tag: 'Jurisdictions',
    auth: true,
    summary: 'Platform admin revokes a jurisdiction grant.',
    body: 'role, handle or userId',
  }),
  O('POST', '/api/admin/roles', {
    tag: 'Jurisdictions',
    auth: true,
    summary: 'Same grant as POST /api/jurisdictions/:id/roles.',
    body: 'jurisdictionId, role, handle or userId',
  }),
  O('POST', '/api/admin/grant', {
    tag: 'Jurisdictions',
    auth: true,
    summary: 'Alias of POST /api/admin/roles.',
    body: 'jurisdictionId, role, handle or userId',
  }),
  R('/api/users', {
    tag: 'Jurisdictions',
    auth: true,
    summary: 'Platform admin lists accounts and their jurisdiction grants. A read-only key may list. It cannot change roles.',
  }),
  O('PATCH', '/api/users/:id', {
    tag: 'Jurisdictions',
    auth: true,
    summary:
      'Platform admin sets a role the account is already allowed to grant: voter, observer, clerk, registrar, disqualification_officer, tally_operator, or election_staff.',
    body: 'role',
  }),
  R('/api/reason-codes', {
    tag: 'Jurisdictions',
    summary: 'Public disqualification reason catalog.',
  }),

  R('/api/pages', {
    tag: 'Pages',
    summary: 'Published public pages and the shared-contract site view.',
  }),
  R('/api/pages/:slug', {
    tag: 'Pages',
    summary: 'One published page.',
  }),
  R('/api/site', {
    tag: 'Pages',
    summary: 'Public site record, including pinned contract addresses.',
  }),
  R('/api/office/site', {
    tag: 'Pages',
    auth: true,
    summary: 'Clerk reads the office site record.',
  }),
  O('PATCH', '/api/office/site', {
    tag: 'Pages',
    auth: true,
    summary: 'Clerk pins shared contract addresses. Environment pins win over the stored site.',
  }),
  R('/api/office/pages', {
    tag: 'Pages',
    auth: true,
    summary: 'Clerk lists CMS pages, including drafts they may edit.',
  }),
  O('POST', '/api/office/pages', {
    tag: 'Pages',
    auth: true,
    summary: 'Clerk creates a page.',
  }),
  R('/api/office/pages/:id', {
    tag: 'Pages',
    auth: true,
    summary: 'Clerk reads one CMS page.',
  }),
  O('PATCH', '/api/office/pages/:id', {
    tag: 'Pages',
    auth: true,
    summary: 'Clerk edits a CMS page.',
  }),
  O('DELETE', '/api/office/pages/:id', {
    tag: 'Pages',
    auth: true,
    summary: 'Clerk deletes a CMS page.',
  }),

  R('/api/terms', {
    tag: 'Terms',
    summary: 'Current Terms of Use metadata and whether the caller has accepted this PDF hash.',
  }),
  R('/api/terms.pdf', {
    tag: 'Terms',
    summary: 'Terms PDF bytes. SHA-256 is in the X-Pdf-SHA256 header.',
  }),
  R('/terms.pdf', {
    tag: 'Terms',
    summary: 'Same Terms PDF as GET /api/terms.pdf.',
  }),
  V('POST', '/api/terms/view', {
    tag: 'Terms',
    summary: 'Record that the signed-in person viewed the Terms.',
  }),
  V('POST', '/api/terms/accept', {
    tag: 'Terms',
    auth: true,
    summary: 'Accept the current Terms. Acceptance stores the SHA-256 of the PDF bytes.',
    body: 'acceptedTerms',
  }),

  R('/api/feedback', {
    tag: 'Feedback',
    summary: 'Feedback form limits, categories, and whether the operator inbox is configured.',
  }),
  V('POST', '/api/feedback', {
    tag: 'Feedback',
    summary:
      'Send one feedback message. This is also how a person contacts support. Rate-limited. A read-only key is refused because the call sends mail.',
    body: 'category, name, email, message, acceptedTerms',
  }),

  R('/api/receipts/metrics', {
    tag: 'Receipts',
    summary: 'Public receipt metrics and hourly turnout. No candidate and no option.',
  }),
  lookup('/api/receipts/verify', {
    tag: 'Receipts',
    summary: 'Check a hash-only receipt or its locked PDF. Returns whether the ballot counted. Never returns a choice.',
    body: 'proof or receipt text, or PDF bytes',
  }),
  V('POST', '/api/receipts/email', {
    tag: 'Receipts',
    auth: true,
    summary: 'Email the voter their hash-only receipt after the ballot is accepted.',
  }),
  V('POST', '/api/receipts/pdf', {
    tag: 'Receipts',
    auth: true,
    summary: 'Download the locked receipt PDF for a ballot this caller may access.',
  }),

  R('/api/outcomes', {
    tag: 'Outcomes',
    summary: 'Every election grouped before, during, and after voting. No unofficial option counts during the open window.',
  }),
  R('/api/outcomes/:id', {
    tag: 'Outcomes',
    summary: 'One election’s public outcome monitor.',
  }),
  R('/api/outcomes/reports', {
    tag: 'Outcomes',
    summary: 'Issued official outcome reports.',
  }),
  R('/api/outcomes/reports/:id', {
    tag: 'Outcomes',
    summary: 'One official outcome report record.',
  }),
  R('/api/outcomes/reports/:id/pdf', {
    tag: 'Outcomes',
    summary: 'Locked official outcome PDF.',
  }),
  lookup('/api/outcomes/verify', {
    tag: 'Outcomes',
    summary: 'Check an official outcome PDF was not modified.',
    body: 'pdf bytes or id',
  }),
  R('/api/me/outcome-subscriptions', {
    tag: 'Outcomes',
    auth: true,
    summary: 'Elections whose official PDF this person will be emailed. Subscription is opt-in; voting never subscribes anyone.',
  }),
  V('PUT', '/api/me/outcome-subscriptions/:electionId', {
    tag: 'Outcomes',
    auth: true,
    summary: 'Subscribe or confirm a subscription to an official outcome PDF.',
  }),
  V('POST', '/api/me/outcome-subscriptions', {
    tag: 'Outcomes',
    auth: true,
    summary: 'Subscribe the caller to an election’s official outcome PDF.',
    body: 'electionId',
  }),
  R('/api/admin/outcome-report-template', {
    tag: 'Outcomes',
    auth: true,
    summary: 'Platform admin reads the official outcome PDF template. QR and hash seals stay required.',
  }),
  O('PATCH', '/api/admin/outcome-report-template', {
    tag: 'Outcomes',
    auth: true,
    summary: 'Platform admin edits template copy. QR and hash seals cannot be removed.',
  }),
  O('POST', '/api/admin/outcome-report-template/preview', {
    tag: 'Outcomes',
    auth: true,
    summary: 'Platform admin previews the outcome PDF template.',
  }),

  R('/api/explorer/disclosure', {
    tag: 'Explorer',
    summary: 'Hourly disclosure window the explorer uses.',
  }),
  R('/api/explorer/blocks', {
    tag: 'Explorer',
    summary: 'Poll explorer blocks.',
  }),
  R('/api/explorer/blocks/:n', {
    tag: 'Explorer',
    summary: 'One poll explorer block.',
  }),
  R('/api/explorer/txs/:hash', {
    tag: 'Explorer',
    summary: 'One poll explorer row. Ballot plaintext is not a field.',
  }),
  R('/api/explorer/nullifiers/:value', {
    tag: 'Explorer',
    summary: 'Whether a nullifier was accepted. The nullifier does not reveal the choice or the person.',
  }),
  R('/api/explorer/search', {
    tag: 'Explorer',
    summary: 'Search blocks, transactions, and elections.',
  }),
  R('/api/explorer/elections/:id', {
    tag: 'Explorer',
    summary: 'Explorer view of one election.',
  }),
  R('/api/explorer/rollup', {
    tag: 'Explorer',
    summary: 'What the L2 operator has brought to Ethereum for civic votes: each batch with its time, how many ballots and requests it holds, its L1 transactions, and whether it is final. status.trustedSettlement true: the contract believes the operator and checks no proof. first: the same for the first contract, while this site has votes on it. No ballots, no names, no live ballot count.',
  }),

  R('/api/polls', {
    tag: 'Polls',
    summary:
      'Token polls when POLLS_ENABLED is on. Polls are signal, not binding elections. Omitted from the Node when the flag is off. Drafts are not listed. Archived polls are hidden unless ?archived=only or ?archived=all.',
  }),
  R('/api/polls/:id', {
    tag: 'Polls',
    summary:
      'One token poll. A draft answers 404. state is ANNOUNCED, SCHEDULED, OPEN, CLOSED, TALLYING, TALLIED, or CANCELLED. A cancelled poll carries the public reason. corrections lists any notice that supersedes a published resultHash.',
  }),
  op('POST', '/api/polls', 'officer', {
    tag: 'Polls',
    auth: true,
    apiKey: false,
    summary: `Create a draft token poll. ${OWN} The draft is not public until it is scheduled.`,
    body: 'title, pollType, options, startTime, cutoffTime, weightSource, holdFrom start or vote (balance_hold: tokens held since voting opened, or since the ballot), weighting, snapshotTime or snapshotBlock (erc20_votes), quorum, passThresholdBps, minBallotWeight, summary, body, tags, discussionUrl, jurisdictionId (optional label)',
  }),
  op('PATCH', '/api/polls/:id', 'officer', {
    tag: 'Polls',
    auth: true,
    apiKey: false,
    summary: `Edit a draft, announced, or scheduled poll. ${OWN} An announced or scheduled poll gets a new pollParamsHash. An announced snapshotTime cannot move (409 SNAPSHOT_ANNOUNCED).`,
    body: 'any create field',
  }),
  op('DELETE', '/api/polls/:id', 'officer', {
    tag: 'Polls',
    auth: true,
    apiKey: false,
    summary: `Delete a draft. ${OWN} A scheduled or open poll is cancelled instead.`,
  }),
  op('POST', '/api/polls/:id/schedule', 'officer', {
    tag: 'Polls',
    auth: true,
    apiKey: false,
    summary: `Publish a draft and commit pollParamsHash. ${OWN} A start time in the past is refused with START_IN_PAST unless startNow is true. An erc20_votes poll with a future snapshotTime becomes ANNOUNCED until that block is final.`,
    body: 'startNow (optional)',
  }),
  op('POST', '/api/polls/:id/resolve-snapshot', 'officer', {
    tag: 'Polls',
    auth: true,
    apiKey: false,
    summary: `Fix the snapshot block of an announced erc20_votes poll now, if a finalized block is past snapshotTime. ${OWN} The Node also does this on its own.`,
  }),
  op('POST', '/api/polls/:id/cancel', 'officer', {
    tag: 'Polls',
    auth: true,
    apiKey: false,
    summary: `Cancel an announced, scheduled, or open poll. ${OWN} The reason is public. Accepted ballots are kept and never tallied.`,
    body: 'reason',
  }),
  op('POST', '/api/polls/:id/archive', 'officer', {
    tag: 'Polls',
    auth: true,
    apiKey: false,
    summary: `Archive or unarchive a tallied or cancelled poll. ${OWN} An archived poll is hidden from the default list and still opens by id.`,
    body: 'archived (default true)',
  }),
  op('POST', '/api/polls/:id/corrections', 'officer', {
    tag: 'Polls',
    auth: true,
    apiKey: false,
    summary: `Publish a correction notice for a tallied poll. ${OWN} The stored result is not edited. The notice names the resultHash it supersedes and the public reason.`,
    body: 'reason, correctedOutcome (optional), replacementResultHash (optional)',
  }),
  R('/api/polls/:id/weight', {
    tag: 'Polls',
    summary: 'Read-only token weight for an address. The Node does not move tokens. erc20_votes reports getPastVotes at the Ethereum snapshot.',
  }),
  R('/api/polls/:id/delegates', {
    tag: 'Polls',
    summary: 'Delegates with nonzero getPastVotes at an erc20_votes snapshot. Absent on balance-hold polls.',
  }),
  R('/api/polls/:id/snapshot-proof', {
    tag: 'Polls',
    summary: 'Poseidon membership proof that an address and its voting power are in the snapshot root. Query: address.',
  }),
  R('/api/polls/:id/typed-data', {
    tag: 'Polls',
    summary: 'EIP-712 typed data a holder signs, with its digest (what a Safe or other ERC-1271 wallet signs over). The message shows the poll title and the chosen labels and covers pollParamsHash. Query: address, choices (format 1) or answers as JSON (format 2: several questions, approval or weighted).',
  }),
  lookup('/api/polls/:id/typed-data', {
    tag: 'Polls',
    summary: 'The same typed data, with the selection in the body: { address, choices } or { address, answers: [{ questionId, choices, shares }] }, optional issuedAt.',
  }),
  lookup('/api/polls/proposals/typed-data', {
    tag: 'Polls',
    summary: 'POLL_PROPOSERS=holders or both: the EIP-712 TokenPollProposal an ERC-20 holder signs. Body: { proposer, params, issuedAt? }. Answers with draftHash and digest. Nothing is stored.',
  }),
  V('POST', '/api/polls/proposals', {
    tag: 'Polls',
    summary: 'POLL_PROPOSERS=holders or both: create and schedule a poll from a holder\'s signed proposal. The holder needs POLL_PROPOSAL_THRESHOLD at the latest finalized block. An erc20_votes proposal needs a snapshotTime in the future. No account on this site is required.',
  }),
  V('POST', '/api/polls/:id/ballots', {
    tag: 'Polls',
    summary: 'Submit a signed token-poll ballot. No account on this site is required. A read-only key is refused.',
  }),
  O('POST', '/api/polls/:id/tally', {
    tag: 'Polls',
    auth: true,
    summary:
      'A tally operator (for the poll jurisdiction or the whole site) or a platform admin posts the official tally of a closed token poll. Other accounts receive 403. Counts come from accepted ballots. A cancelled poll is never tallied.',
  }),
  R('/api/polls/:id/results', {
    tag: 'Polls',
    summary: 'Token poll results after tally.',
  }),
  R('/api/polls/:id/artifacts', {
    tag: 'Polls',
    summary: 'Token poll auditor pack.',
  }),
  R('/api/polls/:id/ballots.json', {
    tag: 'Polls',
    summary: 'Disclosed token-poll ballots.',
  }),
  R('/api/polls/:id/outcome.pdf', {
    tag: 'Polls',
    summary: 'Token poll outcome PDF.',
  }),

  R('/api/delegates', {
    tag: 'Delegates',
    summary:
      'Delegate directory for the host token (with polls on). Each signed profile with its getPastVotes voting power at the latest finalized Ethereum block, delegator count from the replayed DelegateChanged logs when ready, and how many signed delegations wait for it. Withdrawn and hidden profiles are left out.',
  }),
  lookup('/api/delegates/typed-data', {
    tag: 'Delegates',
    summary:
      'The exact EIP-712 DelegateProfile (or, with withdraw: true, DelegateProfileWithdrawal) to sign, with the normalized fields and the digest. Sends nothing.',
    body: 'delegate, name, statement (Markdown), links (http(s), up to 5), issuedAt (optional), withdraw (optional)',
  }),
  V('POST', '/api/delegates', {
    tag: 'Delegates',
    summary:
      'Publish or replace a delegate profile signed by the delegate address (ordinary signature or ERC-1271). A newer issuedAt replaces the profile and adds one to its revision. The address must hold the token or have voting power. No account on this site is required.',
    body: 'delegate, name, statement, links, issuedAt, signature',
  }),
  R('/api/delegates/:address', {
    tag: 'Delegates',
    summary:
      'One address: its profile (or null), voting power at the latest finalized block, delegator count, and its queue of signed delegations. A hidden profile shows the public reason only.',
  }),
  V('POST', '/api/delegates/:address/withdraw', {
    tag: 'Delegates',
    summary: 'Withdraw a delegate profile with a signed DelegateProfileWithdrawal from the same address.',
    body: 'issuedAt, signature',
  }),
  op('POST', '/api/delegates/:address/moderation', 'officer', {
    tag: 'Delegates',
    auth: true,
    apiKey: false,
    summary: `Hide a delegate profile with a public reason, or show it again. ${OWN} Logged in the site audit log.`,
    body: 'hidden (default true), reason',
  }),
  R('/api/delegates/delegation-typed-data', {
    tag: 'Delegates',
    summary:
      "The token's own EIP-712 Delegation(delegatee, nonce, expiry) for delegateBySig: domain from ERC-5267 eip712Domain() or name(), version 1, chain id and the token; nonce is nonces(holder). Query: holder, delegatee, expiry (optional, default a week).",
  }),
  V('POST', '/api/delegates/delegations', {
    tag: 'Delegates',
    summary:
      'Queue a signed delegateBySig message. The Node checks that it recovers to the holder, that the nonce is current, that it has not expired and that the holder holds the token. The Node never sends it: anyone may submit it on chain from their own wallet and pay the gas.',
    body: 'holder, delegatee, nonce, expiry, signature (65-byte, not ERC-1271)',
  }),
  R('/api/delegates/delegations', {
    tag: 'Delegates',
    summary:
      'Signed delegations, re-checked against the token on read: pending, done (the holder now delegates to the delegatee), stale (the nonce was used), expired, or superseded. Query: delegatee, holder, status (default pending, or all).',
  }),

  R('/api/landing', {
    tag: 'Landing page',
    summary:
      'The published landing page for this caller: sections (already filtered by audience), sanitized header and footer HTML, and the custom CSS address. With ?preview=1 an account that holds edit_layout gets the draft instead; anyone else still gets the published page.',
    example: {
      response: { landing: { version: 1, sections: [{ id: 'intro', type: 'intro', visible: true, audience: 'all', langs: [], cssClass: '', anchor: '', props: { kicker: '', heading: '', lede: '' } }] }, headerHtml: '', footerHtml: '', hasCustomCss: false, preview: false, cssVersion: 'e3b0c44298fc1c14', cssUrl: null, nfp: true },
    },
  }),
  R('/site/custom.css', {
    tag: 'Landing page',
    summary: 'The published custom CSS (text/css, ETag). ?preview=1 returns the draft to an account that holds edit_layout.',
  }),
  R('/site/:file', {
    tag: 'Landing page',
    summary: 'Versioned custom CSS, /site/custom-<hash>.css, as linked from every public page (cached as immutable).',
  }),
  R('/api/landing/draft', {
    tag: 'Landing page',
    auth: true,
    gate: 'key read, account holds edit_layout',
    summary:
      'The draft theme (landing sections, css, headerHtml, footerHtml) with revision, meta (published version, fork files, source), warnings, the section schema and limits. The ETag header is the revision. When there is no draft, the draft equals the published theme.',
    example: {
      response: { draft: { landing: { version: 1, sections: [] }, css: '', headerHtml: '', footerHtml: '' }, revision: 7, meta: { revision: 7, hasDraft: true, publishedVersion: 3, source: 'published' }, warnings: [], nfp: true },
    },
  }),
  O('PUT', '/api/landing/draft', {
    tag: 'Landing page',
    auth: true,
    gate: 'key officer, account holds edit_layout',
    summary:
      'Replace the draft. Parts you leave out keep their draft value. Validated exactly like the editor, an import or a fork file. Send If-Match: "<revision>" or baseRevision; a stale revision gets 409 REVISION_CONFLICT. Nothing goes live until publish.',
    body: 'landing { sections[] }, css, headerHtml, footerHtml, baseRevision',
    example: {
      request: { baseRevision: 7, landing: { sections: [{ id: 'welcome', type: 'hero', props: { heading: 'Welcome to the Springfield vote', buttons: [{ label: 'Register', href: '/register' }] } }] }, css: '.landing-hero { border-radius: 1rem; }' },
      response: { revision: 8, draft: { landing: { version: 1, sections: ['…'] } }, warnings: [], nfp: true },
    },
  }),
  O('POST', '/api/landing/draft/sections', {
    tag: 'Landing page',
    auth: true,
    gate: 'key officer, account holds edit_layout',
    summary: 'Add one section to the draft (at position, default the end). A missing or taken id is replaced with a new one. Returns 201 with sectionId.',
    body: 'section { id?, type, visible, audience, langs, cssClass, anchor, props }, position, baseRevision',
    example: {
      request: { baseRevision: 8, position: 1, section: { type: 'rich_text', props: { markdown: '## Polling places\n\nOpen **7am to 8pm**. See [the FAQ](/faq).' } } },
      response: { sectionId: 'rich-text-1', revision: 9, nfp: true },
    },
  }),
  O('PATCH', '/api/landing/draft/sections/:sectionId', {
    tag: 'Landing page',
    auth: true,
    gate: 'key officer, account holds edit_layout',
    summary: 'Update one draft section: visible, audience, langs, cssClass, anchor, and props (merged into the current props). The type cannot change.',
    body: 'visible, audience, langs, cssClass, anchor, props, baseRevision',
    example: { request: { baseRevision: 9, visible: false, props: { heading: 'New heading' } } },
  }),
  O('DELETE', '/api/landing/draft/sections/:sectionId', {
    tag: 'Landing page',
    auth: true,
    gate: 'key officer, account holds edit_layout',
    summary: 'Delete one draft section. Send If-Match with the revision.',
  }),
  O('POST', '/api/landing/draft/sections/:sectionId/move', {
    tag: 'Landing page',
    auth: true,
    gate: 'key officer, account holds edit_layout',
    summary: 'Move one draft section up or down by one, or to a position (0 is the top).',
    body: 'direction (up or down) or to, baseRevision',
    example: { request: { baseRevision: 10, direction: 'up' }, response: { sectionId: 'rich-text-1', position: 0, revision: 11, nfp: true } },
  }),
  O('POST', '/api/landing/draft/sections/:sectionId/duplicate', {
    tag: 'Landing page',
    auth: true,
    gate: 'key officer, account holds edit_layout',
    summary: 'Copy one draft section just below itself (the copy gets a new id and no anchor).',
    body: 'baseRevision',
  }),
  O('POST', '/api/landing/publish', {
    tag: 'Landing page',
    auth: true,
    gate: 'key officer, account holds edit_layout',
    summary: 'Make the draft live on "/" and every public page, and keep it in the history (last 20 versions). Written to the site-admin audit log.',
    body: 'baseRevision',
    example: { request: { baseRevision: 11 }, response: { version: 4, revision: 12, nfp: true } },
  }),
  O('POST', '/api/landing/discard', {
    tag: 'Landing page',
    auth: true,
    gate: 'key officer, account holds edit_layout',
    summary: 'Throw the draft away. The published page does not change.',
    body: 'baseRevision',
  }),
  O('POST', '/api/landing/reset', {
    tag: 'Landing page',
    auth: true,
    gate: 'key officer, account holds edit_layout',
    summary: 'Go back to the fork default: the files in site/ (landing.json, custom.css, header.html, footer.html) or the built-in page. Drops the draft and the published theme; the history stays.',
    body: 'baseRevision',
  }),
  R('/api/landing/history', {
    tag: 'Landing page',
    auth: true,
    gate: 'key read, account holds edit_layout',
    summary: 'The last 20 published versions: version, publishedAt, by, keyId, section count, CSS size.',
  }),
  R('/api/landing/history/:version', {
    tag: 'Landing page',
    auth: true,
    gate: 'key read, account holds edit_layout',
    summary: 'One published version with its full theme.',
  }),
  O('POST', '/api/landing/history/:version/restore', {
    tag: 'Landing page',
    auth: true,
    gate: 'key officer, account holds edit_layout',
    summary: 'Copy a published version into the draft. With publish true it goes live at once.',
    body: 'publish, baseRevision',
  }),
  R('/api/landing/export', {
    tag: 'Landing page',
    auth: true,
    gate: 'key read, account holds edit_layout',
    summary: 'Download the published theme (or ?source=draft) as one JSON theme file another fork can import.',
    example: { response: { format: 'zk-voting-theme', formatVersion: 1, name: '', exportedAt: '2026-12-13T12:00:00.000Z', theme: { landing: { version: 1, sections: ['…'] }, css: '', headerHtml: '', footerHtml: '' } } },
  }),
  O('POST', '/api/landing/import', {
    tag: 'Landing page',
    auth: true,
    gate: 'key officer, account holds edit_layout',
    summary: 'Import a theme file into the draft, validated exactly like a normal save. Publish to make it live.',
    body: 'the theme file (format zk-voting-theme), or { file, baseRevision }',
  }),

  R('/api/mail/templates', {
    tag: 'Mail',
    auth: true,
    summary: 'Platform admin lists operator mail templates stored on the Node. Mail is never written on chain.',
  }),
  R('/api/mail/templates/:id', {
    tag: 'Mail',
    auth: true,
    summary: 'Platform admin previews one operator mail template, including api_key.created.',
  }),
  R('/api/mail/outbox', {
    tag: 'Mail',
    auth: true,
    summary: 'Platform admin lists queued operator mail. Bodies stay on the detail route.',
  }),
  R('/api/mail/outbox/:id', {
    tag: 'Mail',
    auth: true,
    summary: 'Platform admin reads one outbox message, including text and HTML.',
  }),
];

function specificity(path) {
  const segs = path.split('/').filter(Boolean);
  const statics = segs.filter((seg) => !seg.startsWith(':')).length;
  return statics * 100 + segs.length;
}

const COMPILED = BOT_OPERATIONS.map((entry) => ({
  ...entry,
  score: specificity(entry.path),
  re: new RegExp(
    `^${entry.path
      .split('/')
      .map((seg) => (seg.startsWith(':') ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      .join('/')}/?$`,
  ),
})).sort((a, b) => b.score - a.score);

export function matchBotOperation(method, path) {
  const verb = String(method || '').toUpperCase();
  const clean = String(path || '').split('?')[0];
  return COMPILED.find((entry) => entry.method === verb && entry.re.test(clean)) || null;
}

export function assertBotCopy(text, label = 'bot docs') {
  if (BOT_DOC_BANNED.test(String(text || ''))) {
    throw new Error(`${label} mentions host-only administration`);
  }
}

for (const entry of BOT_OPERATIONS) {
  assertBotCopy(`${entry.summary}\n${entry.body}\n${entry.path}`, entry.path);
}

export function botLevelsGuide() {
  return [
    {
      id: 'read',
      label: 'Read-only',
      summary:
        'GET and HEAD, plus receipt and outcome verification. Cannot create, vote, register, email, or change a profile.',
    },
    {
      id: 'voter',
      label: 'Voter',
      summary:
        'Read-only plus this person’s own actions: contact email, vote PIN, registration request, ballot submit, identity methods, notifications, feedback, and outcome subscriptions.',
    },
    {
      id: 'officer',
      label: 'Officer',
      summary:
        'Voter plus the clerk, registrar, disqualification officer, tally operator, election staff, and platform admin routes this account is already allowed to call. A key does not add a role the person does not hold.',
    },
  ];
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function botDiscovery() {
  return {
    nfp: true,
    notForProfit: true,
    product: brandName(),
    app: 'zk-voting',
    documentation: '/api',
    openapi: '/api/openapi.json',
    llms: '/api/llms.txt',
    profile: '/me',
    support: '/feedback',
    authentication: {
      type: 'apiKey',
      headers: ['Authorization: Bearer rk_…', 'X-Api-Key: rk_…'],
      secretPrefix: 'rk_',
      create: 'Browser session on /me, or POST /api/me/api-keys with the session cookie. An API key cannot mint another key.',
      revoke: 'DELETE /api/me/api-keys/:id',
      secretShownOnce: true,
      emailTemplate: 'api_key.created',
    },
    levels: botLevelsGuide(),
    expirations: [...API_KEY_EXPIRATIONS],
    defaultExpiration: API_KEY_DEFAULT_EXPIRATION,
    defaultLevel: 'read',
    operations: BOT_OPERATIONS.map((entry) => ({
      method: entry.method,
      path: entry.path,
      minLevel: entry.minLevel,
      auth: entry.auth,
      apiKey: entry.apiKey,
      tag: entry.tag,
      summary: entry.summary,
      ...(entry.body ? { body: entry.body } : {}),
      ...(entry.example ? { example: entry.example } : {}),
    })),
  };
}

function openApiPathSchema(path, name) {
  if (name === 'index') return { type: 'integer', minimum: 0 };
  if (name === 'questionId' || name === 'optionId' || name === 'slug') {
    return { type: 'string', description: 'Ballot label or public slug. Not a count of people.' };
  }
  if (path.startsWith('/api/mail/templates') && name === 'id') {
    return { type: 'string', description: 'Stable mail template name.' };
  }
  if (['id', 'partyId', 'requestId', 'methodId', 'electionId'].includes(name)) {
    return {
      type: 'string',
      format: 'uuid',
      description: 'UUID. Sequential integers are rejected so the path does not reveal how many records exist.',
    };
  }
  return { type: 'string' };
}

export function renderOpenApi() {
  const paths = {};
  for (const entry of BOT_OPERATIONS) {
    const item = paths[entry.path] || {};
    const parameters = [];
    for (const match of entry.path.matchAll(/:([A-Za-z0-9_]+)/g)) {
      parameters.push({
        name: match[1],
        in: 'path',
        required: true,
        schema: openApiPathSchema(entry.path, match[1]),
      });
    }
    const operation = {
      tags: [entry.tag],
      operationId: `${entry.method.toLowerCase()}_${entry.path.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}`,
      summary: entry.summary,
      description: [
        entry.summary,
        entry.apiKey
          ? `Minimum API key level: ${entry.minLevel}. The account’s own role is still enforced.`
          : 'An API key is refused. Use a browser session or the sign-in flow.',
        entry.auth ? 'Caller must be authenticated.' : 'Authentication is optional unless noted.',
        entry.body ? `JSON body: ${entry.body}.` : '',
        'Errors are JSON: { "error": string, "nfp": true, "code"?: string }.',
      ]
        .filter(Boolean)
        .join(' '),
      'x-zk-voting-min-level': entry.minLevel,
      'x-zk-voting-api-key': entry.apiKey,
      responses: {
        200: { description: 'JSON body. nfp is true.' },
        201: { description: 'Created. JSON body. nfp is true.' },
        400: { description: 'Invalid request.' },
        401: { description: 'Missing, revoked, or expired credential.' },
        403: { description: 'The key level or the account role does not allow this call.' },
        404: { description: 'Not found.' },
      },
    };
    if (parameters.length) operation.parameters = parameters;
    if (entry.auth) {
      operation.security = [{ bearerAuth: [] }, { apiKeyHeader: [] }];
    }
    if (entry.body && entry.method !== 'GET') {
      operation.requestBody = {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              description: entry.body,
            },
            ...(entry.example?.request ? { example: entry.example.request } : {}),
          },
        },
      };
    }
    if (entry.example?.response) {
      operation.responses[200] = {
        description: 'JSON body. nfp is true.',
        content: { 'application/json': { example: entry.example.response } },
      };
    }
    item[entry.method.toLowerCase()] = operation;
    paths[entry.path] = item;
  }
  return {
    openapi: '3.0.3',
    info: {
      title: `${brandName()} bot API`,
      version: '1.0.0',
      description:
        'NOT FOR PROFIT civic voting API for an external bot. Create a personal API key on /me. Send Authorization: Bearer rk_… or X-Api-Key. Levels: read, voter, officer. Expiration: 7d, 30d, 90d, 180d, 365d, or never (default 30d).',
      license: { name: 'AGPL-3.0-or-later' },
    },
    servers: [{ url: '/' }],
    tags: [...new Set(BOT_OPERATIONS.map((entry) => entry.tag))].map((name) => ({ name })),
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'rk_',
          description: 'Personal API key. Example: Authorization: Bearer rk_…',
        },
        apiKeyHeader: {
          type: 'apiKey',
          in: 'header',
          name: 'X-Api-Key',
          description: 'Personal API key. Same secret as the bearer token.',
        },
      },
    },
    paths,
  };
}

function guideBody() {
  const lines = [];
  lines.push(`# ${brandName()} bot API`);
  lines.push('');
  lines.push('> NOT FOR PROFIT — civic public good. Not a commercial product. No token. No fees to voters.');
  lines.push('');
  lines.push(
    'A person signs in at `/me` and creates one or more API keys. An external bot reads this guide, `GET /api`, or `GET /api/openapi.json`, then calls the JSON API with a key. The key can use the routes below, up to its level and the roles that person already holds.',
  );
  lines.push('');
  lines.push('## Authentication');
  lines.push('');
  lines.push('Send either header:');
  lines.push('');
  lines.push('- `Authorization: Bearer rk_…`');
  lines.push('- `X-Api-Key: rk_…`');
  lines.push('');
  lines.push(
    'The secret is displayed once, in the create response, and cannot be shown again. Only a SHA-256 hash is stored. Revoked and expired keys receive `401`. A read-only key that calls a write receives `403` with `code` `API_KEY_SCOPE`.',
  );
  lines.push('');
  lines.push('Create and revoke from the profile while the browser session is signed in:');
  lines.push('');
  lines.push('```http');
  lines.push('POST /api/me/api-keys');
  lines.push('Content-Type: application/json');
  lines.push('Cookie: zk-voting.sid=…');
  lines.push('');
  lines.push('{ "name": "assistant", "level": "read", "expiresIn": "30d" }');
  lines.push('```');
  lines.push('');
  lines.push(
    '`level` is `read`, `voter`, or `officer`. `expiresIn` is `7d`, `30d`, `90d`, `180d`, `365d`, or `never`. The default expiration is `30d`. The default level is `read`. An API key cannot call `POST /api/me/api-keys`. A voter or officer key can revoke with `DELETE /api/me/api-keys/:id`.',
  );
  lines.push('');
  lines.push(
    'Creating a key sends the transactional template `api_key.created` to the account contact email, or the primary email when no contact email is set. The message says an API key was created. If the person did not create it, they contact support as soon as possible at `/feedback` and revoke the key on `/me`. The email does not contain the API key.',
  );
  lines.push('');
  lines.push('## Levels');
  lines.push('');
  for (const level of botLevelsGuide()) {
    lines.push(`- \`${level.id}\` (${level.label}). ${level.summary}`);
  }
  lines.push('');
  lines.push(
    'WebAuthn ceremonies need a WebAuthn client. Email and Ethereum sign-in can be completed by a bot that can read mail or sign. A personal API key is the path that skips that ceremony. Sign-in routes refuse an API key so a key cannot mint a browser session.',
  );
  lines.push('');
  lines.push('## Identifiers');
  lines.push('');
  lines.push(
    'Path parameters named `id`, `partyId`, `requestId`, `methodId`, and `electionId` are UUIDs. A sequential integer is rejected with `400` and `code` `ID_NOT_UUID`. Counting `1`, `2`, `3` would reveal how many people, contests, keys, or other records exist.',
  );
  lines.push('');
  lines.push(
    'The numeric `localElectionId` (the poll circuit’s uint256) and a civic vote’s `rollupElectionId` on L1 are fields inside the election object. Neither is a path id. Human short links `/v/{code}` and `/e/{code}` redirect to `/vote/{uuid}` and are not accepted on `/api/elections/:id`.',
  );
  lines.push('');
  lines.push(
    'These path values are not record counts: `questionId` and `optionId` are ballot labels, `guardians/:index` is a ceremony slot, `/api/mail/templates/:id` is a template name, and `/api/pages/:slug` is a public page slug. A new jurisdiction is assigned a UUID.',
  );
  lines.push('');
  lines.push('## Calling the API');
  lines.push('');
  lines.push('```bash');
  lines.push('curl -sS \\');
  lines.push('  -H "Authorization: Bearer $ZK_VOTING_API_KEY" \\');
  lines.push('  -H "Accept: application/json" \\');
  lines.push('  "$ORIGIN/api/me"');
  lines.push('```');
  lines.push('');
  lines.push(
    'JSON errors look like `{ "error": "…", "nfp": true, "code": "…" }`. Successful JSON includes `"nfp": true`. Ballot choice is never a response field. Public turnout publishes hourly from the first ballot, after the hour closes, the disclosure delay elapses, and the block meets the floor.',
  );
  lines.push('');
  lines.push('Machine-readable copies:');
  lines.push('');
  lines.push('- `GET /api/openapi.json`');
  lines.push('- `GET /api/llms.txt`');
  lines.push('- `GET /api?format=json`');
  lines.push('- Repo guide: `docs/BOT_API.md`');
  lines.push('');
  lines.push('## Routes');
  lines.push('');
  let tag = '';
  for (const entry of BOT_OPERATIONS) {
    if (entry.tag !== tag) {
      tag = entry.tag;
      lines.push(`### ${tag}`);
      lines.push('');
    }
    const who = entry.gate || `key ${entry.minLevel}`;
    const gate = entry.apiKey ? `${who}${entry.auth ? ', signed in' : ''}` : 'API key refused';
    const body = entry.body ? ` Body: ${entry.body}.` : '';
    lines.push(`- \`${entry.method} ${entry.path}\` (${gate}). ${entry.summary}${body}`);
    if (entry.example?.request) lines.push(`  Request example: \`${JSON.stringify(entry.example.request)}\``);
    if (entry.example?.response) lines.push(`  Response example: \`${JSON.stringify(entry.example.response)}\``);
  }
  lines.push('');
  lines.push('Routes that are not listed here reject a personal API key.');
  lines.push('');
  lines.push('Civic public good. Not a commercial product.');
  lines.push('');
  return lines.join('\n');
}

export function renderBotGuideMarkdown() {
  const text = guideBody();
  assertBotCopy(text, 'bot guide');
  return text;
}

export function renderRepoLlmsTxt() {
  const text = [
    `# ${brandName()} (zk-voting)`,
    '',
    '> NOT FOR PROFIT — civic public good. Not a commercial product.',
    '',
    `This repository is a zero-knowledge voting monorepo (product name ${brandName()}). Read it in this order when answering questions or calling the Node API.`,
    '',
    '## Bot API',
    '',
    'A running Node publishes the user API for external bots:',
    '',
    '- Documentation page: `/api`',
    '- OpenAPI: `/api/openapi.json`',
    '- Live LLM guide: `/api/llms.txt`',
    '- Repo guide: `docs/BOT_API.md`',
    '',
    'A person creates API keys on the signed-in profile `/me`.',
    '',
    '- Levels: `read` (read-only), `voter`, `officer`',
    '- Expiration: `7d`, `30d`, `90d`, `180d`, `365d`, `never` (default `30d`)',
    '- Header: `Authorization: Bearer rk_…` or `X-Api-Key: rk_…`',
    '- Many keys, each with its own level and expiration. Revoke with `DELETE /api/me/api-keys/:id`.',
    '- Creating a key emails template `api_key.created`. If the person did not create the key, they contact support as soon as possible.',
    '- Path ids (`id`, `partyId`, `requestId`, `methodId`, `electionId`) are UUIDs. Sequential integers are rejected (`ID_NOT_UUID`).',
    '',
    '## Product map',
    '',
    `- \`README.md\` — what ${brandName()} is for and how to run it`,
    '- `setup.sh`, `update.sh` — install a site with Docker, and update it (`docs/self-hosting/docker-compose.md`)',
    '- `docs/ARCHITECTURE.md` — packages and interfaces',
    '- `docs/BOT_API.md` — every bot route',
    '- `docs/self-hosting/customizing.md` — landing page builder, custom CSS and header / footer HTML, and their API',
    '- `docs/IDENTITY.md` — person, emails, passkeys, vote PIN',
    '- `apps/node` — Express API and vanilla JS pages',
    '- `../smart-contracts/` (repository root) — ZkVotingRollupV2, the one L1 contract on which every site has an L2 of its own; the first ZkVotingRollup, for older votes',
    '- `l2/rollup/` — L2 operator: brings the ballots of civic votes to L1 in batches, with proofs',
    '- `prover/` — circuits and prover for civic votes (Rust)',
    '- `packages/ballot/` — what voters’ and guardians’ devices run',
    '- `tools/auditor/` — checks a civic vote or a poll without believing the site (`docs/AUDITOR.md`)',
    '',
    'Ballot choice is never printed on a receipt or in an API response.',
    '',
  ].join('\n');
  assertBotCopy(text, 'llms.txt');
  return text;
}

export function renderBotHtml() {
  const discovery = botDiscovery();
  const groups = new Map();
  for (const entry of BOT_OPERATIONS) {
    if (!groups.has(entry.tag)) groups.set(entry.tag, []);
    groups.get(entry.tag).push(entry);
  }
  const toc = [...groups.keys()]
    .map(
      (tag) =>
        `<li><a href="#${escapeHtml(tag.toLowerCase().replace(/[^a-z0-9]+/g, '-'))}">${escapeHtml(tag)}</a></li>`,
    )
    .join('');
  const sections = [...groups.entries()]
    .map(([tag, rows]) => {
      const id = tag.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const body = rows
        .map((entry) => {
          const gate = entry.apiKey
            ? escapeHtml(entry.minLevel)
            : 'session';
          return `<tr>
            <td><code>${escapeHtml(entry.method)}</code></td>
            <td><code>${escapeHtml(entry.path)}</code></td>
            <td>${gate}</td>
            <td>${entry.auth ? 'Yes' : 'No'}</td>
            <td>${escapeHtml(entry.summary)}${entry.body ? ` <span class="muted">Body: ${escapeHtml(entry.body)}.</span>` : ''}</td>
          </tr>`;
        })
        .join('');
      return `<section aria-labelledby="${id}-heading">
        <h2 id="${id}-heading">${escapeHtml(tag)}</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Method</th>
                <th scope="col">Path</th>
                <th scope="col">Minimum key</th>
                <th scope="col">Sign-in</th>
                <th scope="col">What a bot does</th>
              </tr>
            </thead>
            <tbody>${body}</tbody>
          </table>
        </div>
      </section>`;
    })
    .join('');
  const levels = botLevelsGuide()
    .map(
      (level) =>
        `<li><strong><code>${escapeHtml(level.id)}</code> — ${escapeHtml(level.label)}.</strong> ${escapeHtml(level.summary)}</li>`,
    )
    .join('');
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>Bot API · ${escapeHtml(brandName())}</title>
  <meta name="description" content="How an external bot calls a ${escapeHtml(brandName())} user’s API with a personal key."/>
  <link rel="describedby" href="/api/openapi.json" type="application/json"/>
  <link rel="describedby" href="/api/llms.txt" type="text/plain"/>
  <style>
    :root { color-scheme: light dark; --ink:#19191c; --muted:#525355; --navy:#0063e6; --paper:#f5f5f5; --card:#ffffff; --line:#d6d6d7; --danger:#b91c1c; --gold:#3f5c0a; }
    @media (prefers-color-scheme: dark) {
      :root { --ink:#ebebeb; --muted:#adaeb0; --navy:#30b3ff; --paper:#0e1014; --card:#16181a; --line:#2b2c30; --danger:#ff8d82; --gold:#e0ed34; }
    }
    body { margin:0; font-family: "IBM Plex Sans", ui-sans-serif, system-ui, sans-serif; line-height:1.5; color:var(--ink); background:var(--paper); }
    a { color:var(--navy); }
    .skip { position:absolute; left:-999px; top:0; background:#fff; padding:0.5rem 1rem; }
    .skip:focus { left:0; }
    header, main, footer { max-width:72rem; margin:0 auto; padding:1rem 1.25rem; }
    header { padding-top:1.5rem; }
    .kicker { font-size:0.75rem; font-weight:600; letter-spacing:0.08em; text-transform:uppercase; color:var(--gold); margin:0; }
    h1 { font-size:1.5rem; font-weight:500; line-height:1.2; margin:0.2rem 0 0.6rem; text-decoration:underline; text-underline-offset:0.28rem; text-decoration-thickness:1px; text-decoration-color:color-mix(in srgb, var(--gold) 80%, transparent); }
    h2 { margin-top:2rem; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:0.92em; }
    pre { overflow:auto; background:var(--card); border:1px solid var(--line); border-radius:0.5rem; padding:0.8rem 1rem; }
    table { width:100%; border-collapse:collapse; background:var(--card); }
    th, td { text-align:start; vertical-align:top; padding:0.55rem 0.6rem; border-bottom:1px solid var(--line); }
    th { background:var(--paper); color:var(--muted); font-size:0.75rem; letter-spacing:0.04em; text-transform:uppercase; }
    .table-wrap { overflow-x:auto; }
    .muted { color:var(--muted); }
    .notice { background:var(--card); border:1px solid var(--line); border-radius:0.5rem; padding:0.8rem 1rem; }
    .danger { border-color:var(--danger); }
    nav ul { padding-left:1.2rem; }
    footer { color:var(--muted); font-size:0.92rem; }
  </style>
</head>
<body>
  <a class="skip" href="#main">Skip to main content</a>
  <header>
    <p class="kicker">NOT FOR PROFIT</p>
    <h1>${escapeHtml(brandName())} bot API</h1>
    <p>Civic public good. Not a commercial product. No token. No fees to voters.</p>
  </header>
  <main id="main">
    <p>An external bot uses a personal API key to call the same JSON API a signed-in person uses. Create the key on <a href="/me">your profile</a>. Read <a href="/api/openapi.json">OpenAPI</a> or <a href="/api/llms.txt">the plain-text guide</a> if you are a language model.</p>
    <section aria-labelledby="auth-heading">
      <h2 id="auth-heading">How a bot authenticates</h2>
      <p>Send one of these headers on every call:</p>
      <pre><code>Authorization: Bearer rk_…
X-Api-Key: rk_…</code></pre>
      <p>The secret starts with <code>rk_</code>. It is shown once, with a copy button, and cannot be shown again. The Node stores only a SHA-256 hash. The email does not contain the API key.</p>
      <h2 id="ids-heading">Identifiers</h2>
      <p>Path parameters named <code>id</code>, <code>partyId</code>, <code>requestId</code>, <code>methodId</code>, and <code>electionId</code> are UUIDs. A sequential integer is rejected with <code>400</code> and <code>ID_NOT_UUID</code>, so the path does not reveal how many people or records exist. The numeric <code>localElectionId</code> and <code>rollupElectionId</code> stay inside the election object. Short links <code>/v/{code}</code> and <code>/e/{code}</code> redirect to <code>/vote/{uuid}</code> and are not accepted as <code>/api/elections/:id</code>.</p>
      <p>Ballot labels (<code>questionId</code>, <code>optionId</code>), guardian slots (<code>:index</code>), mail template names, and page slugs are not record counts. A new jurisdiction is assigned a UUID.</p>
      <pre><code>curl -sS \\
  -H "Authorization: Bearer $ZK_VOTING_API_KEY" \\
  -H "Accept: application/json" \\
  "$ORIGIN/api/me"</code></pre>
    </section>
    <section aria-labelledby="levels-heading">
      <h2 id="levels-heading">Authorization levels</h2>
      <p>One account can hold many keys. Each key has its own level. The level is a ceiling. The person’s existing role is still enforced.</p>
      <ul>${levels}</ul>
    </section>
    <section aria-labelledby="expiry-heading">
      <h2 id="expiry-heading">Expiration</h2>
      <p>Choose one expiration when you create the key. The default is <code>${escapeHtml(API_KEY_DEFAULT_EXPIRATION)}</code>.</p>
      <ul>
        ${API_KEY_EXPIRATIONS.map((item) => `<li><code>${escapeHtml(item)}</code></li>`).join('')}
      </ul>
      <p>After <code>expiresAt</code>, the key is rejected. <code>never</code> does not expire. Revoke a key from the profile, or with <code>DELETE /api/me/api-keys/:id</code> using a voter or officer key. Revocation takes effect immediately.</p>
    </section>
    <section aria-labelledby="create-heading">
      <h2 id="create-heading">Create a key</h2>
      <p>Sign in, open <a href="/me">/me</a>, and use API keys. The browser session calls:</p>
      <pre><code>POST /api/me/api-keys
Content-Type: application/json

{ "name": "assistant", "level": "read", "expiresIn": "30d" }</code></pre>
      <p><code>level</code> is ${API_KEY_LEVELS.map((level) => `<code>${escapeHtml(level)}</code>`).join(', ')}. An API key cannot create another key.</p>
      <div class="notice danger">
        <p>Creating a key sends the email template <code>api_key.created</code> to the account contact email (or the primary email). The message says an API key was created and does not include the key. If you did not create it, contact support as soon as possible at <a href="/feedback">/feedback</a>, then revoke the key.</p>
      </div>
    </section>
    <section aria-labelledby="errors-heading">
      <h2 id="errors-heading">Errors</h2>
      <p>JSON errors use <code>{ "error": "…", "nfp": true, "code": "…" }</code>. <code>401</code> means the key is missing, unknown, revoked, or expired. <code>403</code> with <code>API_KEY_SCOPE</code> means this key’s level cannot make that call. Ballot choice is never a response field.</p>
    </section>
    <section aria-labelledby="contents-heading">
      <h2 id="contents-heading">Route groups</h2>
      <nav aria-label="Route groups"><ul>${toc}</ul></nav>
      <p>A route that is not listed here rejects a personal API key. Sign-in routes are listed so a bot can complete email or Ethereum login, and they refuse an API key so a key cannot mint a browser session.</p>
    </section>
    ${sections}
  </main>
  <footer>
    <p>NOT FOR PROFIT — ${escapeHtml(brandName())} is a civic public good. Not a commercial product.</p>
    <p>Machine-readable: <a href="/api/openapi.json">/api/openapi.json</a> · <a href="/api/llms.txt">/api/llms.txt</a> · <a href="/api?format=json">/api?format=json</a></p>
  </footer>
</body>
</html>`;
  assertBotCopy(html, 'bot html');
  assertBotCopy(JSON.stringify(discovery), 'bot discovery');
  return html;
}

export function apiKeyAllowsOperation(level, operation) {
  if (!operation || operation.apiKey === false) return false;
  return apiKeyLevelAllows(level, operation.minLevel);
}
