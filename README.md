# zk-voting

**NOT FOR PROFIT**: civic public good, not a commercial product. License: AGPL-3.0-or-later ([`LICENSE`](./LICENSE)).

A zero-knowledge, Ethereum-settled voting and polling system that anyone can self-host, fork and rebrand, the way a community runs its own Discourse.

- **Civic votes** are for decisions that matter. The voter's own device closes the ballot and proves that it is valid.
  Nobody ever opens a single ballot, not even whoever runs the site: several guardians together open only the total, and
  one Ethereum contract, shared by everybody, checks the proof that the total is right. Every site has an L2 of its own
  on that contract, and nobody has to be asked. [How it works](./docs/proposals/ROLLUP-V2.md).
- **Polls** are quick, and counted on your own server: several answers, order of choice (IRV), interim results, ERC-20 token
  polls. Their privacy is weaker than a civic vote's, and the pages say so.

**Not audited yet.** Civic votes run on a practice chain that comes with every installation. The test networks Sepolia and Hoodi
can be chosen as well. Do not hold a binding vote with it ([Known limits](#known-limits)).

## Install your own

You need a server with Docker, and a name for the site that leads to it. To try it out, your own computer is enough.

```bash
git clone https://github.com/mrabino1/zk-voting.git
cd zk-voting/voting_node
./setup.sh
```

It asks for the site's address, makes the passwords, starts everything with HTTPS, and prints a link. **Everything else is
chosen in the browser:** name, logo and colours, languages, every text, email, where civic votes are counted. Then make your first
vote under **Office**. `./update.sh` brings newer versions, and leaves all of that as it is.

- [Your own server](./voting_node/docs/self-hosting/docker-compose.md)
- [Coolify](./voting_node/docs/self-hosting/coolify.md): fork, deploy, open the site. There is nothing to type first.
- [First launch](./voting_node/docs/self-hosting/first-launch.md), step by step
- [A machine for proofs](./voting_node/docs/self-hosting/prover.md): which Linux machine a large civic vote needs
- [Fork it and stay current](./voting_node/docs/self-hosting/forking.md)

## What is in this repository

This repository is a monorepo with four parts:

| Folder | What it is | Served at |
| --- | --- | --- |
| [`voting_node/`](./voting_node) | The full application: the site (`apps/node`), the L2 operator (`l2/rollup`), the prover (`prover`, Rust), what voters' and guardians' devices run (`packages/ballot`), tools, docs, Docker Compose files. Its [README](./voting_node/README.md) is the guide for developers. | demo.zk-voting.org (Coolify base directory `/voting_node`) |
| [`site/`](./site) | Static informational landing page (HTML/CSS served by nginx). | zk-voting.org (Coolify base directory `/site`) |
| [`zk-entropy/`](./zk-entropy) | Entropy library + CLI (keyboard, mouse, `crypto.getRandomValues`, jitter; portable `zke1:` strings) and the public entropy-ceremony web app in [`zk-entropy/ceremony`](./zk-entropy/ceremony). Made for the trusted setup of the first circuits, which was retired in December 2026. A site does not need it. | ceremony.zk-voting.org (Coolify base directory `/zk-entropy`, Dockerfile `ceremony/Dockerfile`) |
| [`smart-contracts/`](./smart-contracts) | `ZkVotingRollupV2` and the first `ZkVotingRollup`, their libraries and verifiers (Foundry, vendored `forge-std`). Hand-owned: changes to contract code are made by maintainers only. | Ethereum L1 |

`circuits` at the root is a symlink to `voting_node/circuits`, so the Foundry tests in `smart-contracts/` can still read `../circuits/fixtures`.

## Build and test each part

```bash
# app
cd voting_node && npm ci && npm run build
docker compose up -d --build        # from voting_node/

# contracts (needs Foundry)
cd smart-contracts && forge test        # or: npm run test:contracts from voting_node/

# site
docker build -t zk-voting-site site

# entropy library + ceremony app
cd zk-entropy && npm test && npm run test:all
docker build -f zk-entropy/ceremony/Dockerfile -t zk-entropy-ceremony zk-entropy
```

## Guardian key ceremony scripts

[`scripts/ceremony/`](./scripts/ceremony) creates a 4096-bit RSA ceremony and backup key, encrypts the private key, and splits that passphrase into guardian shares. This private key is a ceremony and backup key. It is not wired into contracts or the application. This key is separate from the ballot encryption key. This ceremony does not produce the ballot encryption key. The L2 operator gets public/ only, never a share. Guide: [`docs/ceremony/guardian-key-ceremony.md`](./docs/ceremony/guardian-key-ceremony.md).

```bash
bash scripts/ceremony/ssss.sh selftest
bash scripts/ceremony/roundtrip.sh
```

## Contract address

One `ZkVotingRollupV2` on Ethereum serves everybody: a site registers an L2 of its own there, which takes one transaction and nobody's
permission. **It is not on Ethereum yet**, because it has not been audited. Its address will be published here, in a signed release,
and on [zk-voting.org](https://zk-voting.org). On the test networks a site puts one there itself.

| Contract | Ethereum mainnet address |
| --- | --- |
| `ZkVotingRollupV2` | **TBD** |

> **Warning:** compare an address with at least two official sources (this README on `master`, a signed release, zk-voting.org) before
> you use it. Anyone can put up a contract that looks the same.

## Known limits

Read these before you plan a real vote:

- **Nobody outside this project has checked it.** The circuits, the contracts and the site need a professional audit before anything
  binding. Until then Ethereum mainnet cannot be chosen.
- **The practice chain proves nothing to others.** It believes this server. The pages say so on every such vote.
- **Sepolia and Hoodi** have been rehearsed on a local chain with the same contracts and real proofs, not on those networks themselves.
- **Votes can be bought.** Voters can prove how they voted if they want to: they have the secret. Nothing here prevents that.
- **The registrar decides who is a person**, and enough guardians together with the operator's data could open single ballots, which still
  do not say whose they are.
- **Making the proofs takes a strong computer** for large votes: about an hour for 10,000 ballots on 4 processors and 16 GB of memory.
- **Votes on the first contract** (`ZkVotingRollup`, from before December 2026) go on until they are counted. That one has no proof for its
  batches. New votes are never made there.
- **Polls are weaker.** A poll is counted by your Node and can disclose interim results. Only sums
  are opened, with a proof, but whoever holds the key (your site, or its guardians) could open a
  single ballot. It does not say whose it is.
- **The Terms of Use are a template** with gaps (operator, governing law, contacts). Fill them in under Site admin > Terms of Use and
  have them checked by a lawyer before real voters accept them.

## Branches

- `master`: production. Coolify builds the demo from `/voting_node` and the main site from `/site`.
- `test/unstable`: the development line, on the same monorepo layout. Coolify TEST builds the app from `/voting_node`.

Community: [community.zk-voting.org](https://community.zk-voting.org). Contributing: [`CONTRIBUTING.md`](./CONTRIBUTING.md).
