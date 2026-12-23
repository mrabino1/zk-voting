// NOT FOR PROFIT — civic public good, not a commercial product.
// What the server refuses and what came out of a vote, as a page says it in the reader's language.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, test } from 'node:test';

import { electionStateInfo } from '../public/app.js';
import { errorText, noAnswer, programError, serverError } from '../public/errors.js';
import { setLocale } from '../public/i18n.js';
import { outcomeText } from '../public/outcome-text.js';
import { questionResult } from '../src/results.mjs';

const inSpanish = (fn) => {
  setLocale('es');
  try {
    return fn();
  } finally {
    setLocale('en');
  }
};

describe('refusals', () => {
  test('a known one has a sentence of its own in every language', () => {
    const err = serverError(409, { error: 'nullifier already used', code: 'NULLIFIER_USED' });
    assert.equal(err.message, 'You have voted already. Everybody votes once.');
    assert.equal(err.status, 409);
    assert.equal(err.data.code, 'NULLIFIER_USED');
    assert.equal(errorText(err), err.message);
    inSpanish(() => assert.equal(serverError(409, { error: 'nullifier already used', code: 'NULLIFIER_USED' }).message, 'Ya ha votado. Cada persona vota una sola vez.'));
  });

  test('an unknown one: English readers read what the server says, others a sentence with that behind it', () => {
    const answer = [400, { error: 'startTime must be a date', code: 'SOMETHING_NEW' }];
    assert.equal(serverError(...answer).message, 'startTime must be a date');
    inSpanish(() => assert.equal(serverError(...answer).message, 'Eso no ha funcionado. Detalles, en inglés: startTime must be a date'));
  });

  test('without words of its own the status says what to do', () => {
    assert.match(serverError(401, { error: 'unauthenticated' }).message, /Sign in first/);
    assert.match(serverError(500, { error: 'internal error' }).message, /has a problem/);
    assert.match(serverError(502, null).message, /not ready/);
    inSpanish(() => assert.equal(serverError(404, { error: 'election not found' }).message, 'Eso no está aquí, o ya no está.'));
    assert.equal(serverError(418, null, 'The PDF could not be downloaded.').message, 'The PDF could not be downloaded.');
  });

  test('no connection, and what the program on the device says', () => {
    assert.match(noAnswer(new TypeError('Failed to fetch')).message, /cannot be reached/);
    assert.match(programError(new Error('this nullifier has voted')).message, /voted already/);
    assert.match(programError(new Error('https://l1.example answered 503')).message, /not ready/);
    inSpanish(() => {
      assert.equal(programError(new Error('this device\'s entry is not on the roll')).message, 'No está en el padrón de esta votación.');
      assert.equal(programError(new Error('a page has at most 128 entries')).message, 'Eso no ha funcionado. Detalles, en inglés: a page has at most 128 entries');
      // Words that a page has made itself are in the reader's language already.
      assert.equal(errorText(new Error('Elija un archivo.')), 'Elija un archivo.');
    });
  });
});

describe('outcomes', () => {
  const question = (more = {}) => ({ id: 'q', type: 'SINGLE_CHOICE', prompt: 'Where?', options: [{ id: 'a', label: 'North' }, { id: 'b', label: 'South' }, { id: 'c', label: 'East' }], ...more });
  const said = (q, counts, labeled) => outcomeText(questionResult(q, counts, { available: true, labeled }).outcome);

  test('one winner, a tie, nobody, several seats', () => {
    assert.equal(said(question(), [3, 1, 0]), 'North wins with 3 votes.');
    assert.equal(said(question(), [1, 0, 0]), 'North wins with 1 vote.');
    assert.equal(said(question(), [2, 2, 0]), 'A tie between North and South, with 2 votes each.');
    assert.equal(said(question(), [0, 0, 0]), 'No votes were counted for any option.');
    assert.equal(said(question({ maxSelections: 2 }), [5, 4, 1]), 'The most votes, for 2 seats: North and South.');
    assert.equal(said(question({ maxSelections: 2 }), [5, 2, 2]), 'Seats for North. For what is left, these have the same number of votes, 2: South and East.');
  });

  test('order of choice', () => {
    const ranked = question({ type: 'RANKED_CHOICE' });
    assert.equal(said(ranked, [3, 1, 0], { tallied: true, tallyMethod: 'irv', winner: 'b', rounds: [{ round: 1, counts: { a: 3, b: 1 } }] }), 'South wins, counted by order of choice.');
    assert.equal(said(ranked, [3, 1, 0], { tallied: false }), 'The result by order of choice is not worked out here.');
  });

  test('in another language', () => {
    inSpanish(() => {
      assert.equal(said(question(), [3, 1, 0]), 'Gana North con 3 votos.');
      assert.equal(said(question(), [2, 2, 0]), 'Empate entre North y South, con 2 votos cada uno.');
    });
  });
});

test('a vote that was called off says so wherever its state stands', () => {
  assert.equal(electionStateInfo(0).label, 'In preparation');
  assert.equal(electionStateInfo(0, { at: '2026-12-01T00:00:00Z', reason: 'The date was wrong.' }).label, 'Called off');
  // Every page hands it over.
  const pages = new URL('../public/', import.meta.url);
  for (const file of readdirSync(pages).filter((f) => f.endsWith('.js') && f !== 'app.js')) {
    const code = readFileSync(new URL(file, pages), 'utf8');
    for (const [call] of code.matchAll(/electionStateInfo\([^)]*\)/g)) assert.match(call, /, \w+\.cancelled\)$/, `${file}: ${call}`);
  }
});
