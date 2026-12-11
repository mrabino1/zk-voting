// NOT FOR PROFIT — /admin token-poll UI helpers and localization.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import en from '../public/locales/en.js';
import {
  bpsToPercent,
  percentToBps,
  scheduleSummary,
  utcLabel,
} from '../public/token-poll-admin.js';

const source = readFileSync(new URL('../public/token-poll-admin.js', import.meta.url), 'utf8');

function lookup(dict, key) {
  return key.split('.').reduce((cur, part) => (cur == null ? undefined : cur[part]), dict);
}

describe('token poll admin UI', () => {
  test('quorum and threshold percents round-trip to basis points', () => {
    assert.equal(percentToBps(''), null);
    assert.equal(percentToBps('50'), 5000);
    assert.equal(percentToBps('66.67'), 6667);
    assert.equal(percentToBps('12,5'), 1250);
    assert.throws(() => percentToBps('0'));
    assert.throws(() => percentToBps('101'));
    assert.equal(bpsToPercent(6667), '66.67');
    assert.equal(bpsToPercent(null), '');
  });

  test('times are shown in UTC and the schedule confirmation names the window, token and weight', () => {
    assert.equal(utcLabel(0), '1970-01-01 00:00');
    const text = scheduleSummary({
      title: 'Treasury',
      startTime: 1_800_000_000,
      cutoffTime: 1_800_086_400,
      token: '0x1111111111111111111111111111111111111111',
      tokenSymbol: 'TOK',
      tokenChainId: 1,
      weightSource: 'erc20_votes',
      snapshotTime: 1_799_990_000,
    });
    assert.match(text, /Treasury/);
    assert.match(text, /2027-01-15 08:00 to 2027-01-16 08:00 \(UTC\)/);
    assert.match(text, /TOK 0x1111/);
    assert.match(text, /Delegated votes/);
    assert.match(text, /delegate before/i);
  });

  test('every label goes through t(), and every key it uses exists in English', () => {
    const keys = [...source.matchAll(/t\("(pollAdmin\.[\w.]+)"/g)].map((m) => m[1]);
    assert.ok(keys.length > 50);
    for (const key of keys) assert.equal(typeof lookup(en, key), 'string', key);
    for (const state of ['DRAFT', 'ANNOUNCED', 'SCHEDULED', 'OPEN', 'CLOSED', 'TALLYING', 'TALLIED', 'CANCELLED']) {
      assert.equal(typeof en.pollAdmin.state[state], 'string', state);
    }
    // No quoted English UI copy left in element text.
    assert.doesNotMatch(source, /text: "[A-Z][a-z]+ /);
    assert.doesNotMatch(source, /Existing draft id/);
  });
});
