# Expected cost to operate ZK-Voting

**NOT FOR PROFIT** — civic public good. Not a commercial product. Jurisdictions run this **at cost** (hosts, L1 gas). There is no token, no paid tier, and no voter fee. See [`NOT_FOR_PROFIT.md`](./NOT_FOR_PROFIT.md).

**As of:** 23 December 2026, version 0.2.0. Gas is **measured** ([ROLLUP-V2, section 9](../../docs/proposals/ROLLUP-V2.md#9-speed-and-cost-measured), and the
calls of a site on a local chain); dollars are **estimates** at the prices that stand next to them.

**Today a site pays for its server and nothing else.** Polls cost no gas. Civic votes run on the practice chain or on Sepolia and Hoodi, where ETH is free.
Ethereum itself cannot be chosen before the contract has been audited. The dollars in sections 2 and 3 say what a vote would cost there.
Voters and guardians pay **nothing** anywhere.

---

## 1. Hosting

One Linux server with Docker runs everything ([Requirements](./self-hosting/requirements.md)).

| For | Server | **Estimate** / month |
| --- | --- | --- |
| Polls, and civic votes on the practice chain | 2 processors, 2 GB | ~$5–20 |
| Civic votes with proofs, up to some 10,000 ballots | 4 processors with AVX2, 16 GB | ~$30–130 |

The estimates are rough: providers differ a lot, and these prices were not looked up anew for this version. Making the proofs is the only part that
needs the larger one. So it can also be a small server and [a machine for proofs](./self-hosting/prover.md) that is rented by the hour for the
days of a vote. Four virtual processors prove 3.4 ballots a second with AVX-512, and 2.3 without it: 10,000 ballots in 50 minutes, or in 75.

Disk: 20 to 50 GB is plenty.

---

## 2. Ethereum: who pays for what

Two accounts, whose keys the site has made itself. You send ETH to the first, and it fills up the second.

| Account | Pays for |
| --- | --- |
| **The site's** (`node.key`, or `ROLLUP_PRIVATE_KEY`) | Its L2, votes, their rolls, calling one off |
| **The operator's** (`operator.key`, or `OPERATOR_PRIVATE_KEY`) | Batches with their proofs, the end of a vote, its result |

### Measured gas

| What | Gas | When |
| --- | ---: | --- |
| The contract and its three verifiers | 17.4 million | Once for a network, by whoever comes first. The contract that takes a server's word: 4.2 million |
| An L2 of its own, with its operator | 0.2 million | Once for a site |
| A vote with 3 to 16 guardians | 0.3 to 0.4 million | Once for a vote |
| Its roll | 1,300 a voter | Once for a vote. If somebody is taken off after registration has closed, changed pages are written again |
| Sending a batch of 1,012 / 5,060 / 14,168 ballots | 0.36 / 1.71 / 4.74 million | For each batch |
| **The proof of a batch, whatever is in it** | **11.8 million** | For each batch |
| Making batches final | 47,000 | For each batch |
| The end of a vote | 0.09 million | Once for a vote |
| Its result, with the proof | 11.9 million | Once for a vote |
| Calling a vote off | 0.04 million | Before the start |
| A ballot that goes to L1 past the operator (`forceBallot`) | about 12 million | Only when the operator refuses one. Whoever sends it pays. There is no page or command for it yet |

On a contract that takes this server's word nobody brings proofs: a batch costs some 0.2 million and the result 0.1 million, and 330 for each ballot.

---

## 3. One civic vote

**What decides the bill is the number of batches,** because each needs a proof of its own, for one ballot as for thousands. So the operator does not make one
for every ballot. It spreads about twelve over the time that a vote is open, with at least ten minutes and at most six hours between them. A vote has three more: for
itself with its roll, for its last ballots, and for its end. **When there is less ETH it makes fewer**, and always keeps back what the end and the result take.

Voting open for 12 hours, 60 of 100 people vote, 3 guardians, real proofs:

| On the roll | Ballots | Batches, with enough ETH | … with as little ETH as possible |
| ---: | ---: | ---: | ---: |
| 1,000 | 600 | 15: 192 million gas, ~$1,150 | 4: 61 million, ~$370 |
| 10,000 | 6,000 | 15: 205 million gas, ~$1,230 | 5: 87 million, ~$520 |
| 100,000 | 60,000 | 15: 340 million gas, ~$2,040 | 15: 340 million, ~$2,040 |

At 2 gwei and $3,000 for an ETH: a million gas is $6. At 20 gwei it is ten times that.

- **How much ETH to send.** `/setup` and Site admin > Civic votes: network say for how many more votes the money lasts. They count what a vote needs at least (four batches and the
  result, 69 million gas) and half as much again for a rising price: at 1 gwei 0.1 ETH a vote. With 0.35 ETH the operator makes all fifteen batches, so that ballots get to
  Ethereum sooner after people have voted. On a test network ETH is free, but faucets give little at a time.
- **What voters see.** Their page says by when the ballot should be on Ethereum. After that time it offers to make the ballot once more, in case the server has lost it. Only one counts.
- **Another rhythm.** `L2_BATCH_MAX_WAIT_SECONDS` in `voting_node/.env`, then `docker compose up -d l2`, before the vote starts. With 600 there is a batch every ten minutes: 70 in 12 hours, and
  about $5,000 instead of $1,150. When the money is short, ballots wait longer all the same.
- **The end of a vote is the moment that matters.** The last ballots go to L1 in one batch right after it, and **L1 takes them for a quarter of an hour. After that they are
  lost.** What the site does so that this does not happen, and what you can do: [The end of a vote](./OPERATOR.md#the-end-of-a-vote).
- **The roll** is paid for once for each vote: 1.3 million gas for a thousand people. From 10,000 people on it is more than a batch.
- **Ballots themselves** are cheap: some 330 gas each for the number that goes to L1.
- **A million voters** in 12 hours need seven machines of four processors for the proofs, or one large one. On L1: 1,300 million gas for the roll and 1,180 for each ballot in
  full batches of 14,168.

---

## 4. Email

Any SMTP server, or Amazon SES. Without one the site sends nothing, and costs nothing here ([Email](./self-hosting/requirements.md#email)).

| Mail | Who | Attachment |
| --- | --- | --- |
| 6-digit code | Every sign-in, a new vote PIN, a lost device | no |
| Terms of Use | When somebody agrees, and once after a new version | yes, PDF or text |
| Notices: admitted, voting opened, closes in 24 hours, closed, results | Everybody on a roll, unless they have switched it off | no |
| Invitations | Guardians, and people on a list if the office sends them | no |
| Receipt of a poll ballot | Only who asks for it | no |
| Official result | Only who has subscribed | yes, PDF |

Count **some 8 to 10 emails for each voter** in the month of a vote. Your own mail server, or the plan that you have, is often enough. With SES, at its list prices of
20 September 2026 ([pricing page](https://aws.amazon.com/ses/pricing/): $0.10 for 1,000, or $0.16 in the Essentials plan; attachments $0.12 a GB):

| People | Emails in that month | À la carte | Essentials |
| --- | --- | --- | --- |
| 2,000 | ~20,000 | ~$2 | ~$3 |
| 50,000 | ~500,000 | ~$50 | ~$80 |

Attachments are tens of KB, so they add cents at 2,000 people and a few dollars at 50,000. Dedicated addresses and the like are not needed.

**Mind the pace:** the site sends 60 notices a minute at most (`NOTIFY_EMAIL_PER_MINUTE`, in Site admin > Settings). To 50,000 people one notice takes 14 hours. Raise it
before a large vote, as far as your mail service allows.

---

## 5. Token polls

**NOT FOR PROFIT.** They send **no transaction**. Voters pay **$0**, except for `delegate`, if they choose to send that themselves. The site only reads the token's chain
through an archive RPC; what that costs depends on the provider, about $0 to a few dollars for a poll (**estimate**).

| Item | Reads |
| --- | --- |
| Taking a ballot | 1 `eth_blockNumber`, 1 `balanceOf`, and 1 `eth_call` for contract wallets |
| Counting it at the end (`balance_hold`) | 2 paged `eth_getLogs`, and 1 `balanceOf` for each block in which the holder moved tokens and for the close: about 3 for holders who do not |
| Delegated votes (`erc20_votes`) | `getPastVotes`, and the delegation logs from `VOTING_TOKEN_START_BLOCK`, once |

---

What a vote on the first contract cost is measured by [`get-gas-economics.sh`](../scripts/README.md#get-gas-economicssh). New votes are never made there.
