// NOT FOR PROFIT — civic public good, not a commercial product.
// Deterministic PDFs: Terms stay unencrypted; vote receipts are Standard-Security locked.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  buildDeterministicPdf,
  decryptPdfStreams,
  pdfAllowsModify,
  PDF_RECEIPT_PERMISSIONS,
  readPdfEncryption,
} from '../src/pdf.mjs';
import { sha256Hex } from '../src/terms.mjs';

describe('deterministic PDF writer', () => {
  test('unencrypted terms-style PDF has no Encrypt dict and is stable', () => {
    const a = buildDeterministicPdf({
      title: 'ZK-Voting Terms of Use',
      lines: ['Alpha line', 'Beta line'],
      created: '2026-09-19',
    });
    const b = buildDeterministicPdf({
      title: 'ZK-Voting Terms of Use',
      lines: ['Alpha line', 'Beta line'],
      created: '2026-09-19',
    });
    assert.equal(a.subarray(0, 8).toString('latin1'), '%PDF-1.4');
    assert.equal(sha256Hex(a), sha256Hex(b));
    assert.equal(readPdfEncryption(a), null);
    assert.match(a.toString('latin1'), /Alpha line/);
  });

  test('names keep their letters; a script the font lacks is written out, never as "??"', () => {
    const lines = ['José García Muñoz', 'Zoë Ångström', 'Łukasz Ő', '李雷', '韩梅', '50 €', '(a) \\ b'];
    const page = buildDeterministicPdf({ title: 'Résultat', lines, created: '2026-09-19' }).toString('latin1');
    // PDF strings in WinAnsiEncoding: \351 is é.
    for (const text of ['Jos\\351 Garc\\355a Mu\\361oz', 'Zo\\353 \\305ngstr\\366m', 'Lukasz O', '[U+674E U+96F7]', '[U+97E9 U+6885]', '50 \\200', '\\(a\\) \\\\ b']) {
      assert.ok(page.includes(`(${text}) Tj`), text);
    }
    assert.match(page, /\/Encoding \/WinAnsiEncoding/);
    assert.doesNotMatch(page, /\?\?/);
    // Plain text still gives the bytes it always gave, so receipts on file still match.
    const plain = buildDeterministicPdf({ title: 'T', lines: ['It’s “plain” — ok…'], created: '2026-09-19' });
    assert.equal(sha256Hex(plain), '8b37baa44f40ae8792ccc2db363d2b429cfa9ab5bcf9ad65af3a2d7ff4b99c2e');
  });

  test('protected PDF forbids modify, hides plaintext, decrypts with empty user password', () => {
    const token = 'tok_HOLD_ER_TOKEN_VALUE_32bytes____';
    const pdf = buildDeterministicPdf({
      title: 'ZK-Voting vote receipt',
      lines: [
        'This PDF is encrypted and locked against modification.',
        `Ballot hash: 0x${'ab'.repeat(32)}`,
        `Receipt token: ${token}`,
      ],
      created: '2026-09-19',
      protect: { ownerPassword: 'unit-owner-password' },
    });
    const enc = readPdfEncryption(pdf);
    assert.ok(enc);
    assert.equal(enc.filter, 'Standard');
    assert.equal(enc.permissions, PDF_RECEIPT_PERMISSIONS);
    assert.equal(pdfAllowsModify(enc.permissions), false);
    const latin = pdf.toString('latin1');
    assert.match(latin, /\/Filter \/Standard/);
    assert.doesNotMatch(latin, new RegExp(token));
    assert.doesNotMatch(latin, /Ballot hash: 0xab/);
    const streams = decryptPdfStreams(pdf, '');
    const opened = streams.map((s) => s.text).join('\n');
    assert.match(opened, /Ballot hash: 0xab/);
    assert.match(opened, new RegExp(token));
    assert.match(opened, /locked against modification/);
    const again = buildDeterministicPdf({
      title: 'ZK-Voting vote receipt',
      lines: [
        'This PDF is encrypted and locked against modification.',
        `Ballot hash: 0x${'ab'.repeat(32)}`,
        `Receipt token: ${token}`,
      ],
      created: '2026-09-19',
      protect: { ownerPassword: 'unit-owner-password' },
    });
    assert.equal(sha256Hex(pdf), sha256Hex(again));
  });
});
