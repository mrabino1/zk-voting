# Forking and staying current

**NOT FOR PROFIT** — civic public good. Not a commercial product.

Forking is the intended way to run zk-voting, the way a community runs its own Discourse: a city,
union, cooperative or school copies it, runs it on its own host, and keeps taking upstream
releases. Nobody needs our permission, our servers or a paid tier.

You need a fork of your own if a platform such as Coolify builds the site from it, or if you want to change the
code. On your own server a plain clone of this repository does as well: name, looks, texts and settings are kept with
the site and not in the code.

## What is yours and what is shared

| Yours (your fork, your host) | Shared by everyone |
| --- | --- |
| The site: pages, back office, plugins, name and looks | **`ZkVotingRollupV2`**, the one contract on an Ethereum network that checks the proof of every civic vote there |
| Your database, your voter roll, your officers | The rule that only the total of a civic vote is ever opened, by several guardians together |
| Your address (`VOTE_FQDN`), passkeys, email | The program that voters' and guardians' devices run (`packages/ballot`) |
| **Your own L2** on that contract, and the accounts that run it | The list of networks ([`networks.json`](../../packages/chain-client/networks.json)) |
| Polls, which are counted on your server only | |

Nobody has to approve your L2. On `/setup` you choose a network, send some ETH to the account that the site has
made, and press a button; the site starts its L2 by itself. The practice chain in every installation needs not
even that.

**The contracts have not been audited.** So only test networks can be chosen for now (Sepolia, Hoodi), and there is no
shared contract on them yet: the site puts one there itself. How all of it works:
[ROLLUP-V2](../../../docs/proposals/ROLLUP-V2.md).

## Keep changes where upstream does not touch them

A fork that edits core files gets merge conflicts on every release. Put your changes here instead:

| Change | Where |
| --- | --- |
| Name, tagline, logo, icon, colours, fonts, corners, menu | Site admin > Name, colours, menu |
| Any text on the pages, in ten languages | Site admin > Texts |
| Any email | Site admin > Emails |
| Pictures | Site admin > Pictures and files |
| Home page sections, custom CSS, header and footer HTML | Site admin > Landing page, and > Custom CSS & HTML, or your own `apps/node/site/landing.json`, `custom.css`, `header.html`, `footer.html`. See [Customizing](./customizing.md). |
| Pages of your own | Office > Pages (`/office/pages`) |
| The Terms of Use | Site admin > Terms of Use |
| Footer contact, links to the source, About and forum | Site admin > Who runs this site ([Site identity](./configuration.md#site-identity)). By default the footer shows no contact. |
| How the site works: languages, ways to sign in, limits, notices | Site admin > Settings |
| Something of this that should stand with the server | `.env`, or your platform's environment variables ([Configuration](./configuration.md)). A setting there wins, and Site admin shows it as fixed. For the name (`BRAND_*`) and the contact (`SITE_*`) it is the other way round: there the variable is only what applies until Site admin says otherwise. |
| Menu, colours and widgets as a file | `apps/node/site/layout.json` (`LAYOUT_FILE`) or `layout.override.mjs` (`LAYOUT_OVERRIDE_MODULE`) |
| New behaviour | A plugin (`plugins/`, managed from Site admin; see `plugins/announcement-banner` for a small example) |
| Something in the Compose file | `docker-compose.override.yml` |

Some texts cannot be changed: those that tell voters whether a count is right, and who can see their vote. They are the
same on every site.

The folder `site/` at the top of the repository is the upstream project's own website (zk-voting.org). You do not need it.
A language more, or a better translation, is worth sending upstream: `apps/node/public/locales/` for the pages,
`apps/node/src/mails/` for the emails. Every language must have the same keys; `test/i18n.test.mjs` checks that.

If you must change core code, send it upstream as a pull request so the next release carries it.

## Taking an upstream release

On GitHub: **Sync fork**. Or in a clone of your fork:

```bash
git remote add upstream https://github.com/mrabino1/zk-voting.git   # once; the project you forked from
git fetch upstream
git merge upstream/master
git push                                     # Coolify with Auto Deploy redeploys from here
```

On your own server, `./update.sh` then takes the new version out of your fork, and makes a backup before it changes over.
Without a fork that is the only step. The site brings its data up to date when it starts, so there is nothing to
do by hand. See [Upgrading](./upgrading.md) and [Rollback](./rollback.md).

Site admin says when there is a newer version in the repository that is named under *Who runs this site*. If you have put
your fork there, that is your fork: whether upstream has something new, GitHub shows on the fork's page.

## Rules that come with the code

- **AGPL-3.0-or-later.** If you run a modified site as a network service, offer its source: name your fork's address
  under Site admin > Who runs this site.
- **Not for profit.** Do not sell it, wrap it in a token, or charge voters. Running it at cost
  (hosting, gas) is the point.
- **Honest defaults stay on.** The pages say when a vote is only for practice. The contract refuses verifiers that believe
  every proof on any network but the practice chain, Sepolia and Hoodi, and the practice chain's public keys work nowhere
  else. Do not patch any of that out.
