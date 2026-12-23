# Rollback

**NOT FOR PROFIT** — civic public good. Not a commercial product.

A new version does not work for you? Go back to the one before.

## Your own server

```bash
cd zk-voting/voting_node
./update.sh --back
```

That takes seconds. The site runs in the version before the last update, with today's data: nothing that people have entered since is lost. The next `./update.sh` takes the newest version again.

This works for one step only. To go back further, take the source code of that time and build it:

```bash
git log --oneline -20            # which versions there are
git checkout <commit>
./update.sh --no-pull            # builds what is here, and makes a backup before
```

A version from before December 2026 has no `update.sh`. There it is `docker compose up -d --build`; take a
[backup](./backups.md) first.

Later, to go on with the newest: `git checkout master`, then `./update.sh`.

## Coolify, Dokploy and others

These platforms build a branch of your repository. Make one at the version that worked, and choose it in the resource:

```bash
git branch before <commit>
git push origin before
```

Set **Branch** to `before` and deploy. Volumes are untouched. When the problem is solved, set the branch back to `master`. In Coolify you can enter the commit instead, under **Git Source**.

## When to restore data too

A newer version only adds to the stored data, so the one before it normally runs on the same data. Put the [backup](./backups.md) from before the update back as well when:

- the notes in [Upgrading](./upgrading.md) say so;
- the older version does not start, or reports store errors in `docker compose logs node`;
- you go back across many versions, or to one from before December 2026. That one knows nothing of the second contract, on which new civic votes are.

Putting a backup back loses everything that came after it, votes included. **Do not do it while a vote is running that has taken ballots since.** What a civic vote has on Ethereum stays there in any case: only your site forgets it. If you are not sure, ask first, in the project's issues on GitHub.
