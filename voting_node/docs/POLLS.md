# Token polls (ERC-20 weighted signal)

**NOT FOR PROFIT** — civic public good, not a commercial product. AGPL-3.0-or-later. ZK-Voting issues **no token** and does not sell one. This feature **reads** one ERC-20 on **Ethereum mainnet** (chain id 1) as vote weight. An optional `SignalVotes` contract exists for an operator who wants a dedicated token. The Node does not deploy it. Results are **signal only** and **non-binding**. They trigger no on-chain action.

Phase 1 ships behind `POLLS_ENABLED=1`. With the flag unset there are no poll HTTP routes and no poll nav entry. On a one-click Coolify install, `/setup` step "Token polls (ERC-20)" sets the flag, the token, its start block and the RPC addresses for you, after checking the token, the chain id and that the RPC is an archive node ([first launch](self-hosting/first-launch.md)). Variables set in the environment win. `balance_hold` records `poll_params`, `poll_vote`, `poll_tally`, `poll_status` (cancel, archive) and `poll_correction` in the Node's explorer log. `erc20_votes` does not.

Every poll reads one host token: `VOTING_TOKEN_ADDRESS`. Production accepts chain id **1** only. Any other chain id leaves polls disabled (`not_ethereum_l1`). The Node never sends a token transaction. If the address is unset or not an address, polls stay disabled and `/admin#deployment` shows that message. Creating a poll is on that host admin page, not the civic back office. A deployment is one mode: this ERC-20, or civic elections with no ERC-20. `pollParamsHash` commits the token address, the chain id, and the weight source that were in force when the poll was scheduled.

## Two weight sources

| `weightSource` | What counts | Credential |
| --- | --- | --- |
| `balance_hold` (default) | Minimum end-of-block `balanceOf` through close, counted from the start of voting or from the vote block ([which one](#from-when-tokens-must-be-held-holdfrom)) | The address that holds the tokens |
| `erc20_votes` | `getPastVotes(voter, snapshotBlock)` | Delegated voting power at one finalized Ethereum block |

**Which tokens work.** `balance_hold` works with any ERC-20 that answers `totalSupply` and `balanceOf`, including older ones (a 32-byte `symbol` such as MKR's, or no `decimals`) and wrapped ether, whose balance changes without a `Transfer`. `erc20_votes` needs delegation checkpoints by block number: `getPastVotes` (OpenZeppelin ERC20Votes) or the older `getPriorVotes` (COMP, UNI). A token that has `CLOCK_MODE` must say `mode=blocknumber`; one without it (COMP, UNI, ENS) counts block numbers by convention. Timestamp clocks are refused.

For `erc20_votes` the snapshot is the latest finalized block at schedule time, an explicit past finalized block, or a future **snapshot time** (see [Announcement window](#announcement-window-erc20_votes)). Undelegated balances are zero. Delegation after the snapshot does not count. One ballot per address still holds. The turnout denominator is total supply at the snapshot (`supplyReference: "snapshot"`).

The snapshot holds every address with at least the poll's minimum ballot weight, up to 65,536 of them. If a token has more, set a higher minimum. The snapshot leaf is Poseidon(`address`, `weight`), sorted by address, depth 16, scheme `zk-voting.hash.poseidon-bn254-x5-t3-v1` (the civic hasher). The Node checks the inclusion path directly. There is no Groth16 ceremony for this circuit. The address, the weight, and the choice are public. This is not a secret ballot.

`VOTING_TOKEN_START_BLOCK` must be the token's deployment block. The Node replays `DelegateChanged` and `DelegateVotesChanged` from there. A later block would leave out whoever delegated earlier and never again, so the Node checks that the token did not exist the block before (`START_BLOCK_TOO_LATE`). Each power event also says what the power was before it; a gap means the RPC lost an event, and the snapshot stops with `VOTE_LOGS_INCOMPLETE` instead of leaving a delegate out. The replayed weights must then match the token's own checkpoints. The history is read once; after that only new blocks are.

## From when tokens must be held (`holdFrom`)

For `balance_hold` polls the final weight is always the lowest end-of-block balance over a period that ends at the close. `holdFrom` says where it begins:

| `holdFrom` | Counts from | What it stops |
| --- | --- | --- |
| `start` (preselected in the forms) | The last block before voting opened (`holdStartBlock`) | Tokens bought, borrowed or moved in while the poll is open do not count at all |
| `vote` (default in the API, and for polls made before this option) | The block of each ballot | Flash loans and double counting only |

With `vote`, someone can borrow a large amount for the last minute, vote, and return it after the closing block: they held it from their ballot until the close, which is all the rule asks. That costs a minute of interest. Use `start` unless newcomers must be able to buy in and vote during the poll. `pollParamsHash` commits `holdFrom: "start"`; it is absent otherwise, so older hashes are unchanged.

Delegation is `delegate(address)` on the token, sent by the holder, or `delegateBySig` with the holder's signature, sent by anyone (see [Delegates](#delegates)). Whoever sends it pays the gas. The Node never sends either. Signing a ballot stays an EIP-712 signature and includes `snapshotRoot` only in this mode.

## Announcement window (`erc20_votes`)

An undelegated balance is zero at the snapshot, so holders need warning. The site owner can set `snapshotTime` (Unix seconds, UTC) instead of a block. Voting must start after it (`startTime > snapshotTime`); leave at least 30 minutes, because Ethereum finality takes about 15.

1. **Schedule.** The poll becomes `ANNOUNCED`. The public page says "delegate before {snapshotTime}" and shows **Delegate to myself**, **Choose a delegate** (the [delegate directory](#delegates)) and **Delegate to myself without gas** (a signed `delegateBySig` that anyone can submit). `pollParamsHash` commits `snapshotTime` with `snapshotBlock`, `snapshotBlockHash` and `snapshotRoot` all `null`. That hash is kept as `announcedParamsHash`.
2. **Resolve.** Once a finalized block has a timestamp after `snapshotTime`, the Node fixes the snapshot at the last block with `timestamp <= snapshotTime` and builds the Poseidon root. It does this in the background when someone opens the poll list or a poll page, at most every 30 seconds per poll, and only on the active writer. The site owner can also press **Take snapshot now** (`POST /api/polls/:id/resolve-snapshot`).
3. **Recommit.** `pollParamsHash` is recomputed with the resolved block, hash and root, and still includes `snapshotTime`. `announcedParamsHash` stays published, so anyone can check that only the snapshot fields changed. The snapshot time cannot be edited once it was announced (`409 SNAPSHOT_ANNOUNCED`): holders were told to delegate by then. Cancel the poll with a public reason and announce a new one instead.
4. **Vote.** The poll is `SCHEDULED`, then `OPEN` at `startTime`. If the start arrives before the block is final, the poll stays `ANNOUNCED` and no ballot is accepted until it resolves.

Polls without `snapshotTime` do not have the field in their canonical params, so their `pollParamsHash` is unchanged.

## Delegates

With polls on, `/delegates` lists delegates for the host token and `/delegates/<address>` shows one. The nav shows **Delegates** next to **Polls**. Nothing here sends a transaction from the Node.

**Profiles.** Any address can publish a profile by signing EIP-712 typed data. Ask `POST /api/delegates/typed-data` for the exact message, sign it, then `POST /api/delegates`.

| | |
| --- | --- |
| Domain | `{ name: "ZK-Voting Delegate Profile", version: "1", chainId: <token chain> }` |
| `DelegateProfile` | `delegate` (address), `token` (address), `name` (string, up to 80 characters), `statementHash` (bytes32, keccak256 of the UTF-8 statement), `links` (string[], up to 5 http(s) addresses), `issuedAt` (uint256, Unix seconds) |
| `DelegateProfileWithdrawal` | `delegate`, `token`, `issuedAt` |

- The statement is Markdown, up to 8,000 characters, and is shown with the Node's safe Markdown subset (DOM nodes only; raw HTML stays text).
- The Node checks an ordinary signature first, then ERC-1271 `isValidSignature(digest, signature)` on the address, so a Safe can publish a profile (use **Sign on another device, a Safe or a hardware wallet** on the page).
- `issuedAt` must be within the last day and not more than five minutes ahead. A newer `issuedAt` replaces the profile and adds one to `revision`; the same or an older one is refused (`409 STALE_PROFILE`), so an old signature cannot come back.
- The address must hold the token now or have voting power at the latest finalized block (`NO_BALANCE` otherwise), so a fresh key cannot fill the directory.
- **Withdraw.** The delegate signs `DelegateProfileWithdrawal` (`POST /api/delegates/<address>/withdraw`). The name, statement and links are deleted; the address, the revision count and the signed withdrawal stay. A later profile must be signed after the withdrawal.
- **Moderation.** The site owner can hide a profile with a public reason (`POST /api/delegates/<address>/moderation`, signed-in browser only). The page then shows the address and the reason, not the text. A new revision does not undo a hide. Hide and show are appended to the site audit log (area `delegates`).

**Voting power.** Power and delegator counts come from the same replay of the token's logs the `erc20_votes` snapshot uses, at the latest finalized block, so a page view costs no request per profile. While the first replay is running, or if the RPC serves no logs, the list answers without counts and reads `getPastVotes` for the first 50 profiles only.

**Gasless delegation (`delegateBySig`).** The holder signs the token's own `Delegation(address delegatee, uint256 nonce, uint256 expiry)` in their wallet. That costs nothing.

1. `GET /api/delegates/delegation-typed-data?holder=&delegatee=&expiry=` returns the typed data. The domain is the token's ERC-5267 `eip712Domain()` when it has one. Otherwise it is `name()`, the chain id and the token address, with version `"1"` (OpenZeppelin) or without a version (COMP, UNI), whichever the token's `DOMAIN_SEPARATOR` or `DOMAIN_TYPEHASH` confirms. The nonce is `nonces(holder)`. The default expiry is a week; it must be at least ten minutes and at most a year ahead.
2. `POST /api/delegates/delegations` stores it after checking that the signature recovers to the holder (65 bytes, low `s`), that the nonce is the holder's current one, that it has not expired, that the delegatee is not the zero address or the current delegate, and that the holder holds the token. `delegateBySig` uses `ecrecover`, so a contract wallet cannot use this path; it sends `delegate()` itself.
3. Each delegate page shows **N signed delegations waiting**, and `/delegates` shows all of them. **Submit with my wallet** sends one `delegateBySig(delegatee, nonce, expiry, v, r, s)` per signature to the host token from the visitor's own wallet, which pays the gas. The browser builds that calldata from the signed fields; it can only delegate to the address the holder chose.
4. Entries are re-checked on read, at most every 15 seconds each: `done` when `delegates(holder)` is the delegatee, `stale` when the holder's nonce moved on for something else, `expired` after the expiry. A newer signature from the same holder for the same nonce marks the older one `superseded` and deletes its signature here. Someone may have copied it while it was public, and it stays valid on chain until the nonce is used, so to be sure, delegate on chain. A standby Node shows the fresh status without writing it.

The holder can also press **Delegate (pay gas myself)**, which sends `delegate(delegatee)` from their wallet, as **Delegate to myself** does on a poll page.

A delegation counts for an `erc20_votes` poll only when it is on chain before that poll's snapshot block.

## Running a poll from `/admin`

`/admin#deployment` lists every poll, drafts included, with buttons per row:

| State | Who sees it | Actions |
| --- | --- | --- |
| `DRAFT` | Site owner (platform super admin) only. Every public route answers `404` for a draft id | Edit, Schedule, Delete draft |
| `ANNOUNCED` | Public | Edit, Take snapshot now, Cancel |
| `SCHEDULED` | Public | Edit, Cancel |
| `OPEN` | Public | Cancel |
| `CLOSED` / `TALLYING` | Public | Tally (tally operator) |
| `TALLIED` | Public | Publish correction, Archive |
| `CANCELLED` | Public, with the reason | Archive |

- **Edit** fills the form with the poll. There is no id to paste.
- **Schedule** first shows a confirmation with the window in UTC, the token, the weight source and the snapshot. A start time in the past is refused (`409 START_IN_PAST`) unless the owner confirms "open now" (`startNow: true`), which moves `startTime` to the moment of scheduling. A cutoff in the past is refused (`WINDOW_IN_PAST`).
- **Times** are typed in the browser's time zone, shown next to the inputs with the UTC equivalent, and stored as UTC Unix seconds.
- **Quorum** is optional: none, a percent of total supply (stored as basis points), or a fixed amount in base units. Turnout includes Abstain. **Pass threshold** is an optional percent of the counted, non-abstain weight the winner needs; blank means a simple majority.
- **Jurisdiction** is an optional label. A token poll has no roll. Without one, `pollParamsHash` commits `jurisdictionId: null`.
- **Cancel** needs a reason (3 to 500 characters). The reason, the time and the state it was cancelled from are public. Ballots already accepted are kept as evidence and are never tallied (`POST /tally` answers `409`).
- **Archive** hides a tallied or cancelled poll from `GET /api/polls`. It still opens by id and is listed with `?archived=only` or `?archived=all`.
- **Publish correction** never edits a published result. It adds a notice with the public reason, an optional corrected outcome in plain words, an optional `replacementResultHash`, and `supersedes` (the original `resultHash`, or the previous notice's replacement). `noticeHash` is keccak256 of the canonical notice. The original result stays on the page.
- **Delete draft** works only on a draft. Anything that was public is cancelled instead.

Every admin action is recorded on the poll (`audit`: action, account id and handle, UTC time, details), shown under **History** to the site owner, appended to the hash-chained site audit log (area `polls`), and written as one JSON log line `{"event":"token_poll.admin",…}`. The background snapshot fix is recorded with the actor `system`. The public poll view does not include `audit`.

## Polling, not an executive

This follows the MakerDAO **governance polling** shape: one fixed window; one question (plurality or ranked-choice IRV) or several (plurality, IRV, approval or weighted, see [Ballot types](#ballot-types-and-several-questions)). It is not the continuous executive / “hat” model. There is no token lock, no spell, and no execution.

**Final weight is the minimum end-of-block `balanceOf` through the close block**, from the start of voting or from the vote block (see [`holdFrom`](#from-when-tokens-must-be-held-holdfrom)). Tokens that leave reduce the vote, down to removal at zero. Tokens that arrive after the vote never raise it. `closeBlock` is the last token-chain block whose timestamp is before `cutoffTime`.

## Holding is the only credential

A token poll has **no** ZK-Voting account, passkey, PIN, registration roll, eligible root, nullifier, or disqualification check. The voter signs an EIP-712 `TokenPollBallot` with the address that holds the tokens (ERC-1271 for a contract wallet). That signature proves control of the address. It is not identity verification.

**What the wallet shows (signature format 3).** The signed message carries the poll's title, each question, and the labels of the chosen options in order, next to their positions. A page that shows one option and submits another cannot hide it from a wallet that displays the message. It also carries `pollParamsHash`, so a ballot is signed for one exact set of rules: if anyone changes the quorum, the threshold, the times or the weighting afterwards, every signature fails. The EIP-712 domain version is `3`. Polls made before this keep their message (version `1` or `2`), have no `signatureFormat` field, and still verify.

An option id starts with a letter and uses letters, digits, `-` and `_` (at most 40). Labels must differ, and an option called "Abstain" is refused because every question has one. In a ranking, options may be left out; Abstain is only ever chosen alone.

One ballot per address. By default it cannot be changed; a poll created with **Changing a vote: allowed** lets the holder replace it until close (see [Changing a vote](#changing-a-vote)). Every question includes an Abstain option. Quorum and pass threshold default to none. Phase 1 privacy is `public_weighted` only. That is a public weighted signal, not an anonymous ballot.

Who creates polls is set by `POLL_PROPOSERS` (see [Who proposes](#who-proposes-poll_proposers)). With the default, `super_admin`, only the platform super admin creates, edits, schedules, cancels, archives, or corrects a poll, from a signed-in browser (an API key is refused). A tally operator (for the poll's jurisdiction or the whole site) or a platform admin posts the official tally after close. There is **no live provisional tally**.

## Who proposes (`POLL_PROPOSERS`)

| Value | Who creates polls | The site owner |
| --- | --- | --- |
| `super_admin` (default) | The site owner, from `/admin` | Creates, edits, schedules, cancels, archives, corrects |
| `holders` | ERC-20 holders, from `/polls/propose` | Moderates only: cancel with a public reason, archive, correct. Cannot create, edit or reschedule |
| `both` | Both | As `super_admin`, but cannot edit or reschedule a holder's poll |

A holder's proposal works like a ballot: no account on this site, just a signature from the address that holds the tokens (EOA or ERC-1271, so a Safe can propose).

1. The page sends the poll text and settings to `POST /api/polls/proposals/typed-data`. The Node normalizes them exactly as it will store them and returns an EIP-712 `TokenPollProposal` (`nodeDomain`, `token`, `proposer`, `title`, `draftHash`, `issuedAt`). `draftHash` is the hash of the canonical poll parameters, proposer included, so the Node cannot change a word, an option or a time after the holder signs. `nodeDomain` binds the signature to this Node.
2. The holder signs (free, no transaction) and `POST /api/polls/proposals` submits it within 10 minutes of `issuedAt`.
3. The Node checks the signature, then the holder's weight at the **latest finalized block**: `balanceOf` (`POLL_PROPOSAL_WEIGHT=balance`, the default) or `getPastVotes` (`votes`, delegated power). It must reach `POLL_PROPOSAL_THRESHOLD`: a percent of total supply at that block (`1%`, the default; rounded up) or base units (`5000000000000000000000`).
4. Timing: voting opens at least `POLL_PROPOSAL_MIN_DELAY_SECONDS` (3600) after submission and lasts between `POLL_PROPOSAL_MIN_DURATION_SECONDS` (86400) and `POLL_PROPOSAL_MAX_DURATION_SECONDS` (30 days). One address may have at most `POLL_PROPOSAL_MAX_ACTIVE` (3) announced, scheduled or open polls, and the whole site at most `POLL_PROPOSAL_MAX_TOTAL` (50), because tokens can move to the next wallet. The same signed proposal cannot be submitted twice. A holder may not pick a snapshot block: an `erc20_votes` proposal needs a snapshot time in the future, so that everyone else can delegate first. A holder cannot propose `quadratic` counting ([why](#math)).
5. The poll is created and scheduled at once. Its public view carries `proposer` and `proposal` (the signature, digest, `draftHash`, weight, block and threshold), and `pollParamsHash` commits `proposer`. Anyone can re-check the signature and the weight.

The site owner cannot edit or reschedule a holder's poll (`409 HOLDER_POLL`); they can cancel it with a public reason, which is shown on the poll. `/api/config` publishes the rules as `pollProposals`.

## Ballot types and several questions

A poll is plurality or ranked choice (IRV) with one question (**ballot format 1**, unchanged), or **ballot format 2**: one or more questions (at most 16), each with its own type and options, plus Abstain.

| Question type | A ballot gives | Count | Wins |
| --- | --- | --- | --- |
| `plurality` | One option | Full weight to it | Simple majority of the non-abstain weight |
| `ranked_irv` | A ranking | Weighted IRV | IRV, as format 1 |
| `approval` | Up to `maxSelections` options | Full weight to each approved option | Most approval weight. Pass threshold compares it with the weight of the voters who approved anything |
| `weighted` | Options with positive integer shares (up to 1,000,000 each) | Weight split by share, rounded down per option. The rounding remainder is published as `roundingDust` | Simple majority of the non-abstain weight |

Create a format 2 poll with `questions: [{ id?, prompt, pollType, options, maxSelections? }]`, or with `pollType: "approval"` or `"weighted"` and `options` for a single question. In `/admin`, pick **Several questions** and write one block per question: the first line is `prompt | type` (`approval 2` caps approvals at 2), then one option per line.

A format 2 ballot answers every question (Abstain skips one; Abstain must then be the only choice). It is signed with `answers: Answer[]`, where `Answer` is `{ questionText string, labels string[], question uint16, choices uint16[], shares uint32[] }` (without the two text fields on polls older than signature format 3), so a format 1 signature can never be read as a format 2 ballot. Use `POST /api/polls/:id/typed-data` with `{ address, answers }` (or `GET … ?answers=<JSON>`), then `POST /api/polls/:id/ballots` with `{ voter, answers, sig, issuedAt }`.

Participation, turnout and quorum are the poll's (every ballot answers every question). The result has `ballotFormat: 2` and `questions: [{ questionId, pollType, decisionRule, counts, irvRounds, outcome, flags, winner }]`. A poll with several questions has the top-level outcome `DECIDED` (or `QUORUM_NOT_MET`, `NO_BALLOTS`); a poll with one question repeats that question's outcome. `pollParamsHash` commits `ballotFormat` and the questions; a format 1 poll's hash is unchanged.

## Changing a vote

`allowRevote: true` (**Changing a vote: allowed** in `/admin`) lets a holder replace their ballot until the cutoff. The setting is committed in `pollParamsHash` (absent when off, so older hashes are unchanged).

- The replacement must be signed with a later `issuedAt` than the ballot it replaces (`409 STALE_BALLOT` otherwise), so an old signature can never be replayed to undo a newer choice.
- The poll keeps one row per address: the latest. It carries `revision` and `replaced: [{ ballotDigest, issuedAt, acceptedAt, sig, sigKind }]`. A replaced ballot's choices are not listed, but they are no secret: the digest and signature are public, and whoever tries every option finds the one that was signed.
- A ballot dated more than five minutes ahead is refused, because no replacement could follow it.
- `balance_hold` weight is measured from the replacement's vote block (with `holdFrom: "start"`, from the start of voting as always). `erc20_votes` weight stays the snapshot's.
- With revoting off, a second ballot is refused with `409 ALREADY_VOTED`, as before.

## How a holder votes (the poll page)

The poll page needs no wallet SDK, relay, or third-party project id, so a fork works as installed.

- **Browser wallet.** *Connect wallet* asks every installed wallet to announce itself (EIP-6963) and falls back to `window.ethereum`. With more than one wallet the page shows a picker. Before it signs, delegates, or wraps, the page compares `eth_chainId` with the poll's token chain and asks the wallet to switch (`wallet_switchEthereumChain`). If the wallet does not know that network (error 4902), refuses, or cannot switch from a web page, the page says which network to pick and stops. It never adds a network for you, because that needs an RPC address the Node does not publish.
- **Another device, a hardware wallet, or a Safe.** *Sign on another device, a Safe, or a hardware wallet* shows the exact EIP-712 JSON (with `EIP712Domain`), the digest, and the domain and message hashes. Copy or download it, sign it elsewhere, and paste the signature back. Signing is free and sends no transaction. The Node tries an ordinary signature first, then ERC-1271 `isValidSignature(digest, signature)` on the voter address.
  - *Hardware wallet:* the simplest path is to connect the device to a browser wallet on the same computer (MetaMask, Rabby, Frame) and use *Connect wallet*; the device shows the message. From a command line: `cast wallet sign --data --from-file message.json --ledger` (or `--trezor`). A device that blind-signs shows two hashes; compare them with the domain hash and message hash on the page.
  - *Safe (v1.3 / v1.4, standard fallback handler):* enter the Safe address and tick *This address is a Safe*. Each owner signs the shown `SafeMessage` (its `message` is the ballot digest, its domain is the Safe address and chain) with their own wallet, either on this page while connected as that owner or anywhere else that can sign EIP-712 JSON. The page sorts the owner signatures by owner address and joins them; once the Safe's threshold is reached, submit. If the Safe instead approved the digest on chain (`signMessage` through `SignMessageLib`), submit `0x` as the signature.
- **Phone.** Phone browsers have no wallet. The page links to *Open in MetaMask / Coinbase Wallet / Trust Wallet*, which open the same page inside that app's browser (links are built from the page's own address, so a fork links to itself, and only over https). On a computer it shows a QR code of the vote page (the Node's own QR encoder at `/vendor/qr.js`). Without a wallet app, use the other-device path.
- **Receipt.** After the Node accepts the ballot the page offers *Download receipt (JSON)* (poll id, `pollParamsHash`, voter, choice, signature, ballot digest, the signed typed data, and the Node's answer) and *Print or save as PDF* (the browser's print dialog, receipt only). *Check this address later* jumps to the address lookup.
- **SignalVotesWrapper.** If the poll token answers `underlying()`, the page shows the wrap steps: approve the underlying token, wrap (`depositFor`), delegate to yourself, and unwrap (`withdrawTo`). Each is the holder's own transaction and costs gas. Wrapped units have no voting power until delegated, and a delegation only counts for snapshots taken after it confirms. The section stays hidden for any other token.

## What the RPC must do

`TOKEN_RPC_1` must be an **archive** node (old balances are read at the tally and by auditors) and must answer `eth_getLogs` over a useful block range. The Node finds the widest range the provider accepts and remembers it; `/setup` warns when it is so narrow that reading a token's delegations would take thousands of requests. A free plan that allows ten blocks per request cannot serve `erc20_votes`.

With `TOKEN_RPC_1_2` set, every answer must be the same from both. Two providers are often one block apart, so the Node works at the lower head. Each address must answer for the token's chain (`RPC_WRONG_CHAIN` otherwise). Errors never contain an RPC address; a tally operator sees the provider's own words with the address and key removed. Public requests that read the token are limited per visitor (120 a minute, 60 ballots, 10 proposals).

## Double counting

`finalWeight(address) ≤ balanceOf(address, closeBlock)`. Summed over distinct addresses, participation is at most the token supply at close. Moving the same tokens to a second address and voting again cannot count them twice. A flash loan that is borrowed and repaid inside one transaction does not change any end-of-block balance, so its weight is zero.

`balance_hold` has no delegation. The address that **holds** the tokens is the one that votes. `erc20_votes` counts delegated power instead, and only at the snapshot. Tokens sitting in a staking contract or a liquidity pool cannot vote unless that contract delegates or signs the ballot. The UI says so.

## Privacy

| | Civic election | Token poll (phase 1) |
| --- | --- | --- |
| Credential | Identity commitment | Token balance, or delegated votes at a snapshot |
| Choice | Hidden (receipt cannot prove it) | Public after the disclosure hour |
| Address | Not the voter id | Public by design |
| Weight | One person | Minimum balance held through close, or `getPastVotes` |
| Zero knowledge | Eligibility without publishing the choice | Poseidon membership of a public `(address, weight)` leaf. Not ballot secrecy |

Address-hiding weighted voting conflicts with hold-through-close, because the tally must watch that address until close. It is not offered.

## Where the token lives

The token is read from Ethereum mainnet; nothing about a token poll touches the rollup. Production reads Ethereum mainnet through `TOKEN_RPC_1`. An optional `TOKEN_RPC_1_2` must agree with the first when both are set. The Node never writes to Ethereum. Chain id 31337 is allowed only when `NODE_ENV` is not `production`, for the in-memory fixture. Every other chain id is refused. Tests do not use a public testnet or a live RPC.

## Math

Weights are uint256 base units: `bigint` in memory, decimal strings in JSON. Each poll stores `weighting`:

| `weighting` | Counted weight |
| --- | --- |
| `gross` (default) | The final token weight, unchanged |
| `quadratic` | The integer square root of the whole tokens (`gross / 10^decimals`), rounded down. Dust under one token counts as zero |

**Quadratic counting can be gamed.** A wallet costs nothing, and the square root rewards splitting: 10,000 tokens in one address count 100, spread over 100 addresses they count 1,000. Use it only when you know that every address is a different person. The poll page says so, the site owner gets a warning, and holders cannot propose it.

Participation and turnout stay in gross units, so turnout is still a share of supply. `quadratic` also publishes `grossCounts` beside the counted `counts`. Abstain is recorded and is left out of the majority.

A plurality poll's `decisionRule` is `simple_majority`: one option wins only when its counted weight is strictly more than half of the non-abstain counted weight (`2 × weight > nonAbstain`). A lead that is short of that is `NO_MAJORITY`. An equal top is `TIE`. Ranked-choice polls still run weighted IRV on the same counted weight. IRV tie breaks match civic IRV: of options tied for last, the one whose id sorts last goes out; of two tied at the end, the one whose id sorts first wins and the result says `TIE`. Ids are compared character by character, so the answer is the same on every computer. Outcome order: quorum, then tie, then no majority, then no ballots, then threshold, otherwise a winner.

`pollParamsHash` commits `weighting`, `decisionRule`, the summary, the body, and the tags along with the token and the weight source.

`resultHash` is keccak256 of the canonical result without `resultHash`, `tallyAt`, `tallyBy`, or `l1TxHash`. `ballotsRoot` is a keccak Merkle root of canonical ballot rows sorted by voter.

## Tally

The tally is a background job on the Node. You do not have to press anything.

- **Automatic.** Once a poll's cutoff has passed and a block at or after it is finalized on Ethereum (so no block before the cutoff can still appear), the active Node tallies it by itself. It checks about once a minute (`POLL_TALLY_TICK_SECONDS`, default 60). Only the writer runs it; a standby Node never does. Set `POLL_AUTO_TALLY=0` to turn this off and tally by hand.
- **By hand.** A tally operator (or a platform operator) presses **Tally** on Host this Node (`/admin#deployment`) or in the back office (**Token poll tally**). `POST /api/polls/:id/tally` answers `202` with a job id at once; `GET /api/polls/:id/tally` shows the job: state, phase, ballots processed out of the total, attempts, and the last error. `?wait=1` waits and answers with the result (scripts and tests).
- **RPC errors.** Each RPC call is retried a few times. If the RPC is still down, the job waits and tries again with a growing pause (30 s, 60 s, … up to 15 min; `POLL_TALLY_BACKOFF_SECONDS`). After `POLL_TALLY_MAX_ATTEMPTS` (default 8) it stops as `failed` and waits for an operator. Weight reads run a few at a time (`POLL_TALLY_RPC_CONCURRENCY`, default 4).
- **Safe to restart.** The job works on copies and saves nothing until the end, so a crash or a restart mid-tally loses nothing: the next run starts over.
- **Events.** The job raises `poll.tallied` and `poll.tally_failed` (`deps.pollTally.on(...)`) for notifications.

Job states: `queued`, `running`, `waiting_finality` (the close block is not final yet; this is not an error), `retrying`, `needs_review`, `failed`, `done`.

### When a delegated-vote checkpoint does not match (`erc20_votes`)

At tally time every ballot's `getPastVotes` is read again. If any differ from the weight accepted at voting time, **nothing is counted** and the job stops as `needs_review` with a report: each voter, the expected weight, the replayed weight, and whether the snapshot proof still holds. The operator then:

1. **Retries on the second RPC** (`{ "rpc": "secondary" }`, needs `TOKEN_RPC_1_2`). A faulty provider is the usual cause.
2. **Or, as a last resort, excludes** the listed ballots: `{ "exclude": [{ "voter": "0x…", "reason": "…" }], "confirmExclusion": true }`. Only voters in the last report can be excluded, and each needs a written reason. The result then lists every exclusion (voter, expected and replayed weight, reason) inside the hashed result, adds the `BALLOTS_EXCLUDED` flag, and the outcome PDF prints it. The auditor fails a pack whose excluded ballots are not published this way. A ballot is never dropped silently.

### Monitoring

`GET /api/polls/:id/monitor` (tally operators) shows the ballot count, the last ballot time, each token RPC (`TOKEN_RPC_1`, `TOKEN_RPC_1_2`) with its latest and finalized block and the lag between them, whether the two RPCs agree, the time to close, and the tally job. The **Monitor** button shows the same. `/health` adds a `polls` section with RPC status, agreement and tally job counts, and the super-admin diagnostics add the same plus which `TOKEN_RPC_*` are set. RPC URLs are never shown; they can carry an API key.

## Auditor

`zk-voting.auditor.poll.v1` is a separate pack from the civic `zk-voting.auditor.v1`. `tools/auditor verify --offline` checks that the rules are the ones that were signed, every ballot's signature, choices and status, one ballot per address, the math, `resultHash`, and `ballotsRoot`. Its best answer is **consistent**: the weights are still the Node's word. With `--rpc` it reads every weight, the close block, the total supply and the snapshot from Ethereum again, asks each contract wallet (ERC-1271) whether it signed, and answers **verified**. A pack downloaded while some ballots are still inside their disclosure hour says `complete: false`; the auditor reports **pending disclosure** instead of a failure. See [`AUDITOR.md`](./AUDITOR.md).

## Anchoring on L1 (not done)

A token poll's result is not anchored on L1 (`l1Mirror: "skipped"`). ZkVotingRollup certifies civic votes only; anchoring a poll `resultHash` would be a separate change.

## Threats

Flash loans, rented tokens, whales, lying RPCs, reorgs, rebasing tokens, and operator tally edits are listed in [`THREAT_MODEL.md`](./THREAT_MODEL.md). Rebasing tokens (balances that move with no `Transfer`) are unsupported; preflight warns. The tally refuses to run until the close block is finalized.

## What phase 1 does not change

No change to the poll circuit, civic votes, ZkVotingRollup, or `computeIrv`.
