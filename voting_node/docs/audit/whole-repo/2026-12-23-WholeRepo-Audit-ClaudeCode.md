# Whole-repository review — 2026-12-23 (Claude Code)

**NOT FOR PROFIT** — civic public good, not a commercial product.

> **Disclaimer.** This is an AI-assisted review. It is **not** a substitute for an audit by a professional security firm. It does not certify the code, give legal assurance, or approve the system for a binding election. Findings may be incomplete, and some severities are judgement calls. Have every Critical and High finding confirmed by someone else.

> **Update, later on 2026-12-23.** The owner agreed to the contract and circuit changes proposed in §5
> and §6. They are made, on the same branch: v1's fixes, and v2 rebuilt from the circuits to what
> voters run in their browsers ([ROLLUP-V2](../../../../docs/proposals/ROLLUP-V2.md)). The tables below say what became
> of each finding. The text of the findings is unchanged and describes the reviewed commit. **I built
> these changes myself, so this review does not cover them: somebody else has to.**

## 1. Scope

| Item | Value |
|---|---|
| Repository | `mrabino1/zk-voting` |
| Commit reviewed | `63ad5c9` (`test/unstable`). Line numbers of open findings refer to it |
| Fixes | Branch `claude/sleepy-knuth-0zvkwi`, [PR #217](https://github.com/mrabino1/zk-voting/pull/217) |
| Reviewed | `smart-contracts/` (v1, v2, FRI verifiers, tokens, deploy scripts), `voting_node/` (node app, L2 operator v1 and v2, Rust prover and circuits, auditor, setup, Compose), `zk-entropy/`, `scripts/ceremony/`, `site/` (deployment only) |
| Changed after the review | Contracts and circuits, with the owner's agreement (§5, §6) |

**How.** Five separate review passes (node app; token polls; prover and v2 operator; customization; ceremonies and operations), plus my own pass over the contracts and the voting path. Findings marked *run* were reproduced on the original code with a script or test; the others were found by reading. The fixes of Critical and High findings have regression tests.

**Tools.** Foundry 1.8, solc 0.8.24, Node 24, PostgreSQL 16, Anvil, Chromium with axe-core, Rust (the pinned nightly) with Plonky2, `npm audit`.

**Severity.** As in the [October contract audit](../smart-contracts/2026-10-24-SmartContract-Audit-GrokBot.md): Critical = a forged or readable vote, or control, without special privilege. High = integrity, secrecy or liveness broken under a realistic setup or by one role. Medium = conditional. Low = hardening.

## 2. The short answer

**Can one person vote once, and can nobody say how they voted?** Before this branch, no: there were several ways to vote more than once, and several ways to learn or link a vote (§3). On this branch both hold **as long as the site is honest**: §7 says exactly what is enforced by whom. The v2 rollup makes them hold against a dishonest site too; it is built now, and needs an audit. The site's pages use it since version 0.2.0 (§13).

**Can the contracts be deployed?** On test chains. v1 has no batch proof and will not get one. v2, rebuilt after this review, has no known hole, and has not been audited by anybody else. Neither is on a public network today, so nothing has to be migrated.

**Can others make it their own, as with Discourse?** The look, yes: one stylesheet restyles every public page, and updates do not touch it. The words, no: most text, all emails and the Terms still need code changes (§9). Since 0.2.0 they do not (§13).

**Is this what Lighter does?** The same pattern, not the same code, and at a very different size (§8). The two lessons to take from Lighter: many voters per proof, and a way to replace a broken verifier.

| Area | Critical | High | Medium and Low | Status |
|---|---:|---:|---:|---|
| Votes and polls (§3.1) | 6 | 6 | 3 | Fixed |
| Secrecy (§3.2) | 1 | 2 | 3 | Fixed |
| Sign-in, pages, dependencies (§3.3) | – | 2 | 5 | Fixed |
| Token polls (§3.4) | 1 | 5 | 14 | Fixed |
| Customization, updates, recovery (§3.5) | – | 8 | 14 | Fixed |
| Found by installing and using it (§3.6) | – | 3 | 11 | Fixed |
| v1 contracts (§5) | – | 4 | 7 | 2 High and 6 others fixed; the other three are in v1's design, and answered by v2 |
| v2 rollup (§6) | 1 | 6 | 7 | Fixed; v2 is rebuilt |
| Smaller items (§10) | – | – | 12 | Open |

## 3. Found and fixed

### 3.1 Votes and polls

| ID | Severity | What was wrong | Now |
|---|---|---|---|
| V-01 | Critical, *run* | One signing key for vote passes served every election, and passes for polls needed no sign-in. A pass from any open poll, unblinded for another election, was valid there: **anyone could vote in a civic election, as often as they liked** | A key per election; a pass always needs sign-in, the roll and the PIN |
| V-02 | Critical, *run* | One pass sent in ten parallel requests cast **ten civic ballots**. The pass was marked as used only after the operator had answered | The pass is written down as used, on disk, before the ballot leaves the node |
| V-03 | Critical, *run* | The v1 operator applied **forced ballots** from L1 without checking that the sender is on the roll, and let them replace ballots under nullifiers that are public | Recorded as rejected. The contract still queues them (C-02) |
| V-04 | Critical, *run* | The default poll encrypted ballots to a key nobody kept, and **an operator typed the result in** | Outside test mode the node (`site_key`) or guardians hold the key; only the total is opened, with a published proof that the results page and the auditor check |
| V-05 | Critical, *run* | Polls with guardians accepted ballots **without any proof that they are valid**: one voter could add a thousand votes to one option and take them from another | Every ballot proves that each option is 0 or 1 and each question is within its limit, for this poll and this nullifier |
| V-06 | Critical, *run* | A civic ballot with a small-order point in its second half was accepted, and made the **whole result impossible to open** | Refused by the operator and the browser code |
| V-07 | High, *run* | A blank poll ballot counted as a vote, and ballots with several questions or choices lost all but one | Every answer counts, and a blank one counts for nobody |
| V-08 | High, *run* | With real settings (no test shortcuts) a poll could not accept any ballot | Works, and has a test that runs without shortcuts |
| V-09 | High, *run* | With `ALLOW_REVOTE`, any voter could overwrite anyone's ballot, because nullifiers are public | A replacement must show the secret of the ballot it replaces |
| V-10 | High, *run* | In a poll where all guardians are needed (2 of 2, 3 of 3), the last one to deal could cancel out the others and **hold the whole key alone** | Each deal proves that its guardian knows their own part; checked by the node and by every guardian |
| V-11 | High | A guardian could not see whether the key on L1 was theirs. A hostile site could register its own keys and open the result alone | The page and the tool compare with L1 and raise an alarm; `rollup-guardian check` asks L1 without the site |
| V-12 | High, *run* | The page said "accepted" when the connection had failed, and a pass whose answer was lost was a lost vote | The browser keeps the ballot and sends the same one again |
| V-13 | Medium | A ballot's proof was not tied to its nullifier, so ballots could be copied | Tied |
| V-14 | Medium | Moving a site from files to PostgreSQL left the keys of running polls behind (new on this branch, found in testing) | Keys move along on first use |
| V-15 | Medium | `POST /v1/ballots` on the operator was open when no token was set | Refused, except on this machine with the local test chain |

### 3.2 Secrecy

| ID | Severity | What was wrong | Now |
|---|---|---|---|
| P-01 | Critical, *run* | **Custom CSS could report votes and PINs**: `.choice:has(:checked){background:url(…)}` makes the browser ask for a file when a box is ticked. The check could be dodged with a comment mark inside a string | A stylesheet may load nothing at all; images and fonts are embedded. The check reads CSS as a browser does |
| P-02 | High | Requests about a ballot or receipt carried the session cookie, and the access log kept the nullifier, the time and the address | No cookie, no log line |
| P-03 | High, *run* | The time of every civic ballot was stored, and ballots were kept in order of arrival, next to a log of who asked for a pass when | No time, sorted by nullifier |
| P-04 | Medium | A node could give each voter a pass key of their own and recognise their ballot by it | The key's fingerprint is on the public record; the browser refuses another one and the receipt prints it |
| P-05 | Medium | Plugins ran on ballot pages; lazy images in custom HTML leaked like P-01 | Neither happens |
| P-06 | Medium | The secrets a passkey derives for the voter could be sent to the server by some password managers | Removed before sending |

### 3.3 Sign-in, pages, dependencies

| ID | Severity | What was wrong | Now |
|---|---|---|---|
| S-01 | High, *run* | Choosing an officer's public wallet address as a handle gave you **that officer's role** (clerk, registrar, tally operator) | A grant matches the account it was made for, or a proved address. Such handles are refused |
| S-02 | High | 27 production packages with known holes (1 critical) | 1 left, which no shipped code loads |
| S-03 | Medium, *run* | Session cookies were not `Secure` behind https | `Secure` |
| S-04 | Medium, *run* | Anyone could send unlimited sign-in codes to anyone | 8 an hour per visitor, 40 per address |
| S-05 | Medium | No content security policy, and any site could frame the ballot | A policy on every page; no framing, except public pages for sites you name |
| S-06 | Medium | Returning voters kept old ballot code after an update: only 7 files changed the version | Every script does |
| S-07 | Medium | A handle could contain invisible characters and look exactly like someone else's | Refused |

### 3.4 Token polls (ERC-20)

| ID | Severity | What was wrong | Now |
|---|---|---|---|
| T-01 | Critical, *run* | The filter for token events was never sent. `erc20_votes` polls **failed on every real network**, and holding polls read the whole token's history. All tests used a simulated chain | Raw `eth_getLogs`, tested against a real node |
| T-02 | High, *run* | Whoever proposed a poll chose the option ids. With ids `1` and `0`, everyone who clicked **No was counted as Yes**, and the auditor agreed | Ids are assigned or checked, looked up exactly, and the wallet shows the title and the chosen words |
| T-03 | High, *run* | **The auditor accepted forged results** (swapped labels, missing ballots, another close block, no quorum) | It recomputes everything, and with `--rpc` asks the chain |
| T-04 | High, *run* | Ranking Abstain first gave the full weight to the next option | Abstain stands alone; ranking only some options is possible |
| T-05 | High, *run* | After an RPC error, anyone could read the operator's RPC address **with its secret key** | Only a code is public |
| T-06 | High, *run* | One anonymous request rebuilt the snapshot tree and froze the node (15 s for 3,000 delegates) | Built once, in slices; a proof takes 3 ms |
| T-07 | Medium, *run* | Tokens borrowed for the last block decided a poll | New rule: only tokens held since before the start count (`holdFrom: "start"`) |
| T-08…20 | Medium/Low, *run* | A late ballot could block the count; proposal limits could be raced; quadratic weighting rewards splitting (documented as the opposite); no rate limits; MKR, UNI and COMP refused; a late start block silently left delegates out; a second RPC one block behind refused votes; the RPC's chain was never checked; a refused edit changed the poll anyway; honest results failed the audit; a precompile address could vote; replaced delegations stayed usable; the first option was preselected | Fixed, each with a test |

### 3.5 Customization, updates, recovery

| ID | Severity | What was wrong | Now |
|---|---|---|---|
| D-01 | High, *run* | A light palette made ballots unreadable (white on white) | Missing colours are worked out; every palette tried passes contrast |
| D-02 | High, *run* | A backup restored on a new host refused every write until restarted many times | Accepts writes at once |
| D-03 | High, *run* | "José García" printed as "Jos? Garc?a" in official PDFs | Correct for Latin names |
| D-04 | High, *run* | One theme part this version did not know (after a rollback) dropped the whole theme | Every other part is kept |
| D-05 | High, *run* | Safe mode left broken colours and plugins on, with no way back | Covers everything; `PLUGINS_SAFE_MODE=1` starts without plugins |
| D-06 | High, *run* | Docker ignored 31 documented settings | Passed on |
| D-07 | High, *run* | The AGPL source link vanished on every real host | Shown |
| D-08 | High, *run* | The custom header appeared below the footer on wide screens | In its place |
| D-09…22 | Medium/Low | Preview, renaming, menus lost from a layout file, plugins switched off by an update, unsaved text lost on publish, high contrast overridden, and others | Fixed |

### 3.6 Found by installing and using it

At the end I installed the site with real Docker images and used it as people would: as its administrator, as an
officer, as a guardian and as a voter, with nothing but a browser. That found what no test had.

| ID | Severity | What was wrong | Now |
|---|---|---|---|
| I-01 | High, *run* | The built-in test chain makes a block only when somebody sends a transaction, so time stood still on it. In every default installation a practice vote hung at the guardians' quiet hour, at its start and at its end | Site and operator make a block when a time has come |
| I-02 | High, *run* | The site waited for a healthy L2 operator: a wrong L1 address or key kept polls and everything else down as well | It starts without it; `/health` says how the operator is |
| I-03 | High, *run* | The PIN pad asked the server after every digit before it showed it. A second tap in between replaced the first, so on a slow connection nobody could set the PIN they typed | The pad shows taps by itself |
| I-04 | Medium, *run* | After making a passkey, the registration page still asked people to identify themselves and had no PIN pad until it was reloaded | It goes on for them |
| I-05 | Medium, *run* | Whoever could not sign in read nothing: the page wiped its own message | It stays |
| I-06 | Medium, *run* | Two transactions of the site at the same moment (the background job and a click) took the same nonce; one failed with "internal error" | One after the other |
| I-07 | Medium, *run* | Without a mail service the site said "sent" for invitations, codes, receipts and the Terms PDF. With one, it kept the text of every mail in memory | It says that it sends no email, and keeps none |
| I-08 | Medium, *run* | Every "service unavailable" was marked as a handover, so browsers sent the same request five times | Only a handover is |
| I-09 | Medium, *run* | A vote whose test chain had been started anew gave "internal error", and a new vote could get its number, and with it its voters | The stored configuration is compared |
| I-10 | Medium, *run* | A vote waiting for its guardians raised "background job failed" instead of "guardians are missing" | The right one |
| I-11…14 | Low, *run* | Six pages could show the word "null", among them every civic result; an officer who counted too early read "election still open"; the ballot's question stood on the edge of its card; public texts were behind the code | Corrected |

## 4. How this was checked

| Suite | Result on this branch |
|---|---|
| Node app | 1,149 of 1,149 pass on files. Run again with **every site under test in its own PostgreSQL 16 database**, 1,137 pass; the other 12 open the JSON file that only exists in file mode. The tests that need PostgreSQL pass too. One browser test (`landing-builder-browser`) failed once in five full runs: it compared two pages whose sample dates count from now, and the minute changed in between. The test was at fault, and is fixed |
| L2 operator v1 and v2 | 84: 82 pass, 2 need the prover. One of these was run with it (next line); the other needs more than the 15 GB of memory here |
| Rust prover | unit and batch tests pass; one election with **real proofs** end to end through the service (4 min) |
| Voter browser + node + operator + Anvil (`test:fullstack`) | passes |
| Auditor, packages, docs, setup | 12, 24, 12, 20 pass |
| Contracts (`forge test`, unchanged code) | 161 pass, 1 skipped |

**After the contract and circuit changes** of the same day: node app 1,161 of 1,161; L2 operators 76 and one
that runs on request (it passes: an election with real proofs on the real verifiers, 4 minutes); prover 34;
contracts 160, 1 skipped; packages 34; auditor 12, docs 12, setup 20; the full-stack civic vote passes.

**Installed with Docker** (the project's own Dockerfiles, PostgreSQL 16):

- `./setup.sh`, `docker compose up`, the setup pages in Chromium; then a poll with five voters in five browsers, from
  the first visit to the count that a visitor's browser checked itself.
- **Update and rollback.** The version before this branch, installed and used (an administrator with a passkey, theme,
  custom CSS and HTML, accounts, polls), updated in place, taken back to the old version and updated again. Everything
  was still there each time, and new votes work on the contract that the old version had deployed.
- **An election on v2 by its manual**, with the prover in the operator's container, real proofs and a relay: five ballots
  on L1 40 seconds after the last one, the result 45 seconds after the end, all on one machine with 4 virtual processors.
- The voters' client built in the official Rust image has the recorded hash.
- **A civic vote on v1 in real time**: 66 minutes with the guardians' quiet hour, and nobody moved a clock.

The election by the manual, the vote in real time and the way back and forth between versions were done by hand; the
voters in browsers are tests now (`voter-journey-browser`, `civic-vote-browser`).

The attacks of §6 were replayed against the fixed service with real proofs and an L1 on Anvil: crafted ballots are dropped, honest ones after them settle, and a restart works.

## 5. v1 contracts

| Finding | Now |
|---|---|
| C-01 | **Fixed.** The hour for complaints has no exception, and after the timeout nobody joins who is not needed |
| C-02, C-04, C-07 | v1's design: one queue, one verifier for ever, operators for everybody. **v2** has a queue, operators and deadlines for each L2, and verifiers that can be replaced with 30 days' notice, or at once when they are proven broken |
| C-03, C-09 | **Fixed.** Each recipient can ask each dealer once, side by side |
| C-05 | **Fixed.** `k >= 2` and at least 5 ballots, in the contract |
| C-06 | **Fixed.** `inSubgroup(D)` |
| C-08 | **Fixed.** Chain id and address are in the commitment |
| C-10, C-11 | **Fixed** |

Each fix has a test made from its proof of concept (`KeyCeremony.t.sol`, `Results.t.sol`, `Batches.t.sol`, `SignalVotesToken.t.sol`).

The findings:

`ZkVotingRollup.sol` and `libraries/Guardians.sol`. The proofs of concept are Foundry tests, quoted in [the appendix](./2026-12-23-WholeRepo-Audit-ClaudeCode-PoC.md).

**C-01 High, *run*. One late guardian can hold the result hostage.** `Guardians.finalize` (`:211`) accepts a key when everyone has committed and an hour has passed, **or** when a day has passed since the start. The second case skips the hour in which recipients can complain. A guardian who commits just after the deadline and finalizes in the same block never has to send anyone their share, and nobody can complain. In a 2-of-3 committee the two honest guardians then cannot open the result without the share the third kept back.
*Fix:* accept commitments only before the timeout, and require the quiet hour in both cases: `quiet && (everyone || timedOut)`.

**C-02 High, *run*. Anyone can fill the queue that every election shares.** `forceBallot` (`:337`) checks only sizes and times. A garbage ballot costs about 54,000 gas, needs no place on the roll, and the operator must process it in order. If anything waits longer than three days, anyone can call `activateDesertMode` (`:460`), which stops **all** elections of **all** jurisdictions, for good.
*Fix:* the per-L2 isolation of [PER-L2-ROLLUP](../../../../docs/proposals/PER-L2-ROLLUP.md), and forced ballots that carry an eligibility proof (v2 has this) or a deposit.

**C-03 High, *run*. An answered dispute can be sent again.** The signature for `openDispute` (`:170`) covers only the dealer. After the dealer has answered, any outsider can send the same transaction again. If nobody reveals the share again within the hour, an honest dealer is excluded.
*Fix:* remember answered disputes (one per dealer and recipient), or put a counter in the signed message.

**C-04 High. There is no way out if the proof system breaks.** The verifier is fixed when the contract is deployed. That is a strength: nobody can swap it. But BN254 was declared insecure on 6 December 2026, and Lighter could react within days only because its verifier can be replaced. An immutable contract with a broken verifier accepts forged results forever.
*Fix:* let a new verifier be proposed with a long delay (30 days or more), during which every L2 can finish or leave, and which no key can shorten. Or keep the contract immutable and add a permanent stop that anyone can trigger with a proof that the verifier accepts something false.

| ID | Severity | Finding | Proposed fix |
|---|---|---|---|
| C-05 | Medium, *run* | `minBallots = 1` and a 1-of-1 committee are accepted: one official alone can open a single ballot | Floors, for example `minBallots >= 10`, `k >= 2`; higher ones per jurisdiction |
| C-06 | Medium, *run* | A decryption share may contain a point of low order. It passes the proof (after a few tries) and spoils every combination it is in; shares cannot be posted twice | `inSubgroup(D)` in `_chaumPedersen` (`:331`) |
| C-07 | Medium | Any operator can roll back another operator's committed batches (`revertBatches`, `:443`), and operators are added by one governor key without delay | Per-L2 operators (PER-L2-ROLLUP §3) |
| C-08 | Low | The batch commitment (`:378`) does not contain the chain id or the contract address. v2's does | Add them |
| C-09 | Low | One dispute per dealer at a time: a dishonest recipient can occupy the slot | One per dealer and recipient |
| C-10 | Low, *run* | `SignalVotesWrapper` mints more than it received for tokens that take a fee, cannot wrap tokens that return nothing (USDT), and locks funds withdrawn to itself | Mint the difference in balance; safe transfer calls; refuse itself |
| C-11 | Low, *run* | `DeploySignalToken.s.sol:58` overwrites `deployments/<chain>.json`, the rollup's own record | Another file name |

**Checked and sound in v1:** every guardian action is signed or proves itself; dealers prove they know their part; Chaum-Pedersen and Schnorr challenges bind chain, contract, election, option and index; `finalizeResult` checks each question against the ballot count, so no total can be made up; roles; batch chaining and queue order; the governor cannot touch an election.

## 6. v2 rollup and prover

v2 was rebuilt after this review: other circuits, contract, operator, and for the first time a client
for voters, a guardian ceremony and proved results. What became of the findings:

| Finding | Now |
|---|---|
| R-01, R-06 | **Gone.** Point addition is complete (no crafted point has no answer), and every request on L1 has a proof, as counted or as void. The tests try the crafted points |
| R-02 | **Gone.** One ballot for each nullifier; there is no replacing. That is also what was asked for: "once they've voted, they can't vote a second time" |
| R-03, R-11 | **Gone.** The roll is fixed from the start on; a batch takes requests before ballots; a ballot for another roll is not taken, or proved void if it was forced |
| R-04 | **Fixed.** L1 checks that the key is in the group (59,000 gas), and every guardian signs the election |
| R-05 | **Fixed.** A request writes 256 voters (about 1,300 gas each); the deadline grows with the queue; 16.7 million voters an election |
| R-07, R-09, R-10, R-12, R-13 | Fixed before; that code is replaced, and the new one has tests for the same cases |
| R-08 | **Three challenges in every layer** (122 bits and more). FRI: 100 bits against known attacks in the inner layers, 58 of them proven; 128 proven in the last. A stricter setting is one line and costs about 1.8 times the work: the owner's choice ([ROLLUP-V2 §8](../../../../docs/proposals/ROLLUP-V2.md#8-how-secure)) |
| R-14 | **Fixed.** The operator compares the prover with L1 on every round, so a crash needs no repair; requests count after 5 blocks; ballots are deleted only when L1 has finalized. Anybody can send a forced ballot for the voter |

The findings, on the reviewed commit:

`ZkVotingRollupV2.sol` was marked "not for deployment yet", and that was right. What is there is good: no missing constraint, no usable dummy proof, and both verifying keys in `FriBatchVerifierConstants.sol` match the circuits. All 600 altered proofs were refused. The remaining problems are in the rules around the proof. The tests for R-01 to R-04 are in [the appendix](./2026-12-23-WholeRepo-Audit-ClaudeCode-PoC.md).

| ID | Severity | Finding | Status |
|---|---|---|---|
| R-01 | **Critical**, *run* | **One voter can freeze the rollup.** The circuit adds curve points with a formula that has no answer for a point plus itself. Every sum starts at the known point `(G, PK)`. A voter who picks the ElGamal randomness `r = 1` or `-1` and **forces** that ballot on L1 (about 14M gas) puts a request in the queue that can be neither applied nor rejected. After three days anyone can freeze everything | **Open.** Start each sum at points whose discrete log nobody knows (hash to curve) and subtract them in the tally. Changes the circuits and both keys. [ROLLUP-V2 §5](../../../../docs/proposals/ROLLUP-V2.md#5-forced-ballots) said that this cannot happen; corrected |
| R-02 | High, *run* | **An older ballot can be put back** after the voter has changed it: ballots carry no order. The operator can do it, and for a forced ballot anyone can, by sending its public data again | **Open.** A sequence number in the voter proof, stored with the nullifier, that must grow |
| R-03 | High, *run* | **A voter struck off on L1 before the start is still counted** if the operator takes ballots before it has processed the strike | **Open.** Refuse ballots until the election's last roll change is applied, or fix the roll with an OPEN operation at the start |
| R-04 | High, *run* | **A bad joint key stops the queue.** L1 checks only that the numbers are small enough. A point off the curve can never be processed; the point of order 2 makes every ballot fail and readable | **Open.** Check on L1 that the point is on the curve and that `x` is a non-zero square (about 75 multiplications) |
| R-05 | High, *run* | **An ordinary large roll can freeze it.** At most 2^20 registrations have a proof, but L1 has no cap. Four requests fit in a batch, so three days allow about 4,000 to 12,000, at about 2.7M gas per voter | **Partly.** Checking new entries no longer takes hours. **Open:** register a whole roll by its root, cap it on L1, let the deadline grow with the queue |
| R-06 | High, *run* | A crafted **ordinary** ballot (as in R-01) stopped the prover for good, also after a restart | Fixed: refused before anything changes; a failed batch is rolled back |
| R-07 | High, *run* | Four bytes that are not hex ended the prover, and `/health` still said ok | Fixed: refused; a dead prover is reported and restarted |
| R-08 | Medium | The claimed "128 bits without conjecture" holds only for the last layer's queries. The layers below give 100 bits with, and 58 without, the usual conjecture; the permutation argument about 89 | **Open.** 75 queries and 3 challenges in every layer, or say so in the docs |
| R-09 | Medium, *run* | An oversized number in a nullifier made the operator settle empty batches forever | Fixed |
| R-10 | Medium, *run* | Ballots accepted just before the cutoff were dropped; a receipt could say "settled" for a ballot that was not | Fixed |
| R-11 | Medium | People who are not on the roll can fill the queue with ballots for an invented roll | **Open** (the OPEN operation of R-03 closes it) |
| R-12 | Medium | Arrival times were public next to nullifiers; the state log was readable by others | Fixed |
| R-13 | Medium, *run* | The only v2 ballot maker used related randomness: the vote in the repository's own test ballot can be read without a key | Fixed; test-only and refused otherwise |
| R-14 | Low | A crash between the prover's log and the operator's file needs repair by hand; L1 is read without waiting for finality; the sender of a forced ballot is public next to its nullifier | **Open** |

The guardian ceremony, the tally and ballots from a browser did not exist then. They do now, and are not
reviewed by anybody but their author.

## 7. One person, one vote, and nobody can say who

What happens now when someone votes:

1. **Who are you?** The voter signs in and enters their PIN. The site checks the roll and signs a **blinded** pass, once per person and election. It writes down who took a pass. It cannot see the pass.
2. **One ballot.** The browser encrypts the ballot, adds the proofs, and sends it with the pass, without cookies. The site checks its own signature and that the pass is unused. It cannot tell whose it is.
3. **The count.** Only the sum of all ballots is opened, by guardians (or by the site, on a poll without them), and the opening is proved.

| Promise | Who can break it now | What it takes to remove that trust |
|---|---|---|
| Nobody votes twice | The site operator, by giving itself passes. Nobody else | A proof in zero knowledge that the voter is on the roll, checked on L1. **v2 does this**, with the proof made in the browser |
| Nobody votes who is not on the roll | The registrar (who is a person?), and the site operator as above | The same; the registrar stays, with every change public |
| Nobody learns a vote | k guardians together with the operator. On a poll without guardians, the site operator | Guardians who are independent of the site |
| Nobody learns who cast a ballot | Someone who sees the site's traffic and compares times and addresses | A relay run by someone else that takes sealed ballots and passes them on together. **Built for v2** (`l2/relay`) |
| The page does what it says | The site operator, or whoever breaks into it | Published builds that others compare with what the site serves (v2's client builds to the same file everywhere); a second program for casting |
| A voter cannot prove their vote to a buyer | A voter who keeps their browser's secrets can | A design such as MACI |

A wallet is not a person. For votes tied to people the site must know who is on the roll, so the blind pass (now) or the zero-knowledge proof (v2) is what separates the person from the ballot. For token polls the address, its weight and its choice are public by design, and the pages say so.

## 8. Lighter, compared

`ZkVotingRollup` follows the pattern of Lighter and zkSync Lite (commit, verify, execute; a queue on L1; desert mode). It is the project's own code, not Lighter's contract. Lighter's numbers below come from public sources (§12), not from tests of mine.

(The column on v2 describes the reviewed commit. Since then: verifiers can be replaced, with 30 days' notice; an operator who refuses or disappears stops nothing, anybody goes on; one contract serves any number of L2s; 5,060 ballots a batch at 2,700 gas each; [measured numbers](../../../../docs/proposals/ROLLUP-V2.md#9-speed-and-cost-measured).)

| | Lighter | v1 here (runs today) | v2 here |
|---|---|---|---|
| What L1 checks | Plonky2 proofs, wrapped in a small one. The wrap moved from BN254 to BLS12-381 on 10–11 December 2026 | Nothing yet (mock verifier, test chains only) | Plonky2's last layer directly, hashes only. No wrap, no trusted setup |
| Can the verifier change? | Yes: 21 days' notice, which a multisig can skip | Never | Never |
| If the operator refuses you | Request on L1; after 14 days anyone can freeze it and users leave with their own proof | 3 days, then all elections stop | Same, with an exit per election |
| Rollups per contract | One. Other chains have their own deployment | One queue and one operator chain for everyone | Same |
| Size | About 755 operations a second over a day, a proof about every 4 minutes. I found no source for a sustained 5,000 to 25,000 | – | 32 ballots and 4 requests per batch; 1.5 to 4.5 minutes per batch on 4 cores |
| Cost on L1 | Spread over the many operations of a batch | – | About 11M gas per batch: 340,000 per ballot when full, 2.7M per registered voter |

What follows for this project:

1. **Speed is not the problem; the size of a batch is.** The proof on L1 costs the same for 32 ballots as for 3,000. Aggregating more chunks (the prover is built for it) and registering a roll by its root would leave little more than each ballot's 70 bytes to pay for, roughly a hundred times less per vote. Beyond a few thousand ballots a batch, those bytes belong in blobs. A country of 10 million voters needs this; it does not need 25,000 a second.
2. **One contract for many L2s** is the goal of this project and not what Lighter does. The project's own proposal, [PER-L2-ROLLUP](../../../../docs/proposals/PER-L2-ROLLUP.md), is the right design: own queue, own operator, own desert mode, no gatekeeper. I would add three things: a way to replace the verifier (C-04), requests that can always be either applied or rejected (R-01, R-04), and a deadline that grows with the queue (R-05).
3. **Checking the hash-based proof directly is the more careful choice** after BN254, and it is quantum-resistant. It costs about 30 times more gas than a wrap. The BLS12-381 wrap stays an option for cost ([L1-PROOF-VERIFICATION](../../../../docs/proposals/L1-PROOF-VERIFICATION.md)), and accepting either only when both agree would survive a break of one.

## 9. Making it your own, compared with Discourse

| | Here | Discourse |
|---|---|---|
| Colours, fonts, layout | One stylesheet restyles all public pages, and nine colours can be picked in the browser. **Survives updates.** Office pages keep the stock look | Same, plus several themes, components with settings, light and dark |
| Home page | Builder with 20 kinds of sections, drafts, history, API | Through themes |
| Header, footer, menus, CMS pages | In the browser, stored in the database | Same |
| Plugins | Permissions, checksums, own pages, 5 places on public pages, 4 server events | Hundreds of places and events |
| Text | **1,600 texts in 10 languages, in files.** About 1,100 more are English in the code | Any text, any language, in the browser |
| Emails, Terms | **In code** | In the browser |
| Pictures and fonts | Embedded in the stylesheet or on another host | Uploads |
| Settings | Some in the database, some only in the environment | All in the browser; the environment can fix some |
| Updates | `git pull`; the database is migrated under a lock; a fork's `site/` folder and plugins never conflict | Button in the browser |
| Backup | One encrypted file, with theme and settings | Same |

In order of value for people who fork:

1. **Text in the database**, per language, with a default language. Then emails and Terms the same way.
2. **One settings table with a page in Site admin**, with a mark on every value that the environment fixes. Today rules such as `RESULTS_MIN_VOTES`, `POLL_*` and `NOTIFY_*` need the environment and a restart.
3. **Uploads** for logo, icons and fonts.
4. **A version number that moves** (it has been 0.1.0 since the start) and a plugin interface version, so a plugin can say what it works with.
5. **Themes made of parts**, with settings, and light and dark.

## 10. Smaller open items

- Sign-in says whether an address is known (404 or 200). Documented; a voting site should answer the same either way.
- Alert and mail webhooks (super admin only) can reach addresses inside the network.
- The main API relies on `SameSite=Lax` against cross-site requests; only Site admin has a token.
- Receipts are not signed by the node, so a voter can notice a missing ballot but not prove it.
- Ties when the last option is eliminated in ranked token polls follow a published rule but are not marked.
- Contract wallets that do not exist yet (EIP-6492) cannot vote. Token polls accept Ethereum mainnet only, on purpose.
- **The entropy ceremony protects nothing yet**: no key or proof uses its output. The setup page now says so. Its app also trusts whoever sets the first password when no token is configured, and trusts proxy headers by default.
- Guardian backups accept a passphrase of 10 characters. The format can move to a stronger key derivation.
- Every civic ballot rewrites the election's whole record, and the v1 operator its whole state file. Fine for thousands, not for millions.
- The same roll entry is used in every election, so observers can see which elections a (nameless) voter is registered in. Ballots are not linked.
- Workflows pin actions by version, not by hash.
- `apps/node/package-lock.json` is a leftover that no build uses; scanners will report its old packages.

## 11. Not covered

Real mainnet or hosted RPC providers, hardware wallets, a deployed Safe. A Coolify server. Screen readers, Firefox, Safari. Load beyond 5,000 delegates. The v1 Circom circuits, which are being retired. `Plonky2Gates.sol` line by line. The `site/` content.

## 12. Sources

- Ethereum Foundation, [A security warning about the BN254 curve](https://blog.ethereum.org/2026/12/06/bn254-security-warning), 2026-12-06 (read).
- L2BEAT, [Lighter](https://l2beat.com/scaling/projects/lighter) and [Exchange risk and how Lighter escapes it](https://l2beat.com/publications/exchange-risk-and-how-lighter-escapes-it); Lighter, [Technical architecture](https://docs.lighter.xyz/about-lighter/technical-architecture-lighter-core) and [whitepaper](https://assets.lighter.xyz/whitepaper.pdf); The Defiant, [Lighter drops BN254 from its Ethereum proof system](https://thedefiant.io/news/security/lighter-drops-bn254-from-its-ethereum-proof-system). Read through a search tool, since these hosts are not reachable from the review machine. Check them before quoting.

## 13. Since this review: version 0.2.0

What §7 and §9 asked for, and where it stands:

| Asked for | Now |
|---|---|
| Civic votes on v2 through the site's own pages | Every new civic vote. Guardians and voters need nothing but a browser. Votes on v1 go on there until they are counted |
| Text, emails and Terms in the browser, per language | Site admin > Texts, Emails, Terms of Use. All of it in ten languages. What tells voters whether a count is right, or who can see their vote, cannot be reworded, and what explains how to vote cannot change while people vote |
| One settings table, with a mark on what the environment fixes | Site admin > Settings, 30 settings; `/setup` saves everything that a new site needs |
| Uploads for logo, icons, pictures and fonts | Site admin > Pictures and files |
| A version number that moves | Date and commit, with a notice when there is a newer one |
| An installation for people who are no technicians | `./setup.sh` asks for the address only; HTTPS comes with it. `./update.sh`, with a backup and a way back |
| Proving on more machines | Site admin > Civic votes: proofs. One line to paste on a Linux machine, which then comes by itself |

**Found on the way, and fixed**

- A driver's licence number alone was enough to sign in on a site without email, and with email the code went to an address that
  whoever signed in could name. A number is now never enough, and codes go only to an address that the account already has. New sites
  offer passkeys and email.
- Result pages said that Ethereum had checked a proof when the contract only believes the site. They now say what is true.
- Updating a real installation of the version before this review, with votes that were going on, showed that polls without guardians
  could not be voted in afterwards: they had no key. Those without ballots get one.
- **Ballots could be lost at the end of a civic vote, and nobody was told.** L1 takes ballots for 15 minutes after the end. A server
  that was away longer than that dropped the ballots that waited, with one line in its log. Now everything goes to L1 a quarter of
  an hour before the end; an alarm comes while something can still be done; `./update.sh` changes nothing around the end; and if
  ballots are lost all the same, the office and the public read how many.
- **A long vote cost ten times what the site said.** There was a batch every ten minutes, each with a proof of 12 million gas, and the
  site counted three batches a vote. A site could run out of ETH while people voted. The operator now spreads about twelve batches
  over the vote, makes fewer when the money is short, and always keeps back what the end and the result take.
- **Who was admitted to a civic vote when could be worked out.** The roll goes to L1 sorted, so that nobody sees that. But the site
  published the root of its own tree, which is in the order of admission, after every change. It does not any more.
- A backup made in Site admin could not be put back on Postgres. A person taken off the roll after registration had closed stayed on
  L1's. A vote called off after its start went on there. A lost ballot could not be made again. All four are repaired.
- Voters did not read who the guardians are, though the office is asked for a name "that voters see". Now they do.
- The key ceremony for the first circuits was still offered, although its curve is broken. It is retired, and a new one is refused.

**How it was checked.** With real Docker images: a new installation from a clone, set up in the browser; a whole civic vote with two
guardians and five voters in their own browsers, updated three times while it ran, and another one in real time in which the L2 was
restarted while two people voted; a backup put back after everybody had been deleted; one version back and forward again; the old version, filled with a poll, a civic
vote and three voters with passkeys, updated in place, and both votes finished; a separate machine that alone made the proofs for
a contract that checks them, five ballots in 15 seconds. All of that ran on one machine with a local chain. Not tried: Sepolia, Hoodi, a
Coolify server, telephones other than emulated ones, more than one proving machine at a time.
