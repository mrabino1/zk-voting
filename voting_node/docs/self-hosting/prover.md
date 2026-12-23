# A machine for proofs

**NOT FOR PROFIT** — civic public good. Not a commercial product.

Every civic vote ends with a proof that Ethereum checks: every ballot came from somebody on the roll,
nobody voted twice, and the total is right. Making that proof is hard work for a computer. Everything
else that a site does is not. So a site can run on a small server, and a stronger machine makes the
proofs, at your place or rented for the days of a vote.

You need this only for civic votes on a contract that checks proofs. Polls need no proofs, and neither
does the practice chain.

## What it runs

`zkv_prover`, a Rust program (`voting_node/prover`), in a container that `voting_node/prover.sh` builds
and starts. The machine needs Linux and Docker, no Node.js, no database and no copy of your site. Its
graphics card is not used.

## Which machine

| | Smallest | For large votes |
| --- | --- | --- |
| Processor | 4 virtual processors, x86-64 with AVX2 | 16 to 32 cores with AVX-512 (AMD EPYC 9004, Ryzen 9 7950X, Intel Xeon of 2023, or later) |
| Memory | 16 GB, of which it uses about 10 | 64 GB |
| Disk | 20 GB | 20 GB |
| Network | goes out only, with HTTPS; about 0.13 MB for each ballot, so 1.3 GB for 10,000 | the same |

Measured on a cloud server with 4 virtual processors (that is 2 cores) with AVX-512 and 15 GB:

| Ballots | Time for their proofs |
| --- | --- |
| 100 | under a minute |
| 1,000 | 5 minutes |
| 10,000 | 50 minutes |
| 100,000 | 8 hours |

Without AVX-512 it takes half as long again. Larger machines have not been measured. Proofs are made
while people vote, so the work is spread over the day, and ballots are taken at once whether or not a
prover is running. Two machines prove twice as many ballots; add as many as you like. A million ballots
in 12 hours needs seven of this small size.

## Add one

1. On your site: **Site admin > Civic votes: proofs**. Give the machine a name and press *Add a machine*.
2. The page shows one line. Paste it into a terminal on that machine. It looks like this:

   ```bash
   git clone https://github.com/… zk-voting-prover && cd zk-voting-prover/voting_node && ./prover.sh https://vote.example.org CODE
   ```

3. It builds the prover for that processor, which takes 5 to 15 minutes the first time, and connects.
   The page then says what it is doing.

If the site's own server is small, switch off *This server makes proofs* on the same page.

The machine connects to the site, so it needs no address of its own, no open port and no entry in a
firewall. After a restart it goes on by itself. If it stops in the middle of a job, another machine does
that job after 45 seconds.

```bash
./prover.sh --logs    # what it is doing
./prover.sh --stop    # stop, and forget the site
```

## What it sees, and what it could do

It sees encrypted ballots and their proofs. It does not see who voted, from where, or how. It has none of
the site's keys.

It cannot change a result: every piece of work is checked by the next one, and the last proof by
Ethereum. A machine that gives wrong answers costs time, and a site that relies on it alone would wait.
So add machines that you or somebody you trust runs. *Remove* on the page shuts one out at once.

The code in the line lets a machine work for your site and do nothing else. The site keeps only its hash
and shows it once. If somebody else has seen it, remove the machine and add it anew.

## After an update of the site

Most updates do not touch the prover. If one does, the page says so for each machine, and the machine
waits. Run this on it. It gets the version that the site has, and starts anew:

```bash
./prover.sh
```

## By hand

`ZKV_PROVER_WORKERS` starts provers with commands instead, for example over SSH
(`zkv_prover worker; ssh prover-2 zkv_prover worker`). It wins over the switch on the page.
[L2](../L2.md#the-v2-rollup-zkvotingrollupv2) has the other variables.
`npm run prover:measure` in `voting_node` says what a machine can do; it needs Rust.
