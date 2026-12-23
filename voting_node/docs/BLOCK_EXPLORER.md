# Block explorer

**NOT FOR PROFIT** — civic public good. Not a commercial product. See [`NOT_FOR_PROFIT.md`](./NOT_FOR_PROFIT.md).

What anybody can look up about votes, without an account: the page `/explorer` (in English only; `public/explorer.html`, `explorer.js`)
and the same as JSON.

- **Batches** of civic votes: `/explorer#/rollup`, `GET /api/explorer/rollup?limit=25`. What the L2 has brought to Ethereum. **The record that
  counts is on Ethereum**, in the events of `ZkVotingRollupV2`. It is there without this site, and anybody can read it with an Ethereum server
  of their choice. A site that still has votes on the first contract shows the batches of that one below (`first` in the JSON).
- **Blocks** of polls, and the log of what the office does: `GET /api/explorer/blocks`, `/blocks/:n`, `/txs/:hash`, `/disclosure`, `/search`,
  `/nullifiers/:value`, `/elections/:id`, and `GET /api/elections/:id/summary`. The site writes this log itself. Each block has the hash of the one
  before it, so a changed old block shows to whoever has kept a copy.

To check a result, use the page of the result or [`AUDITOR.md`](./AUDITOR.md).

---

## What is visible

| Object | What the public sees |
| --- | --- |
| Batch | Number, time, how many ballots and requests are in it, its L1 transactions (sent, proof, final), and whether it is final. Where the contract believes the operator without a proof (`trustedSettlement`), the page says so. |
| Civic vote, on L1 | The hash of the questions; times; the key; the guardians' accounts, and how many open the result; the roll as a sorted list of numbers, all at once before the start; for each batch the number of ballots, the encrypted sums and a nullifier for each ballot; at the end the totals or **withheld**. |
| Block of the site | Number, hash, parent, time, what is in it. |
| Registration | Polls: the `identityCommitment` and its place. Civic votes: only that one more person was admitted, because the number together with the time could tell who came when. Never a name. |
| Poll vote | `electionId`, `nullifier`, `ballotHash` — **hourly, as described below**. The time is that of the block, not the minute in which somebody voted. Each voter is counted once. Where the poll allows it, a voter may vote again until the deadline, and the last vote counts. |
| Disqualification | **Reason code** (and label, e.g. `NOT_RESIDENT`), `evidenceHash`, time; for polls also the `identityCommitment`. Revoking one is an entry of its own. |
| Roll freeze (polls) | Eligible root, disqualification root, how many are eligible, time. |
| Calling off | The public reason, and whether the vote was on L1. |
| Tally of a poll | Counts for each option, how many ballots were counted, `countsHash`. |

Before the count it is safe to show how many are registered, and how many were disqualified under which code. **Not** a live number of ballots:
`acceptedBallots` is the last **published block**. Nobody should be able to match a person who leaves a voting office with a number that goes up.

### Hourly disclosure (polls)

**A civic vote does not need this:** L1 gets nothing of its ballots but encrypted sums and nullifiers, with five ballots of a vote at least in a batch (its last ones
may be fewer). Turnout is public with each batch.

Votes in polls are accepted at once, so that a nullifier counts only once. A second ballot under it is rejected (`NULLIFIER_USED`) unless the poll allows
voting again. The public sees them when all of this is true. The API enforces it; hiding it only in the page would not be enough.

- The UTC hour has closed and `DISCLOSURE_DELAY_SECONDS` (default 1800) has elapsed. A vote at 08:59 is published at 09:30, and one at 14:00:00 or
  14:05 at 15:30.
- The block has at least `DISCLOSURE_MIN_BLOCK_VOTES` ballots (default 10). Smaller hours merge into the next block. After the end the rest is published if
  the poll reached that number; if the whole poll is under it, nothing is published before the final tally.
- **Counts for each answer** wait longer: until `RESULTS_MIN_VOTES` voters (default 100) have cast a ballot, or until the end. Turnout does not wait for that.

A published block stays as first published. Its order is by nullifier, not by arrival, and it does not say 14:03 or 14:17.

- Do **not** show “N unpublished in election E”. That still identifies the jurisdiction.
- Unpublished nullifiers and hashes answer 404 like unknown ones. Do not confirm that a sealed vote exists.
- The voter still gets a receipt at once.

Tally operators may use the real number of ballots after the end. That view is not public.

### Observer snapshot (explorer + public summary)

The banner on `/explorer` and `GET /api/explorer/disclosure` (also attached to `GET /api/explorer/blocks`) say where the clock stands:

| Field | Meaning |
| --- | --- |
| `lastClosedHourAt` / `lastPublishedAt` | Unix time up to which votes are published (14:00 once the clock reaches 14:30). |
| `lastClosedHourStart` | Start of that hour (13:00 when `lastClosedHourAt` is 14:00). |
| `intervalSeconds`, `delaySeconds` | `3600` and `1800`. An interval of `0` publishes at once (tests, local demo). |
| `resultsMinVotes`, `minBlockVotes` | `100` and `10`, as above. |
| `acceptedBallotsDisclosed` | Ballots in published blocks: of all polls in the explorer, of one in the election APIs. Never what is still waiting. |
| `nextPublishAt`, `secondsUntilNext` | The next time something can be published. |

`GET /api/elections/:id/summary` has the title, the state, the **published** `acceptedBallots`, the same clock, `explorerUrl`, and `resultsUrl` once there is a
final tally. Choices are never a field in these answers.

---

## What is hidden

| Object | Why it is not on the explorer |
| --- | --- |
| Ballot **choice** | Encrypted. `ballotHash` is not the option. |
| Civil identity | Names, dates of birth, addresses and document numbers are in the office's file, if the law wants one, and not in this log. |
| Evidence files | Only `evidenceHash` is public, so that a court can match a sealed file later. |
| Whose ballot it is | Nobody knows, so nothing here may “join” anything into “this person voted for X”. |
| Secrets of voters' devices | They never reach the site. |
| “I voted for X” receipts | There are none. |

Whoever watches the explorer learns that **somebody** registered, that **a** nullifier was used in a closed hour or a batch, how many ballots there were by then,
and how many people were disqualified under which codes. They cannot click on a voter and see their ballot.

---

## For those who change it

1. Civic votes: read the contract's events (`ElectionCreated`, `RollPage`, `BatchCommitted`, `BatchFinalized`, `ElectionResult`). Votes on the first contract
   have others (`VotersRegistered`, `ResultFinalized`), and a hiding commitment for each ballot.
2. Never decode a ciphertext into an option, or print `encryptedBallot` as text.
3. The sender of a batch is the L2's **operator**, not a voter.
4. A number on the roll stays a number here. Tools that look up the person behind it are for the office only.
5. No “voter profile” that lists nullifiers next to an account, and no number that goes up when a person leaves a voting office.
6. Do not hide disqualifications behind an administrator's switch. That somebody was disqualified is public; their ballot is not.
7. A contract whose verifiers believe everybody (`trustedSettlement: true`) must not look like one that checks proofs.

The explorer is how the public checks the record. If it lies, that is as bad as the site lying about the result.
