# First launch

**NOT FOR PROFIT** — civic public good. Not a commercial product.

After the installation ([your own server](./docker-compose.md) or [Coolify](./coolify.md)) you open one link,
and six steps later you can hold a vote. Every step can wait, and every choice can be changed later in
**Site admin**.

## The steps of /setup

1. **You.** Make a passkey and accept the Terms of Use. You are the site's super admin now, and this step is
   closed for good. It asks for a setup code, unless it is in the link already: `SETUP_TOKEN` in
   `voting_node/.env`, or `SERVICE_PASSWORD_SETUP` in Coolify. If neither is set, the site makes one up and
   writes it into its log (`docker compose logs node`).
2. **Your site.** Name, logo, main colour, first language, and an address for questions.
3. **Email.** A mail service of your own (SMTP), or Amazon SES. Send yourself a test before you save. Without
   email the site works, but nobody gets codes, receipts or notices.
4. **Civic votes.** Where they are counted:
   - *Polls only:* no civic votes.
   - *Practice chain:* everything works as in real life, on a private chain inside your installation. Free, and
     made for trying things out. It decides nothing.
   - *A public Ethereum network:* your site gets an L2 of its own there. Paste the address of an Ethereum
     server, send some ETH to the account that the page shows, and press the button; the rest takes a few
     minutes. For now these are the test networks Sepolia and Hoodi. **The contracts have not been audited, so
     Ethereum itself cannot be chosen yet.**
5. **Token polls.** Only for communities that vote with an ERC-20 token.
6. **Ready.** What is still to do before others can use the site. The button *Finish, and make the first vote*
   leads on.

As soon as email works, signing in takes a code from an email as well. Add an address to your own
account first.

## The first vote

**Office > New vote** (`/office/new`) asks what you want to ask, and when. Then the page of the vote always says
what comes next: invite guardians, admit people, wait. For a civic vote you need two guardians and at least five
voters. Guardians get a link by email or from you, and need nothing but a browser. For a rehearsal, play
them yourself in private windows.

Polls close their roll and are counted by themselves.

## Before you open the site to people

The first page of Site admin has a list of what is missing. Most often:

- **A second super admin**, or a second passkey for yourself. If your only passkey is lost, nobody can run the
  site.
- **Your own Terms of Use.** The site comes with a template that has gaps to fill in.
- **An address.** Without one, the site can be used on its own computer only: run `./setup.sh` again.
- **Who makes the proofs.** On a contract that checks proofs, this server or
  [another machine](./prover.md) has to.

## Where the choices are kept

Settings, texts, pictures and looks are in the database. What the voting service needs as well is on the volume
`install`: the network, the keys of the site's Ethereum accounts, the mail password. Both belong into your
[backup](./backups.md).

A variable in the environment always wins over what is chosen in the browser, and the browser then shows it as
fixed. You need none. The [configuration reference](./configuration.md) has them all.

## If something does not work

- *The page says that passkeys do not work here:* they need `https`, or `localhost` on the same computer.
- *Nobody can become administrator any more:* that step closes with the first one. Sign in instead.
- *The site does not answer:* `docker compose logs node`, and [Health checks](./health-checks.md).
