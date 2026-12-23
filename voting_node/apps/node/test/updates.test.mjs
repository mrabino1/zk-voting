// NOT FOR PROFIT — civic public good, not a commercial product.
// Which version a site runs, and the notice that there is a newer one (src/updates.mjs).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { getConfig } from '../src/config.mjs';
import { siteOverview } from '../src/siteOverview.mjs';
import { createUpdates, githubRepo, versionOf } from '../src/updates.mjs';

const COMMIT = '7e16ee2f0c1d2b3a4958677685940312ab56cd78';
const site = (more = {}) => ({ config: { appVersion: '0.2.0', commit: COMMIT, commitDate: '2026-12-23', branch: 'main', ...more }, store: { data: { siteIdentity: { sourceUrl: 'https://github.com/elmwood/votes' } } } });
const answer = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });

describe('version and updates', () => {
  test('the version comes from the scripts, or from Coolify; nonsense is no version', () => {
    const of = (env) => versionOf(getConfig({}, env));
    assert.deepEqual({ ...of({ SITE_COMMIT: COMMIT, SITE_COMMIT_DATE: '2026-12-23' }), number: 0 }, { number: 0, commit: COMMIT, date: '2026-12-23' });
    assert.equal(of({ SOURCE_COMMIT: COMMIT }).commit, COMMIT);
    assert.equal(of({ SITE_COMMIT: 'HEAD; rm', SITE_COMMIT_DATE: 'today' }).commit, null);
    assert.equal(getConfig({}, { SITE_BRANCH: 'HEAD' }).branch, null);
    assert.equal(getConfig({}, { COOLIFY_BRANCH: 'main' }).branch, 'main');
  });

  test('it asks GitHub about the code that this site is made from, once a day', async () => {
    const asked = [];
    let clock = Date.parse('2027-01-03T10:00:00Z');
    const updates = createUpdates(site(), { fetchImpl: async (url) => (asked.push(url), answer({ ahead_by: 12 })), now: () => clock });
    assert.equal(updates.view().found, null);
    const found = await updates.check();
    assert.deepEqual([found.changes, found.url], [12, `https://github.com/elmwood/votes/compare/${COMMIT.slice(0, 12)}...main`]);
    assert.deepEqual(asked, [`https://api.github.com/repos/elmwood/votes/compare/${COMMIT}...main?per_page=1`]);
    await updates.check();
    clock += 23 * 3600_000;
    await updates.check();
    assert.equal(asked.length, 1);
    clock += 2 * 3600_000;
    await updates.check();
    assert.equal(asked.length, 2);
  });

  test('switched off, without a version, or elsewhere than on GitHub: no question', async () => {
    const never = { fetchImpl: async () => assert.fail('it asked') };
    assert.equal(await createUpdates(site({ lookForUpdates: false }), never).check(), null);
    assert.equal(await createUpdates(site({ commit: null }), never).check(), null);
    const other = site();
    other.store.data.siteIdentity.sourceUrl = 'https://git.example.org/elmwood/votes';
    assert.equal(await createUpdates(other, never).check(), null);
    for (const url of ['https://github.com/a/b/../../c', 'https://github.com.evil.example/a/b', 'http://github.com/a/b', 'https://github.com/a/..']) assert.equal(githubRepo(url), null, url);
    assert.equal(githubRepo('https://github.com/mrabino1/zk-voting.git'), 'mrabino1/zk-voting');
  });

  test('GitHub does not answer, or knows this commit not: nothing is said', async () => {
    for (const fetchImpl of [async () => answer({}, 404), async () => answer({ ahead_by: 'many' }), async () => Promise.reject(new Error('no network'))]) {
      const updates = createUpdates(site(), { fetchImpl });
      assert.ok((await updates.check()).problem);
      assert.equal(updates.view().found.changes, undefined);
    }
  });

  test('Site admin says it, with where to read what is new', async () => {
    const deps = { ...site(), networks: [] };
    deps.store = { data: { siteIdentity: deps.store.data.siteIdentity, users: [] }, listElections: () => [] };
    const lines = async (n) => {
      deps.updates = createUpdates(deps, { fetchImpl: async () => answer({ ahead_by: n }) });
      await deps.updates.check();
      return siteOverview(deps).todo.find((t) => t.id === 'update');
    };
    const newer = await lines(1);
    assert.equal(newer.ok, false);
    assert.match(newer.text, /with 1 change\. On the server: \.\/update\.sh/);
    assert.match(newer.href, /^https:\/\/github\.com\/elmwood\/votes\/compare\//);
    assert.equal((await lines(0)).ok, true);
    assert.deepEqual(siteOverview(deps).version, { number: '0.2.0', commit: COMMIT, date: '2026-12-23' });
  });
});
