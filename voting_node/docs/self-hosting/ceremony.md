# Groth16 ceremony (retired)

**NOT FOR PROFIT** — civic public good. Not a commercial product.

> **Retired in December 2026. Do not start one.** The ceremony made keys for the project's first circuits. No vote that is counted uses
> proofs made with such keys: civic votes are proved without a trusted setup, and the ballots of polls carry proofs of another kind. The
> curve of those circuits, BN254, counts as **broken** since 6 December 2026. So such proofs can be forged, however carefully the ceremony
> was held (`docs/audit/2026-12-06-bn254-advisory.md` in the repository).

The project has never held one. The pages are still in the software, so that a site with an old ceremony can read, check and finish it.
A new one is refused, also through the API (`410`, code `CEREMONY_RETIRED`). Only the project's own tests start one, with
`CEREMONY_ALLOW_NEW=1` in the environment.

The full design and threat model is `docs/ceremony-web.md` in the repository. The command-line runbook is `docs/CEREMONY.md`.

## Pages

No menu leads to them.

| URL | Who |
| --- | --- |
| `/ceremony` | Anyone: the ceremonies of this site. Invited accounts can still add to one that is open. |
| `/ceremony/<id>/transcript` | Anyone: the transcript, and the check of the whole chain of contributions in the browser |
| `/admin/ceremony` | Super admin: invite list, beacon, close, finalize, exports, audit log |

## Check an old one

The transcript page checks it in the browser, and prints the exact commands for a terminal. The core check is:

```bash
npx snarkjs@0.7.6 zkey verify circuit.r1cs phase2.ptau final.zkey
```

Every contribution hash it prints must match the transcript. Then look up `beacon.applied.blockNumber` on any Ethereum explorer and
check that its hash equals `beacon.applied.blockHash`. This shows that the transcript is complete and unchanged. It does not make the
keys safe.

## Finish an old one

1. On `/admin/ceremony`, commit the beacon: a future **Ethereum mainnet block**, at least `CEREMONY_BEACON_MIN_BLOCKS_AHEAD`
   (default 32) blocks past the current head. The node asks `CEREMONY_ETH_RPC_URL` for it; without that address none of these steps
   works.
2. Close the window before that block is reached. The node refuses afterwards.
3. Wait until the block is **finalized** (about 13 minutes after it appears), and press Finalize. The exports go to
   `CEREMONY_DIR/<id>/export`. Nothing is deployed.

## Settings

All of them are listed under [what is retired](./configuration.md#retired). `CEREMONY_ETH_RPC_URL` often contains an API key: keep it
secret. The node never logs it or shows it on a page.

The files of a ceremony are under `CEREMONY_DIR`, in the data folder. They are in the [encrypted backup](./backups.md).

## Behind a proxy with a Content-Security-Policy of its own

The pages send a strict policy: scripts of the site only, nothing inline. The worker and the bundled snarkjs also need
`'wasm-unsafe-eval'` (compiling WebAssembly, not JavaScript eval) and `blob:` workers. A proxy that adds its own policy must not be
stricter on `/ceremony-worker.js` and `/vendor/snarkjs.min.js`.
