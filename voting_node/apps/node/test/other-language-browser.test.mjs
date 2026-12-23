// NOT FOR PROFIT — civic public good, not a commercial product.
// A site in another language has no English left on it. Every page for visitors, voters and the
// office is opened here in Korean, with votes and polls in all their states, whose titles and
// answers are Korean too. Latin letters that are still there have been forgotten in a page, or
// come from the server in English.
// Requires Chrome (google-chrome or CHROME_PATH). Headless; no display.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { launchChrome } from './browser-person.mjs';
import { login, startPollNode } from './poll-fixture.mjs';

/** Names and signs that are the same everywhere, and what says where Site admin has something. */
const SAME = new Set(
  ('Ethereum AGPL later PDF PIN SHA QR FAQ API ETH ERC JSON EIP IRV UTC GitHub Discourse MetaMask Rabby Frame Ledger Trezor Keystone Safe WalletConnect ' +
    'Voting voting org https www com passkey Site admin Civic votes zero knowledge ElGamal BEGIN END RECEIPT VOTE TOK MKR gas CAC PIV Chrome Safari Firefox Edge demo VOTING TEST Web Reply tools auditor').split(' '),
);
const LANGUAGES = /^(English|Español|Tagalog|Filipino|Tiếng|Việt|Français|Português|Kreyòl)$/;

let fx;
let browser;
const cookies = {};
const paths = [];

async function vote(jar, title, more = {}) {
  const { t } = fx.clock;
  const made = await fx.api('POST', '/api/elections', {
    jar,
    body: {
      title,
      startTime: t - 7200,
      cutoffTime: t + 7200,
      maxParticipants: 0,
      jurisdictionId: 'demo',
      electionType: 'poll',
      questions: [{ type: 'SINGLE_CHOICE', prompt: '어디에 지을까요?', options: [{ id: 'a', label: '북쪽' }, { id: 'b', label: '남쪽' }] }],
      ...more,
    },
  });
  assert.equal(made.status, 201, made.text);
  return fx.store.getElection(made.json.election.id);
}

/** As it is after the end. */
const over = (election, tally = null) => Object.assign(election, { startTime: fx.clock.t - 7200, cutoffTime: fx.clock.t - 3600, acceptedBallots: 7, tally: tally && { postedAt: new Date(fx.clock.t * 1000).toISOString(), ...tally } });

async function poll(jar, title, state, more = {}) {
  const { t } = fx.clock;
  const made = await fx.api('POST', '/api/polls', { jar, body: { title, pollType: 'plurality', options: [{ id: 'a', label: '찬성' }, { id: 'b', label: '반대' }], startTime: t + 60, cutoffTime: t + 600 } });
  assert.equal(made.status, 201, made.text);
  const row = fx.store.getPoll(made.json.poll.id);
  Object.assign(row, { state: 'SCHEDULED', ...more });
  if (state === 'OPEN') Object.assign(row, { startTime: t - 60 });
  if (state === 'CLOSED') Object.assign(row, { startTime: t - 600, cutoffTime: t - 60 });
  if (state === 'TALLIED') Object.assign(row, { state, startTime: t - 600, cutoffTime: t - 60, talliedAt: t });
  if (state === 'CANCELLED') Object.assign(row, { state, cancelled: { reason: '날짜가 틀렸습니다', at: new Date(t * 1000).toISOString() } });
  return row;
}

before(async () => {
  fx = await startPollNode();
  // Everything after the first ballot of these tests is weeks ago for the site, as for the browser.
  fx.clock.t = Math.floor(Date.now() / 1000);
  const admin = await login(fx.api, 'admin');
  const voter = await login(fx.api, 'v1', 'voter');
  for (const [who, { jar }] of Object.entries({ admin, voter })) cookies[who] = Object.entries(jar).map(([name, value]) => ({ name, value: decodeURIComponent(value), url: fx.base, httpOnly: true }));

  const ranked = { ballotMethod: 'ranked_choice', questions: [{ type: 'RANKED_CHOICE', prompt: '순서를 정해 주세요', options: [{ id: 'a', label: '가' }, { id: 'b', label: '나' }, { id: 'c', label: '다' }] }] };
  const votes = {
    soon: Object.assign(await vote(admin.jar, '곧 시작'), { startTime: fx.clock.t + 3600 }),
    open: await vote(admin.jar, '진행 중'),
    ranked: await vote(admin.jar, '순위', ranked),
    sealed: await vote(admin.jar, '비밀', { electionType: 'vote' }),
    closed: over(await vote(admin.jar, '끝남')),
    won: over(await vote(admin.jar, '승리'), { counts: [5, 2] }),
    tie: over(await vote(admin.jar, '동점'), { counts: [3, 3] }),
    nobody: over(await vote(admin.jar, '없음'), { counts: [0, 0] }),
    irv: over(await vote(admin.jar, '순위 결과', ranked), {
      counts: [3, 2, 2],
      questions: [{ id: 'q1', tallyMethod: 'irv', ballotMethod: 'ranked_choice', winner: 'b', tieBroken: true, rounds: [{ round: 1, counts: { a: 3, b: 2, c: 2 }, continuing: 7, exhausted: 0, eliminated: 'c' }, { round: 2, counts: { a: 3, b: 4 }, continuing: 7, exhausted: 0, eliminated: null }] }],
    }),
    cancelled: Object.assign(await vote(admin.jar, '취소'), { cancelled: { reason: '날짜가 틀렸습니다', at: new Date().toISOString() } }),
  };
  for (const e of Object.values(votes)) paths.push([`/elections/${e.id}/results`], [`/outcomes/${e.id}`], [`/vote/${e.id}`, 'voter'], [`/elections/${e.id}/info`], [`/office/votes/${e.id}`, 'admin']);
  paths.push([`/office/votes/${votes.soon.id}/edit`, 'admin']);

  const polls = {
    soon: await poll(admin.jar, '예정', 'SCHEDULED'),
    open: await poll(admin.jar, '진행', 'OPEN'),
    closed: await poll(admin.jar, '마감', 'CLOSED'),
    cancelled: await poll(admin.jar, '취소됨', 'CANCELLED'),
  };
  const counted = { WINNER: ['8', '3'], TIE: ['5', '5'], NO_MAJORITY: ['4', '3'], QUORUM_NOT_MET: ['1', '0'], THRESHOLD_NOT_MET: ['2', '1'], NO_BALLOTS: ['0', '0'] };
  for (const [outcome, [a, b]] of Object.entries(counted)) {
    const row = (polls[outcome] = await poll(admin.jar, '집계', 'TALLIED'));
    const sum = String(Number(a) + Number(b));
    (fx.store.data.pollResults ||= []).push({ pollId: row.id, outcome, flags: outcome === 'WINNER' ? [] : [outcome], winner: outcome === 'WINNER' ? 'a' : null, leader: 'a', counts: { a, b, abstain: '0' }, participation: sum, turnoutBps: 4200, weighting: 'gross', decisionRule: 'simple_majority', resultHash: `0x${'ab'.repeat(32)}` });
  }
  for (const p of Object.values(polls)) paths.push([`/polls/${p.id}`], [`/polls/${p.id}/vote`], [`/polls/${p.id}/results`]);

  for (const p of ['/', '/public', '/about', '/faq', '/signin', '/register', '/feedback', '/receipt', '/elections', '/outcomes', '/outcomes/verify', '/polls', '/delegates', '/nothing-here']) paths.push([p]);
  for (const p of ['/', '/me', '/profile', '/register', '/signin', '/verify', '/elections']) paths.push([p, 'voter']);
  for (const p of ['/me', '/office', '/office/new']) paths.push([p, 'admin']);
  browser = await launchChrome();
});

after(async () => {
  await browser?.close();
  await fx?.stop();
});

/** Visible words and labels of a page, one entry for each. */
const read = () => {
  const seen = (el) => el.checkVisibility?.({ checkVisibilityCSS: true }) !== false;
  const out = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const el = n.parentElement;
    if (!el || el.closest('script, style, noscript, template, code, .hex, .hp-field, [lang="en"]') || !n.data.trim() || !seen(el)) continue;
    out.push(n.data.trim());
  }
  for (const el of document.body.querySelectorAll('[placeholder], [title], [aria-label], img[alt]')) {
    if (el.closest('[lang="en"]') || !seen(el)) continue;
    for (const name of ['placeholder', 'title', 'aria-label', 'alt']) if (el.getAttribute(name)) out.push(el.getAttribute(name));
  }
  return out;
};

const forgotten = (text) =>
  (text.replace(/\S+@\S+|https?:\/\/\S+|(^|\s)\/[\w./:#?=-]*|0x[0-9a-fA-F…]+|[\w-]+\.(com|org|example)\b|\b[0-9a-f]{8}(-[0-9a-f-]{27})?\b/g, ' ').match(/[A-Za-zÀ-ỹ]{3,}/g) || []).filter((w) => !SAME.has(w) && !LANGUAGES.test(w));

describe('a site in Korean', () => {
  test('has no English left on its pages', { timeout: 300_000 }, async () => {
    const found = [];
    await Promise.all(
      [undefined, 'voter', 'admin'].map(async (who) => {
        const context = await browser.createBrowserContext();
        const left = paths.filter((p) => p[1] === who).map((p) => p[0]);
        const visitor = async () => {
          const page = await context.newPage();
          await page.evaluateOnNewDocument(() => localStorage.setItem('zk_voting_lang', 'ko'));
          if (who) await page.setCookie(...cookies[who]);
          for (let path = left.shift(); path; path = left.shift()) {
            await page.goto(fx.base + path, { waitUntil: 'networkidle0', timeout: 30_000 });
            await page.waitForFunction(() => (document.querySelector('#main')?.innerText || '').length > 10, { timeout: 15_000 });
            for (const text of new Set(await page.evaluate(read))) {
              if (forgotten(text).length) found.push(`${path} (${who || 'visitor'}): ${text.slice(0, 160)}`);
            }
          }
        };
        await Promise.all([visitor(), visitor(), visitor()]);
        await context.close();
      }),
    );
    assert.deepEqual(found, []);
  });
});
