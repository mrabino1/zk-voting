# Passkeys

**NOT FOR PROFIT** — civic public good. Not a commercial product. See [`NOT_FOR_PROFIT.md`](./NOT_FOR_PROFIT.md).

Voters handle no seed phrases and no wallet. A **passkey** (WebAuthn) on their device signs them in, and it gives the device the
secret that their place on a roll and their ballots are made from. The secret never leaves the device. There are two ways to make it:

| For | Code in `apps/node/public` | On the roll |
| --- | --- | --- |
| **Civic votes** | `voter-key.js` | Another number for every vote |
| **Polls**, and votes that are still on the first contract | `passkey-wallet.js` | The same number (`identityCommitment`) in all of them |

This is the note for those who work on that code. How people sign in and register is in [`IDENTITY.md`](./IDENTITY.md), the whole
system in [`ARCHITECTURE.md`](./ARCHITECTURE.md).

---

## Why passkeys

| Problem | Answer |
| --- | --- |
| Seed phrases in a civic vote | There is nothing to write down, and no page ever shows such words. |
| Somebody steals the site's data | The site has only the public key of a passkey. |
| A stolen copy of the browser's data | The PRF output comes from the authenticator, for this site only, after the person has unlocked it. |
| “The voter paid gas, so their address is next to the ballot” | Voters never send a transaction. The site and its L2 pay. |
| From the name to the ballot | The roll has a number, and the ballot does not say which of them it belongs to. |

The secret comes from the WebAuthn extension **PRF** (`hmac-secret`): asked with the same input, a passkey gives the same 32 bytes, and
no other passkey gives them. The site asks for `residentKey: "required"` and `userVerification: "required"`. Before anything of a
passkey goes to the site, the page takes the PRF outputs out (`extensionResultsForServer`), because a password manager may hand them over
in a form that would be sent along.

---

## Civic votes: a secret for each vote

```text
bytes     = prf.eval({ first: "zk-voting:voter:v2", filled up with dots to 32 bytes })
seed      = HKDF-SHA-256(ikm = bytes, salt = "zk-voting:voter:v2", info = "seed", L = 32)
secret    = 4 numbers of the Goldilocks field, i = 0 … 3, each from the first 16 bytes of
            SHA-256("zk-voting v2 voter" || i || seed || "zk-voting vote <id of the vote>")
entry     = Poseidon hash of the secret, 32 bytes                   → on the roll
nullifier = Poseidon(secret, Poseidon(L2, election)), 8 bytes       → with the ballot
```

The steps from the seed on run in WebAssembly (`prover/client`, `voterFromSeed`).

- **Another number in every vote.** Nobody can tell from two rolls that the same person is on both, or match a ballot with an entry.
- **A synced passkey gives the same bytes on every device of its owner.** They can register on one and vote on another.
- **If the passkey has no PRF**, the browser makes 32 random bytes and keeps them in IndexedDB (`zk-voting-voter`), under a key that it uses
  but gives to nobody, not even to a page. Then only this browser can vote, and the page says so. Whoever clears its data loses the
  vote, and has to ask the office for a new device before registration closes.
- `localStorage` has the id of the passkey with which somebody registered for a vote (`zkv-voter:<id>`), so that the browser asks for
  the right one.

The ballot goes to the operator of the L2, or to a relay, without a session (`device-vote.js`,
[`packages/ballot/booth.js`](../packages/ballot/booth.js)). Its proof says that it belongs to somebody on the roll.

---

## Polls and older votes: the wallet

`passkey-wallet.js` asks the passkey for two outputs, with salts that are made for this passkey. After the creation it asks once more
with them (what `prf.eval` gives while a passkey is made only switches the extension on, and is thrown away). HKDF-SHA-256 is that of
WebCrypto, L = 32 unless said otherwise:

```text
saltAccount  = HKDF(ikm = credentialId, salt = "zk-voting:account:v1",  info = decimal chain id)
saltIdentity = HKDF(ikm = credentialId, salt = "zk-voting:identity:v1", info = jurisdictionId)

prf.eval({ first: saltAccount, second: saltIdentity })

(trapdoor || nullifierSecret) = HKDF(ikm = prf.second, salt = "zk-voting:identity:v1", info = "trapdoor+nullifier", L = 64)
account wrap key              = HKDF(ikm = prf.first,  salt = "zk-voting:account:v1",  info = "zk-voting-secp256k1-wrap")

identityCommitment = Poseidon(trapdoor, nullifierSecret)     → on the roll
nullifier          = Poseidon(nullifierSecret, election)     → with the ballot
```

- If the authenticator gives `first` but not `second`, the wallet asks a **second time** with `eval.first = saltIdentity`. It never makes
  the identity out of the account's part.
- `election` is the poll's `localElectionId`, a proxy ballot's own scope, or the number on the first contract. Poseidon is the one over the
  BN254 scalar field; the 32-byte outputs are reduced modulo that field.
- `jurisdictionId` is that of the vote for which the wallet was made, else `demo`. It is kept in the record, and so is the chain id (the
  site's `CHAIN_ID`, default `27427`), so that later votes give the same number.
- **A passkey without PRF cannot vote in polls.** The page says so and asks for another one.
- **Only the browser in which the wallet was made can vote**, also when the passkey is synced: the record is in its IndexedDB.
- **The account's part has no use today.** The wallet wraps 32 random bytes, meant for an Ethereum account of the voter's own. The address that
  the register page shows for this device (`zk-voting-local-address`, from SHA-256 of them) is only a label.

The record is in the store `zk-voting-wallet` (schema 2, record `version` 3, `identityScheme` `prf-hkdf-poseidon-v3`). Records of version 1
and 2 made the identity in another way and cannot be changed over: the page asks for a new passkey, and to register again for votes that
have not started.

Nothing proves to the site that a nullifier belongs to somebody on the roll. What lets a ballot in is the **vote pass**, which only
somebody on the roll gets, once ([Ballot unlinkability](./OPERATOR.md#polls)).

---

## Voters pay no gas

There is no token and no voter fee. Two accounts of the site pay on L1 **at cost**: the site's own for putting votes and rolls there, and
the L2 operator's for batches, proofs and results; the first fills up the second. If the money runs out, what is left waits until there is
more ([Civic votes](./OPERATOR.md#civic-votes), [`voting_cost_estimate.md`](./voting_cost_estimate.md)). Polls cost no gas.

---

## Unlinkability from the ballot

Anybody can see how many numbers are on a roll, one nullifier for each ballot (civic votes: on L1 with a batch; polls: in an hourly
block), and encrypted sums or a ballot's hash.

They cannot, from public data alone:

- match a nullifier with an account, a number on the roll, or a name;
- match a ballot with an answer;
- get an “I voted for X” receipt from the site: there is none.

Caveats, plainly:

- **The office knows who is on the roll**, and which number belongs to whom. That is the legal roll. The ballot does not lead back to it.
- **Time and internet address** can give somebody away to whoever runs the server. For civic votes a relay takes that away; for polls
  nothing does. Do not keep logs next to ballots ([log policy](./OPERATOR.md#vote-log-policy-operators-must-enforce)).
- **Vote buying.** Voters who want to can prove how they voted: the secret is theirs. Passkeys do not solve that, and nothing else here
  does ([ROLLUP-V2 §11](../../docs/proposals/ROLLUP-V2.md#11-what-is-still-open)).
- **The page.** A page that lies, or malware on the device, sees the choice.

---

## Node HTTP

```text
POST /api/auth/passkey/register/begin
POST /api/auth/passkey/register/finish
POST /api/auth/passkey/login/begin
POST /api/auth/passkey/login/finish
GET  /api/me/passkeys
DELETE /api/me/passkeys/:credentialId
POST /api/auth/dev-login            (ALLOW_DEV_LOGIN; never in production)
POST /api/elections/:id/register    (the number for the roll, not a name)

POST /l2/v2/ballots                 (civic votes: ballot and proof, no cookies)
POST /api/elections/:id/vote-pass   (polls, signed in: blind vote pass)
POST /api/elections/:id/vote        (polls, no cookies: ballot and pass)
```

All others: [`IDENTITY.md`](./IDENTITY.md#http).

Relying party id and origins follow the request host when that host is allowed by `VOTE_FQDN`, `WEBAUTHN_ORIGINS`, `RP_ID`, or `WEBAUTHN_HOST_SUFFIXES`. A public `RP_ID` is used only when it is the host or a parent of it. Otherwise the request hostname is the RP ID, so a rotating test host does not share passkeys with the voting hostname. An unknown `Host` does not widen the allowlist. Registration and login require user verification and a resident key. Attestation stays `none`: the server still checks the challenge, the origin, the RP ID hash, the user-presence and user-verification flags, and stores the COSE public key from the authenticator data. It does not store a public key supplied beside the attestation. See [OPERATOR.md](./OPERATOR.md) for `VOTE_FQDN` and the setup token.

### Passkey algorithms

Registration asks the authenticator for COSE algorithms in this order: ML-DSA-44 (`-48`), ML-DSA-65 (`-49`), ES256 (`-7`), Ed25519 (`-8`), RS256 (`-257`). A device that only has ES256, Ed25519, or RS256 still registers.

Each stored credential includes `coseAlg`, the algorithm number from that COSE public key. Opening an older JSON file, or applying Postgres migration 3, fills a missing value. When the stored key decodes, that algorithm is kept. When it does not, the fill is ES256 (`-7`) and `coseAlgBackfilled` is set. Credentials registered after this change store the algorithm from the verified key and are not marked backfilled. `GET /api/me/passkeys` returns `coseAlg`. It does not return the backfill flag.

Both fills are idempotent. Running them again does not change an algorithm that is already stored. Rollback removes only rows marked `coseAlgBackfilled` (JSON: `rollbackPasskeyCoseAlgs` in `apps/node/src/passkeyAlgorithms.mjs`; Postgres: `rollbackMigration(config, 3)`). A second rollback does nothing. The current process applies the fill again the next time it opens the store, so roll the data back and then start the previous build.

ML-DSA signatures are checked by the WebAuthn library through WebCrypto. The Node and L2 images are `node:24-bookworm-slim`, and the engines require Node.js 24.7 or newer, which implements `ML-DSA-44` and `ML-DSA-65`. On an older Node the library rejects an ML-DSA registration or login and this Node does not substitute another verifier. The error names the missing WebCrypto algorithm and the Node version that provides it. ES256, Ed25519, RS256, ML-DSA-44, and ML-DSA-65 are verified on Node.js 24.7 and newer.

The site stores credential ids, COSE public keys, and `coseAlg`. It must never get PRF output, or a secret that is made from it.
