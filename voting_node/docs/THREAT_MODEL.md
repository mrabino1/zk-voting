# Threat model

**NOT FOR PROFIT** — civic public good. Not a commercial product.

Anything that lets people run a binding vote will be attacked. This file maps what an adversary
can and cannot do to a **civic vote on ZkVotingRollup**, to the **Node** that fronts it, and to
**token polls**. Design of the rollup: [`smart-contracts/docs/ROLLUP.md`](../../smart-contracts/docs/ROLLUP.md).
If this file disagrees with the contracts, the contracts win.

---

## What an authoritarian adversary wants

1. **Change a result**: a different count on L1, or a result for a contest that never happened.
2. **Learn how someone voted**, or let a coercer check.
3. **Stop a vote** (censor ballots, stall the operator, keep the result from being finalized).
4. **Change the roll quietly**: drop voters, add ghosts, disqualify without a public record.
5. **Confuse the public record** without touching L1: fake pages, look-alike contracts, a rogue Node.
6. **Capture keys** (governor, jurisdiction admin, clerk, operator, Node admin, guardians).

---

## Civic votes on the rollup

### Closed by the contract

| Attack | Control |
| --- | --- |
| Operator invents or alters a result | L1 decrypts only the final accumulator; `finalizeResult` checks every total against k guardians' Chaum-Pedersen shares and that totals sum to the ballot count. |
| Operator adds, drops or edits a roll entry | Roll changes enter only through the L1 priority queue from the jurisdiction's registrar and officer; each batch must prove it applied them. |
| Operator stops serving the queue | After 3 days anyone calls `activateDesertMode()`; closed elections finish, open ones can be `desertClose`d from the last proven state. |
| Ballot that votes twice or for two options | Each option ciphertext carries a 0/1 proof and the vector a sum-to-one proof; one ballot per nullifier. |
| Partial or interim decryption | There is no entry point for it. Pubdata holds a nullifier and a hiding commitment, never a decryptable ciphertext. |
| Tiny electorate de-anonymized by the sum | Below `minBallots` the result is **Withheld** and never decrypted. |
| Governor rewrites an election | The governor manages operators and jurisdictions only; it cannot touch an election, roll, ballot or result. |
| Clerk of one body creates an election for another | `createElection` checks `isClerk[jurisdictionId]`. |
| Roll change after the start | Registrations and disqualifications are refused after `startTime`. |
| Forged guardian message relayed by the Node | Guardian messages are signed under their Baby Jubjub identity key or prove themselves. |

### Residual (the operator and officials must keep these in mind)

| Risk | Why it remains | Mitigation |
| --- | --- | --- |
| **No batch proof in v1** | It settles only against `MockBatchVerifier`, on chain 31337 and as trusted settlement on testnets | v1 gets no proof any more; v2 has one ([below](#civic-votes-on-the-v2-rollup)). |
| **Eligibility not proven** | Roll membership is not yet proven in zero knowledge | The Node gates ballots with one blind vote pass per voter on the roll and persists a poll book; a hostile Node operator could still issue extra passes. |
| k colluding guardians + the operator | The operator sees ciphertexts; with the key it could decrypt them | Choose guardians from independent bodies; k high enough. The honest-threshold assumption of every encrypted-ballot system. |
| **Operator censors a ballot (v1)** | `forceBallot` queues a ballot on L1, but nothing in a v1 forced ballot proves that its sender is on the roll. The operator therefore records every one as rejected; otherwise anyone could add ballots. | None on v1: a refused voter can only show that they were refused. v2 forced ballots carry an eligibility proof that L1 checks. |
| **One queue for everyone** | All jurisdictions share one L1 queue, anyone can add forced ballots to it for about 54,000 gas each, and if one request waits longer than 3 days anyone can freeze the whole rollup for good (desert mode) | Watch the queue length, keep the operator running. v2 has a queue for each L2, and no desert mode. |
| Fewer than k guardians show up | The result cannot be decrypted | Pick n > k; guardians keep their key files backed up. |
| Turnout timing | Batch pubdata shows how many ballots each batch carried | Public by design; no choice leaks. Voters who worry can cast later or from another network. |
| Desert mode on an open election | The accumulator is never public, so an open election may stay `Halted` | Secrecy chosen over liveness, on purpose. |
| Captured clerk key | It can create elections and name officers for its jurisdiction | The jurisdiction admin rotates clerks with `setClerk`; keep the Node key funded but small. |
| Captured governor | Can add a hostile operator (it still cannot forge a valid batch) or create look-alike jurisdictions | Multisig with two-step handover. |
| A site that puts its own guardian keys on L1 | Whoever publishes the election picks the keys, and the site's pages would not say so | Each guardian checks on L1, without the site, that their key is there (`rollup-guardian check`), and guardians compare the list. See [`TALLY_GUARDIANS.md`](./TALLY_GUARDIANS.md). |
| Look-alike contract | Anyone can deploy a copy | Check the address against the root README on `master`, a signed release and zk-voting.org. |
| Civic revoting off | Nothing yet proves the sender owns a nullifier | A revote could overwrite another voter's ballot, so it is refused (`NULLIFIER_USED`). |

---

## Civic votes on the v2 rollup

Every new civic vote is on `ZkVotingRollupV2`, from the site's own pages. It is tested, but **not audited, and for
test networks only**. On the practice chain, and on a test network where a site has set it up for practice, the
contract believes the site without a proof (`trustedSettlement`). Then the rows below about proofs do not hold, and
the pages say so. How it works: [`ROLLUP-V2.md`](../../docs/proposals/ROLLUP-V2.md).

| Attack | Control |
| --- | --- |
| Voting twice, or without being on the roll | No proof exists. L1 checks the proof, so this does not rest on the site or the operator. |
| Ballots that the site adds for itself | The same. The site gives out no passes; a ballot proves its place on the public roll. |
| A wrong count, or a wrong opening | Both are proved. L1 stores a result only with its proof. |
| Learning who cast a ballot from the ballot | A zero-knowledge proof made on the voter's device. The nullifier points to nobody and differs from election to election. |
| Recognising a voter by a roll, key or question sheet made for them | The device checks all of it against the state root that it reads from L1 itself, and refuses a roll older than the last one written. |
| Reading ballots with a key of one's own | The same check; and `createElection` needs the signature of every guardian, made after their own program checked the ceremony. |
| Learning who voted from addresses and times | A relay run by somebody else sees addresses and closed boxes; the operator sees ballots and the relay, which also asks for the roll on the voter's behalf. Times are not written down, not even by the disk; ballots are sorted, five at least go together. |
| An operator who refuses a ballot | `forceBallot`: L1 checks its proof, and the operator must count it or prove that it does not count. Version 0.2.0 has no page and no command for it yet, so today it takes a programmer. |
| Stopping an L2 with crafted input | Every request that L1 takes has a proof, as counted or as void. |
| An operator who disappears | After three days with a request waiting anybody settles requests. All that is needed to rebuild the L2 is on L1. |
| One L2 harming another | Separate queues, batches, admins and deadlines. |
| Swapping the verifier under an election | New ones are listed 30 days ahead and adopted between elections, except when the old one is proven broken. |

| What remains | Why |
| --- | --- |
| k guardians with the operator's data can read single ballots | Every encrypted-ballot system has this. They still do not learn whose a ballot is. |
| Relay and operator together can match addresses and ballots | Choose a relay that has nothing to do with the operator. |
| The registrar decides who is a person | Every entry and change is public on L1 before the start. |
| The page and the device | A page that lies, or malware, sees the choice. The client is one small file that others can rebuild and compare. |
| A voter can prove their vote to a buyer | They have the secret. Needs a design such as MACI. |
| Ballots lost at the end of a vote | L1 takes ballots for 15 minutes after the end, so that none can be added later. If the server, its Ethereum server or its ETH fails just then, the ballots of the last minutes are lost. The operator brings everything to L1 a quarter of an hour before the end, the site raises an alarm, and it says in public how many were lost. |
| Mistakes in circuits, contract or client | Not audited by anybody else yet. |

---

## The Node

| Attack | Control |
| --- | --- |
| Link a ballot to a person | The ballot request has no cookie, session or commitment; the vote pass is blind; spent passes and the poll book are unlinked hash sets; receipts carry no time; the vote route and receipt lookups are not access-logged. See [`OPERATOR.md`](./OPERATOR.md#ballot-unlinkability). |
| Second pass after a restart | The poll book (`votePassIssued`) persists who took a pass. |
| One pass used for several ballots at once | The pass is recorded as used, on disk, before the ballot leaves the Node. |
| A pass from an open poll used in a civic vote | Every election has its own signing key, and a pass always needs sign-in, a place on the roll and the vote PIN. |
| Marking voters with keys of their own | The key's fingerprint is on the public election record; the browser refuses another key and the receipt shows the fingerprint. |
| Replacing someone else's poll ballot (`ALLOW_REVOTE=1`) | A replacement must show the secret of the ballot it replaces, which only that voter's browser has. |
| Taking an officer's role by choosing their wallet address as a handle | A grant matches the account it was made for, or an address the person has signed with. Handles that look like an address are refused. |
| Custom CSS that watches what a voter does | A stylesheet can load a picture when a box is ticked, and so report a choice or the PIN. Custom CSS may therefore load nothing at all, not even from this site (images and fonts are embedded), and office pages do not use it. It can still hide or restyle text, so only the site owner may set it. |
| Framing the ballot inside another site | No site may frame a page, except the public pages for sites named in `FRAME_ANCESTORS`. |
| Client-chosen ids | `id`, `uuid` and `localElectionId` in a create request are ignored; UUID v5 binds Node, jurisdiction and local sequence. |
| Ambiguous `/elections/:ref` | 409 `ELECTION_ID_COLLISION` rather than the first match. |
| Captured clerk rewrites About / FAQ / home | Unscoped CMS pages and the site title are `platform_admin` only. |
| `ALLOW_DEV_LOGIN` on a public host | Ignored when `NODE_ENV=production`. |
| Officer roster for phishing | Public `/api/jurisdictions` returns names only. |
| Anvil test keys on a public chain | Refused at start off chain 31337 (node and operator). |
| Mock proofs on a public chain | `ZK_VOTING_ALLOW_MOCK_PROOFS` is refused off chain 31337. |

Residual: a hostile Node operator can lie to its own visitors, and that includes the page itself: a
changed script could report what a voter picks. It can also issue extra vote passes while
eligibility is not proven. It cannot change a certified civic result on L1. Courts and observers
read L1.

---

## Polls

Polls are counted on the Node; a hostile Node operator can affect a poll in ways it cannot affect a
civic vote. Ballots are encrypted in the browser and carry a proof that they are valid; only their
sum is opened, and the opening is published with a proof that the results page and the auditor
check. So a wrong count shows. What does not show from outside: ballots the operator added with
passes it gave to itself, or ballots it refused.

Who holds the key decides who could open a single ballot. On a `site_key` poll (the default) that is
the site operator. An `opens_ballots` poll needs t of n guardians (**NON-PRODUCTION** P-256 Feldman).
Sealed ranked choice shows individual rankings, not identities, to whoever opens them (see
[`OPERATOR.md`](./OPERATOR.md#ballot-unlinkability)). Polls are labelled as weaker privacy in the app.

---

## Token polls (signal only)

**NOT FOR PROFIT.** These rows cover ERC-20 weighted polls. They are not binding elections. See [`POLLS.md`](./POLLS.md).

| Threat | Handling |
| --- | --- |
| Flash loans | Borrowed and repaid inside one transaction, so no end-of-block balance changes. Weight is 0. |
| Borrowing for the last minute | With `holdFrom: "start"` only tokens held since before voting opened count, so a loan taken during the poll is worth nothing. With `holdFrom: "vote"` (the API default, and older polls) the borrower only has to hold from their ballot until the closing block, which can be a few seconds. |
| Buying or borrowing before the poll | A buyer or borrower who holds for the whole period counts like any holder. Inherent to token weighting. |
| Double counting (move-and-revote, ping-pong) | `finalWeight(a) ≤ balance(a, closeBlock)`. Distinct addresses sum to at most supply at close. No nullifier. |
| Sybil | `gross` counting: splitting tokens across addresses does not raise the total. `quadratic` counting: splitting **does** raise it (100 wallets count ten times as much as one), so it is only meaningful when every address is known to be a different person. Holders cannot propose it, and the page warns. |
| Whale dominance | Inherent to token weighting. Stated as signal only. |
| Forged ballot | EIP-712 or ERC-1271 signature from the holding address. A contract must have code to vouch for a signature, and the block where it was asked is kept. |
| A page that shows one option and submits another | The signed message shows the title and the chosen labels, so a wallet that displays it shows the truth. A wallet that signs blindly does not protect against this. |
| Rules changed after people voted | Every signature covers `pollParamsHash` (quorum, threshold, times, weighting, options). Changing any of them breaks all signatures, and the auditor recomputes the hash. |
| Signature replay | The message binds `pollDomain` (this Node and this poll), token, `ballotSpecHash`, and the Node's chain id (`CHAIN_ID`, 27427 by default). One ballot per address. |
| Deanonymization | Public mode is public on purpose. Address-hiding is not offered. |
| Lying RPC | Auditor re-derives weights on an independent RPC. Block hashes are pinned. A second archive RPC, if set, must agree. An event missing from the token's logs stops the snapshot. |
| Reorgs | Tally waits until a block at or after the cutoff is finalized and re-checks hashes. |
| Operator edits the tally | Final weights are a pure function of public chain data and public ballots. The auditor with `--rpc` checks each one, the close block and the supply. |
| Operator leaves a ballot out | Not provable from the pack alone. The voter looks up their address after the disclosure hour and holds a signed ballot and a receipt; ask for the ballot to be included or publish it. The receipt is not signed by the Node. |
| Rebasing / fee-on-transfer / balance changes without `Transfer` | Weights read `balanceOf` at touched blocks and check the close balance. Drift is flagged `TOKEN_DRIFT`. Rebasing tokens are unsupported. |
| Spam ballots | `minBallotWeight` defaults to 1 base unit, so a zero balance cannot vote. Requests that read the token are limited per visitor. |
| Relay censorship | The voter gets a receipt or a rejection code. |
| Last-block games | Moves in `closeBlock` reduce weight like any other move. For tokens that arrive late, see borrowing above. |
