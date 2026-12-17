# Vote delegation

> **Status: implemented for token polls (`erc20_votes`) on Ethereum mainnet. The non-anonymous "proxy voting" option below is implemented for Node-counted member elections (opt-in per election, refused on civic votes settled on the rollup). Civic anonymous delegation is not implemented and stays out of scope.**
> `delegate(address)` lives on the ERC-20. This Node never sends it. Weight is `getPastVotes` at one finalized block, committed with a Poseidon root. The choice stays public. See [`POLLS.md`](../POLLS.md).
> A delegate directory (signed profiles) and gasless delegation (`delegateBySig`, signed by the holder, submitted by anyone who pays the gas) are implemented: [`POLLS.md#delegates`](../POLLS.md#delegates).

## The idea

MakerDAO-style delegation: a voter calls `delegate(delegate)` to lend their voting weight to someone else and `undelegate()` to take it back.

- **Optional per election.** Delegation would be off unless the jurisdiction approves it when the election is constructed. Each jurisdiction decides whether its rules allow it.
- **Undelegate at any time.** A delegator can withdraw whenever they want. But weight that has already been used in a vote cannot vote a second time, whether by the delegate or by the delegator.
- **Effective weight counts only eligible delegators.** A delegate's weight is the number of delegators who are eligible and not disqualified for that election (or question), not the raw number of delegations. Example: 100 people delegate to one delegate, but only 50 of them qualify to vote, so the delegate's effective weight is 50.

## Where it fits: ERC-20 token polls

`erc20_votes` is that token-poll path, and only that path:

- Weight is public and comes from `getPastVotes` at one finalized Ethereum block, so delegation reveals nothing the snapshot does not already publish.
- `balance_hold` is unchanged: the holder votes, and weight is the minimum balance through close.
- The poll creator chooses the weight source. The default remains `balance_hold`.

Civic elections do not gain a delegate function from this work.

### Directory and gasless delegation

Tally- and Agora-style tools pair delegation with a delegate directory and a gasless path. This Node does both without sending a transaction:

- **Profiles** are EIP-712 messages signed by the delegate address (EOA or ERC-1271). Newer `issuedAt` replaces, the delegate can withdraw, the site owner can hide with a public reason (site audit log). The statement is Markdown shown through the safe subset.
- **Gasless delegation** uses ERC20Votes `delegateBySig`. The holder signs the token's own `Delegation(delegatee, nonce, expiry)`; the Node verifies it (recovers to the holder, current `nonces(holder)`, not expired) and keeps it in a public queue. Anyone, usually the delegate, submits it from their own wallet and pays the gas. Status (`done`, `stale`, `expired`) is read lazily from `delegates(holder)` and `nonces(holder)`.
- The rule that the Node never writes to Ethereum is unchanged. A relayer that pays gas on the holder's behalf would be a separate, funded service and is out of scope.

## Risks for anonymous civic elections

1. **Delegation is a verifiable receipt.** "I gave my vote to X, and you can check it" is exactly the kind of proof a vote buyer or coercer wants. It breaks receipt-freeness, which the civic design works hard to protect (see [`THREAT_MODEL.md`](../THREAT_MODEL.md) and [how voters' privacy is protected](../how_voters_privacy_is_protected.md)).
2. **Eligibility and disqualification must be enforced per delegator, not per delegate.** Doing that on-chain links each delegator's identity to the delegate. Doing it privately means every delegator produces a zero-knowledge proof of eligibility that consumes their own nullifier and adds one unit of weight to the delegate. That requires new circuits, a new trusted-setup ceremony and a new audit, roughly as large as the core voting proof.
3. **Timing and double-vote edge cases.** Each case needs a firm rule, and each rule is one more thing to get wrong:
   - A delegator undelegates and then votes directly.
   - A delegate votes, and then delegators undelegate.
   - A delegator is disqualified after their weight was already used.

   Candidate rules: **weight locks once it is used**, and **a direct vote overrides a delegation** (if it is cast before the delegated weight is used).
4. **Concentration of power.** A few large delegates become obvious targets for bribery and pressure, which works against one person, one vote.

## Options if it is pursued

- **Token polls only** (recommended): moderate work, low risk, as described above.
- **A non-anonymous "proxy voting" mode** for jurisdictions that want it: clearly labeled as not secret, so voters know a proxy vote is public and traceable. **Implemented** for Node-counted member elections (`src/proxyVoting.mjs`, `/api/elections/:id/proxies`):
  - Off by default; the clerk turns it on per election before the roll is frozen, and `{ maxPerProxy, deadline, disclosure }` is bound into `ballotSpecHash`.
  - One right, not weight: the proxy takes the member's single blind vote pass (`POST /vote-pass` with `onBehalfOf`). The ballot is a normal cookie-less ballot; the proxy's browser makes its nullifier under a per-appointment scope so it differs from the proxy's own ballot.
  - Firm rules for the edge cases above: the pass locks once taken (by the member or the proxy, whoever is first); a direct vote overrides the proxy if the member takes their pass first; a disqualified member or proxy cannot take the pass; no chains; at most `maxPerProxy` per proxy.
  - Public by default (who appointed whom, and whether it was used); `disclosure: "officers"` keeps names to the clerk and registrars. Every step is a block-explorer event.
  - Not available on a civic vote settled on the rollup: there the nullifier is `Poseidon(nullifierSecret, l1ElectionId)` from the voter's own passkey, and the operator accepts one ballot per nullifier. A proxy would need either the member's secret or a protocol change (for example a proxy nullifier scope the batch circuit accepts), which is out of scope here.
  - On the Node-counted path the vote circuit, once a real Groth16 proof is required, binds the nullifier to the prover's own leaf and the election id; a proxy ballot's scoped nullifier would then need the same kind of circuit change. Today that path accepts the mock proof only on the local dev chain.
- **An anonymous civic version only after a full design and threat model**, written and reviewed before any code, covering the circuits, the nullifier rules, the edge cases above and coercion resistance.
