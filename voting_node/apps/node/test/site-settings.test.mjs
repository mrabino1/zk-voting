// NOT FOR PROFIT — civic public good, not a commercial product.
// Settings that are changed in the browser: they count at once, survive a restart, give way to the
// environment, and do not move under people who are voting.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/server.mjs';
import { checkSetting, createSettings, GROUPS, SETTINGS } from '../src/settings.mjs';
import { getConfig } from '../src/config.mjs';
import { inUnits, inWords, matches } from '../public/site-settings.js';
import { settingsTable } from '../scripts/settings-guide.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

describe('the list', () => {
  test('every setting is complete, and its default is what the site does without it', () => {
    const production = { NODE_ENV: 'production', SMTP_HOST: '' };
    const config = getConfig({}, { ...production });
    for (const s of SETTINGS) {
      assert.ok(GROUPS.some((g) => g.id === s.group), s.name);
      assert.ok(s.title.length > 10 && !s.title.endsWith('.'), s.name);
      if (['seconds', 'milliseconds', 'integer'].includes(s.type)) assert.ok(s.min <= s.default && s.default <= s.max, s.name);
      if (s.name !== 'ROLL_CLOSES_BEFORE_SECONDS' && !['pollProposals'].includes(s.key) && !['origins', 'several', 'choice'].includes(s.type)) {
        assert.equal(config[s.key], s.default, s.name);
      }
    }
    const { minDelaySeconds, minDurationSeconds, maxDurationSeconds, maxActivePerProposer, maxActive, mode } = config.pollProposals;
    assert.deepEqual([minDelaySeconds, minDurationSeconds, maxDurationSeconds, maxActivePerProposer, maxActive, mode], [3600, 86400, 2592000, 3, 50, 'super_admin']);
    // Compose passes empty texts for what nobody has set. They are not zero.
    const blanks = Object.fromEntries(SETTINGS.map((s) => [s.name, '']));
    assert.deepEqual(getConfig({}, { ...production, ...blanks }).pollProposals, config.pollProposals);
  });

  test('is in the guide, as it is here', async () => {
    // To write it anew: node scripts/settings-guide.mjs
    const guide = await readFile(path.join(here, '../../../docs/self-hosting/configuration.md'), 'utf8');
    assert.ok(guide.includes(settingsTable()), 'run: node apps/node/scripts/settings-guide.mjs');
  });

  test('is passed on by every Compose file: .env fixes a setting only when the container gets it', async () => {
    for (const file of ['docker-compose.yml', 'docker-compose.coolify.yml', 'docker-compose.tailscale.yml']) {
      const compose = await readFile(path.join(here, '../../..', file), 'utf8');
      const missing = SETTINGS.map((s) => s.name).filter((name) => !compose.includes(`\n      ${name}: \${${name}:-}\n`));
      assert.deepEqual(missing, [], file);
    }
  });

  test('refuses what makes no sense, in words', () => {
    const s = (name) => SETTINGS.find((x) => x.name === name);
    assert.equal(checkSetting(s('RESULTS_MIN_VOTES'), '25'), 25);
    assert.throws(() => checkSetting(s('RESULTS_MIN_VOTES'), 1.5), /whole number/);
    assert.throws(() => checkSetting(s('TALLY_CHALLENGE_SECONDS'), 60), /between 3600 and/);
    assert.throws(() => checkSetting(s('ALLOW_REVOTE'), 'yes'), /choose yes or no/);
    assert.throws(() => checkSetting(s('POLL_PROPOSERS'), 'everybody'), /choose one/);
    assert.equal(checkSetting(s('POLL_PROPOSAL_THRESHOLD'), ' 0.50 % '), '0.5%');
    assert.equal(checkSetting(s('POLL_PROPOSAL_THRESHOLD'), '1000'), '1000');
    for (const bad of ['0%', '101%', '-1', 'some']) assert.throws(() => checkSetting(s('POLL_PROPOSAL_THRESHOLD'), bad), /share such as/);
    assert.deepEqual(checkSetting(s('FRAME_ANCESTORS'), 'https://a.example\nhttps://a.example/ https://b.example'), ['https://a.example', 'https://b.example']);
    for (const bad of ['http://a.example', 'https://a.example/page', "https://a.example;script-src *", 'a.example', '*']) assert.throws(() => checkSetting(s('FRAME_ANCESTORS'), bad), /not an address/, bad);
  });

  test('on the page: units, words, search', () => {
    assert.deepEqual(inUnits('seconds', 5400), { count: 90, unit: [60, 'minutes'] });
    assert.deepEqual(inUnits('seconds', 0), { count: 0, unit: [60, 'minutes'] });
    const s = SETTINGS.find((x) => x.name === 'TALLY_CHALLENGE_SECONDS');
    assert.equal(inWords(s, 86400), '1 day');
    assert.ok(matches(s, 'objections poll') && matches(s, 'TALLY challenge') && !matches(s, 'token holder'));
  });
});

describe('in the site', () => {
  let dir;
  let running;
  const start = async () => {
    const created = await createApp({ dataDir: dir, allowDevLogin: true, adminHandle: 'admin', quiet: true, port: 0 });
    const server = await new Promise((resolve) => {
      const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    return { created, server, base: `http://127.0.0.1:${server.address().port}` };
  };
  const stop = async () => {
    running.server.closeAllConnections();
    await new Promise((r) => running.server.close(r));
    running.created.writer?.release();
  };
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'zkv-settings-'));
    running = await start();
  });
  after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  const person = async (handle) => {
    const { base } = running;
    const res = await fetch(`${base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle }) });
    assert.equal(res.status, 200, await res.clone().text());
    const cookie = res.headers.getSetCookie()[0].split(';')[0];
    const { csrfToken } = await (await fetch(`${base}/api/site-admin/me`, { headers: { cookie } })).json();
    return async (method, url, body, token = csrfToken) => {
      const answer = await fetch(base + url, { method, headers: { cookie, 'content-type': 'application/json', ...(token ? { 'x-csrf-token': token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: answer.status, json: await answer.json() };
    };
  };
  const at = (name) => `/api/site-admin/settings/${name}`;

  test('who may, and how: signed in, the right role, and from this site\u2019s own page', async () => {
    assert.equal((await fetch(`${running.base}/api/site-admin/settings`)).status, 401);
    const alice = await person('alice');
    assert.equal((await alice('GET', '/api/site-admin/settings')).status, 403);
    const admin = await person('admin');
    assert.equal((await admin('PUT', at('RESULTS_MIN_VOTES'), { value: 5 }, null)).status, 403, 'no CSRF token');
    assert.equal((await admin('PUT', at('DATABASE_URL'), { value: 'x' })).status, 404);
    assert.equal((await admin('GET', '/api/site-admin/settings')).json.settings.length, SETTINGS.length);
  });

  test('a change counts at once, is in the audit log, and is there after a restart', async () => {
    let admin = await person('admin');
    const saved = await admin('PUT', at('RESULTS_MIN_VOTES'), { value: 7 });
    assert.equal(saved.status, 200, saved.json.error);
    assert.deepEqual([saved.json.setting.value, saved.json.setting.changed, saved.json.setting.savedBy], [7, true, 'admin']);
    assert.equal(running.created.config.resultsMinVotes, 7);
    assert.equal(running.created.store.resultsMinVotes, 7, 'also where the store keeps a copy');
    await admin('PUT', at('POLL_PROPOSERS'), { value: 'both' });
    assert.equal(running.created.config.pollProposals.mode, 'both');
    await admin('PUT', at('FRAME_ANCESTORS'), { value: 'https://www.example.org' });
    const page = await fetch(`${running.base}/`);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors[^;]*https:\/\/www\.example\.org/);
    const log = (await admin('GET', '/api/site-admin/audit?limit=10')).json;
    assert.match(JSON.stringify(log), /RESULTS_MIN_VOTES/);

    await stop();
    running = await start();
    assert.equal(running.created.config.resultsMinVotes, 7);
    assert.equal(running.created.store.resultsMinVotes, 7);
    assert.equal(running.created.config.pollProposals.mode, 'both');

    admin = await person('admin');
    const back = await admin('DELETE', at('RESULTS_MIN_VOTES'));
    assert.deepEqual([back.json.setting.value, back.json.setting.changed], [100, false]);
    assert.equal('RESULTS_MIN_VOTES' in running.created.store.data.settings, false, 'so a new default of an update counts');
  });

  test('not while people vote', async () => {
    const admin = await person('admin');
    const { store, config } = running.created;
    const now = config.nowFn();
    store.data.elections.push({ id: 'p1', title: 'Park or parking', electionType: 0, startTime: now - 10, cutoffTime: now + 1000 });
    const refused = await admin('PUT', at('DISCLOSURE_DELAY_SECONDS'), { value: 0 });
    assert.equal(refused.status, 409);
    assert.match(refused.json.error, /while people vote \(Park or parking\)/);
    assert.equal((await admin('PUT', at('POLL_MAX_OPTIONS'), { value: 10 })).status, 200, 'others can');
    store.data.elections.at(-1).cutoffTime = now - 1;
    assert.equal((await admin('PUT', at('DISCLOSURE_DELAY_SECONDS'), { value: 0 })).status, 200);
    store.data.elections.pop();
  });

  test('those that open the site to others: the super admin alone, just signed in', async () => {
    const { store } = running.created;
    const admin = await person('admin');
    for (const session of Object.values(store.data.sessions || {})) if (session) session.authenticatedAt = Date.now() - 3_600_000;
    const old = await admin('PUT', at('CORS_ALLOWED_ORIGINS'), { value: 'https://app.example.org' });
    if (old.status !== 200) assert.equal(old.json.code, 'REAUTH_REQUIRED');
    const fresh = await person('admin');
    assert.equal((await fresh('PUT', at('CORS_ALLOWED_ORIGINS'), { value: 'https://app.example.org' })).status, 200);
    const res = await fetch(`${running.base}/api/config`, { headers: { origin: 'https://app.example.org' } });
    assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
    const helper = store.getUserByHandle('bob') || store.getUserByHandle('alice');
    const role = helper.role;
    helper.role = 'platform_admin';
    const second = await person(helper.handle);
    assert.equal((await second('PUT', at('CORS_ALLOWED_ORIGINS'), { value: '' })).status, 403);
    assert.equal((await second('PUT', at('POLL_MAX_OPTIONS'), { value: 11 })).status, 200);
    helper.role = role;
  });
});

describe('with an environment', () => {
  const store = (saved = {}) => ({ data: { settings: saved, runtime: {} }, listElections: () => [], listPolls: () => [], persist: async () => {} });

  test('what it says is fixed; what only repeats the default is not', async () => {
    const env = { RESULTS_MIN_VOTES: '250', DISCLOSURE_INTERVAL_SECONDS: '3600', POLL_AUTO_TALLY: 'off', FEEDBACK_MIN_SUBMIT_MS: '3000' };
    const config = getConfig({}, env);
    const settings = createSettings({ config, env });
    settings.attach(store({ RESULTS_MIN_VOTES: { value: 5 }, DISCLOSURE_INTERVAL_SECONDS: { value: 7200 } }));
    assert.equal(config.resultsMinVotes, 250);
    assert.equal(config.disclosureIntervalSeconds, 7200);
    assert.deepEqual([settings.view('RESULTS_MIN_VOTES').fixed, settings.view('RESULTS_MIN_VOTES').value], [true, 250]);
    assert.deepEqual([settings.view('POLL_AUTO_TALLY').fixed, settings.view('POLL_AUTO_TALLY').value], [true, false]);
    assert.equal(settings.view('DISCLOSURE_INTERVAL_SECONDS').fixed, false);
    await assert.rejects(settings.save('RESULTS_MIN_VOTES', 5), (err) => err.extra.code === 'SETTING_FIXED_BY_ENV');
  });

  test('a value that the super admin API saved before moves here', () => {
    const config = getConfig({}, {});
    const settings = createSettings({ config, env: {} });
    const old = store();
    old.data.runtime = { feedbackRateWindowSeconds: 7200, logLevel: 'warn' };
    settings.attach(old);
    assert.equal(config.feedbackRateWindowSeconds, 7200);
    assert.deepEqual(old.data.runtime, { logLevel: 'warn' });
    assert.equal(settings.view('FEEDBACK_RATE_WINDOW_SECONDS').changed, true);
  });
});
