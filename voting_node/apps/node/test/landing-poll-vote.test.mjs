// NOT FOR PROFIT — civic public good, not a commercial product.
// Poll vs Vote section on the public landing page: structure, accessible
// name, and the same ten locales as the Node UI.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { SUPPORTED_LOCALES } from '../public/i18n.js';
import { DEFAULT_BRAND_NAME, brandName } from '../../../../site/public/brand.js';
import {
  HTML_LANG,
  LOCALE_CODES,
  catalogs,
  flattenKeys,
  flowLaneTransform,
  lookup,
  safeHtml,
  sectionDirection,
  translate,
  translateMarkup,
} from '../../../../site/public/i18n.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const siteDir = join(root, 'site/public');
const pagePath = join(siteDir, 'index.html');
const cssPath = join(siteDir, 'styles.css');

const BANNED = new RegExp("zk" + "-?" + "vote" + "|" + "zk" + "voting" + "|" + "re" + "public" + "|" + "\\bcertified\\b", "i");

/** Names, and words that several languages write as English does. */
const SAME_WORD = /^(?:Ethereum(?: L1)?|Total|Contact|Votes?)$/;
/** Filipino has taken these over as they are, and the product says them so too. */
const FILIPINO_TOO = /^(?:Polls?|[Bb]atch|Operator|Home|Source code|Email)$/;

function pageHtml() {
  return readFileSync(pagePath, 'utf8');
}

function regionOf(html) {
  const start = html.indexOf('id="poll-vs-vote"');
  const end = html.indexOf('<ol class="steps"');
  assert.ok(start > 0 && end > start, 'poll vs vote region sits above the steps');
  return html.slice(start, end);
}

function accessibleName(html) {
  const open = html.match(/<svg\b[^>]*\bid="ballot-flow"[^>]*>/);
  assert.ok(open, 'flow svg');
  assert.match(open[0], /\brole="img"/);
  assert.match(open[0], /\baria-labelledby="flow-title flow-desc"/);
  const parts = ['flow-title', 'flow-desc'].map((id) => {
    const re = new RegExp(`<([a-zA-Z0-9:-]+)\\b[^>]*\\bid="${id}"[^>]*>([^<]*)</\\1>`);
    const found = html.match(re);
    assert.ok(found, `accessible name part #${id}`);
    return found[2].trim();
  });
  return parts.join(' ').replace(/\s+/g, ' ');
}

test('renders the poll vs vote section, both columns, and the named flow graphic', () => {
  const html = translateMarkup(pageHtml(), 'en');
  const region = regionOf(html);
  assert.match(region, /id="poll-vs-vote"/);
  assert.match(region, /id="poll-column"/);
  assert.match(region, /id="vote-column"/);
  assert.match(region, /class="ballot-compare"/);
  assert.ok(region.indexOf('id="poll-column"') < region.indexOf('id="vote-column"'));
  const name = accessibleName(region);
  assert.match(name, /The way of a ballot in a civic vote/);
  assert.match(name, /the guardians, who each open a part/);
  assert.doesNotMatch(name, /certified/i);
  assert.doesNotMatch(region, BANNED);
  assert.match(region, /several guardians open the total together, and nothing else/);
  assert.match(region, /100 voters have cast their first ballot/);
  assert.doesNotMatch(region, /100 first ballots/);
  assert.match(region, /30-minute delay/);
  assert.match(region, /30 minutes delayed/);
  assert.match(region, /fewer than 10 ballots/);
  assert.match(region, /at least 10/);
  assert.match(region, /In a civic vote it is final\. A poll can allow voting again/);
  assert.match(region, /With too few ballots the total stays closed for good/);
  assert.match(region, /Published hourly blocks never change/);
  assert.doesNotMatch(region, /almost-live/);
  assert.doesNotMatch(region, /Results freeze/);
  assert.doesNotMatch(region, /data-i18n="pollVote\.vote\.turnout"/);
  assert.match(region, /data-i18n="pollVote\.both\.turnout"/);
});

test('Spanish render keeps both columns and translates the accessible name', () => {
  const html = translateMarkup(pageHtml(), 'es');
  const region = regionOf(html);
  const poll = region.split('id="vote-column"')[0];
  const vote = region.split('id="vote-column"')[1];
  assert.match(poll, />Encuesta</);
  assert.match(vote, />Votación</);
  const name = accessibleName(region);
  assert.equal(name, `${lookup(catalogs().es, 'pollVote.flow.name')} ${lookup(catalogs().es, 'pollVote.flow.desc')}`);
  assert.doesNotMatch(name, /The way of a ballot/);
  assert.match(html, /data-brand><span class="brand-zk">ZK<\/span><span class="brand-rest">-Voting<\/span>/);
});

test('display name is filled from the branding helper', () => {
  assert.equal(brandName(), DEFAULT_BRAND_NAME);
  const html = pageHtml();
  assert.match(html, /<span class="wordmark" title="ZK-Voting"><span data-brand>/);
  assert.match(html, /<meta name="brand-name" content="ZK-Voting">/);
  const branded = translateMarkup(html, 'en', 'Civic Desk');
  assert.match(branded, /data-brand>[^<]*(?:<span[^>]*>)?Civic Desk/);
  assert.match(branded, /aria-label="Civic Desk on GitHub"/);
  assert.match(branded, /<title[^>]*>Civic Desk: private ballots/);
  assert.doesNotMatch(regionOf(branded), /ZK-Voting/);
  assert.doesNotMatch(html, /ZK Voting/);
  assert.match(html, /ZK-Voting/);
});

test('poll vs vote copy covers the same keys in all 10 locales', () => {
  assert.deepEqual([...LOCALE_CODES], [...SUPPORTED_LOCALES]);
  assert.equal(LOCALE_CODES.length, 10);
  assert.equal(HTML_LANG.ar, 'ar');
  assert.equal(HTML_LANG.zh, 'zh-Hans');
  assert.equal(HTML_LANG.pt, 'pt-BR');
  assert.equal(sectionDirection('ar'), 'rtl');
  assert.equal(sectionDirection('en'), 'ltr');
  assert.equal(sectionDirection('he'), 'ltr');

  const dicts = catalogs();
  const enKeys = flattenKeys(dicts.en).sort();
  assert.ok(enKeys.length >= 170);
  const html = pageHtml();
  const used = [];
  for (const attr of ['data-i18n', 'data-i18n-html', 'data-i18n-content', 'data-i18n-aria-label', 'data-i18n-alt']) {
    used.push(...[...html.matchAll(new RegExp(`${attr}="([^"]+)"`, 'g'))].map((m) => m[1]));
  }
  assert.ok(used.length >= 160);
  for (const key of used) {
    assert.equal(typeof lookup(dicts.en, key), 'string', `missing ${key}`);
  }
  const usedSet = new Set(used);
  for (const key of enKeys) {
    if (key.startsWith('lang.') && key !== 'lang.label') continue;
    assert.ok(usedSet.has(key), `landing page does not use ${key}`);
  }
  assert.equal(lookup(dicts.en, 'pollVote.vote.turnout'), undefined);
  assert.match(lookup(dicts.en, 'pollVote.poll.freeze'), /Published hourly blocks never change/);
  assert.match(lookup(dicts.en, 'pollVote.poll.merge'), /at least 10/);
  assert.match(html, /once 100 voters have cast their first ballot, or the scheduled end arrives, whichever comes first/);
  assert.match(html, /Counts stay hidden until 100 voters have cast their first ballot or the scheduled end arrives, whichever comes first/);
  assert.doesNotMatch(html, /or the poll ends/);
  assert.doesNotMatch(html, /100 first ballots/);
  assert.doesNotMatch(lookup(dicts.en, 'hero.lead'), /100 first ballots/);
  assert.doesNotMatch(lookup(dicts.en, 'how.s4body'), /100 first ballots/);
  assert.doesNotMatch(lookup(dicts.en, 'pollVote.poll.gate'), /100 first ballots/);
  assert.match(html, /data-i18n="nav\.pollVsVote"/);
  assert.equal(lookup(dicts.en, 'nav.pollVsVote'), 'Poll vs Vote');
  assert.doesNotMatch(html, /class="ballot-visual" dir="ltr"/);
  assert.match(html, /id="flow-poll-lane"/);
  assert.match(html, /id="flow-vote-lane"/);
  assert.deepEqual(flowLaneTransform('rtl'), { poll: 'translate(236 0)', vote: 'translate(-236 0)' });
  assert.deepEqual(flowLaneTransform('ltr'), { poll: '', vote: '' });
  assert.equal(safeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(safeHtml('A <span class="accent">b</span><br>c'), 'A <span class="accent">b</span><br>c');
  assert.match(translate('es', 'meta.title', 'Civic Desk'), /Civic Desk/);
  assert.match(translate('ar', 'hero.title'), /[\u0600-\u06FF]/);

  for (const code of LOCALE_CODES) {
    const keys = flattenKeys(dicts[code]).sort();
    assert.deepEqual(keys, enKeys, `${code} key set`);
    for (const key of enKeys) {
      const value = lookup(dicts[code], key);
      assert.equal(typeof value, 'string');
      assert.ok(value.trim().length > 0, `${code} ${key} empty`);
      assert.doesNotMatch(value, BANNED, `${code} ${key}`);
      assert.doesNotMatch(value, /https?:\/\/|@[a-z0-9.-]+\.[a-z]{2,}/i, `${code} ${key}`);
      if (code === 'en') continue;
      if (key.startsWith('lang.') && key !== 'lang.label') continue;
      if (SAME_WORD.test(value) || (code === 'fil' && FILIPINO_TOO.test(value))) continue;
      assert.notEqual(value, lookup(dicts.en, key), `${code} ${key} is an English copy`);
    }
  }

  assert.match(lookup(dicts.ar, 'pollVote.poll.name'), /[\u0600-\u06FF]/);
  assert.match(lookup(dicts.zh, 'pollVote.poll.name'), /[\u4e00-\u9fff]/);
  assert.match(lookup(dicts.ko, 'pollVote.poll.name'), /[\uac00-\ud7af]/);
  assert.match(lookup(dicts.hi, 'pollVote.poll.name'), /[\u0900-\u097F]/);
});

const TURNOUT_GATE = {
  en: { turnout: /\bturnout\b/i, gate: /\b(?:first 100 ballots|100 first ballots)\b/i, tied: /100 voters have cast their first ballot/i },
  es: { turnout: /participaci[oó]n/i, gate: /primeras 100 boletas/i, tied: /primera boleta/i },
  fr: { turnout: /participation/i, gate: /100 premiers bulletins/i, tied: /leur premier bulletin/i },
  pt: { turnout: /comparecimento/i, gate: /primeiras 100 c[eé]dulas/i, tied: /primeira cédula/i },
  zh: { turnout: /投票率/, gate: /最先的 100/, tied: /100 位投票人投出第一张选票/ },
  ar: { turnout: /نسبة المشاركة/, gate: /أول 100/, tied: /بأوراقهم الأولى/ },
  ko: { turnout: /투표율/, gate: /처음 100장/, tied: /첫 투표용지/ },
  hi: { turnout: /मतदान प्रतिशत/, gate: /पहले 100 मत/, tied: /पहला मतपत्र/ },
  vi: { turnout: /Tỷ lệ tham gia/, gate: /100 phiếu đầu/i, tied: /lá phiếu đầu tiên/ },
  fil: { turnout: /\bturnout\b/i, gate: /unang 100 balota/i, tied: /unang balota/i },
};

function sentencesOf(value) {
  return value.split(/[.!?。！？।۔]+/).map((part) => part.trim()).filter(Boolean);
}

/** What the website said of the design before the second contract, in each language. */
const OLD_DESIGN = {
  en: /mock verifier|challenge window|supplementary batch|Shamir|summing ciphertexts|hash\(L2 ID/i,
  es: /verificador simulado|ventana de (?:impugnación|disputa)|lote (?:suplementario|complementario)|Shamir/i,
  fr: /vérificateur fictif|fenêtre de contestation|lot (?:supplémentaire|complémentaire)|Shamir/i,
  pt: /verificador simulado|janela de contestação|lote (?:suplementar|complementar)|Shamir/i,
  zh: /模拟验证器|补充批次|Shamir/i,
  ar: /المُحقق الوهمي|الدفعة التكميلية|Shamir|شامير/i,
  ko: /모의 검증기|보충 배치|Shamir|샤미르/i,
  hi: /नकली सत्यापक|पूरक बैच|Shamir|शमीर/i,
  vi: /xác minh giả|lô bổ sung|Shamir/i,
  fil: /kunwang tagapagpatunay|karagdagang batch|Shamir/i,
};

test('the website says what the software does, and what it does not', () => {
  const html = pageHtml();
  const dicts = catalogs();
  const en = (key) => lookup(dicts.en, key);
  // The limits, in plain words.
  assert.match(en('host.statusBody'), /nobody outside the project has audited it yet/);
  assert.match(en('host.statusBody'), /Don't use it for a binding election today\./);
  assert.match(en('why.coerceBody'), /No software can protect somebody who is watched while they vote\./);
  for (const key of ['why.oneBody', 'how.s3body', 'pollVote.both.revote']) assert.match(en(key), /and it is final|it is final\./, key);
  assert.equal(en('hero.title'), 'Ballots designed so nobody can read them.');
  for (const banned of [/Nobody's choice is ever published/, /can't show how you voted/, /Turnout is public every hour/, /or the poll ends/]) assert.doesNotMatch(html, banned);
  assert.doesNotMatch(html.replace(/ data-i18n(?:-\w+)*="[^"]*"/g, ''), OLD_DESIGN.en);
  for (const code of LOCALE_CODES) {
    const rules = TURNOUT_GATE[code];
    for (const key of flattenKeys(dicts[code])) {
      const value = lookup(dicts[code], key);
      assert.doesNotMatch(value, OLD_DESIGN[code], `${code} ${key} describes the old design`);
      for (const sentence of sentencesOf(value)) {
        assert.doesNotMatch(sentence, rules.gate, `${code} ${key} counts the first 100 ballots: ${sentence}`);
        assert.ok(!(rules.turnout.test(sentence) && rules.tied.test(sentence)), `${code} ${key} ties turnout to the gate: ${sentence}`);
      }
    }
  }
});

test('comparison stacks on a narrow screen and motion can be reduced', () => {
  const css = readFileSync(cssPath, 'utf8');
  assert.match(css, /\.ballot-compare\{[^}]*grid-template-columns:1fr 1fr/);
  assert.match(css, /@media \(max-width:960px\)\{\s*\.ballot-compare\{grid-template-columns:1fr\}/);
  assert.match(css, /@media \(max-width:640px\)\{[^}]*\.both-grid\{grid-template-columns:1fr\}/);
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)/);
  assert.match(css, /\.flow-edge\{animation:none !important/);
  assert.match(css, /\.lang-label select:focus-visible\{outline:2px solid var\(--accent2\);outline-offset:2px\}/);
  assert.match(css, /\.mini-ballot text\{direction:ltr;unicode-bidi:isolate\}/);
  assert.match(css, /\.vz-svg text\{[^}]*direction:ltr;unicode-bidi:isolate\}/);
  assert.match(css, /html\[dir="rtl"\] \.vz-svg text,html\[dir="rtl"\] \.mini-ballot text\{direction:rtl\}/);
  assert.match(css, /html\[dir="rtl"\] \.eyebrow\{letter-spacing:0\}/);
  assert.match(css, /html\[dir="rtl"\] \.ballot-visual\{transform:scaleX\(-1\)\}/);
});
