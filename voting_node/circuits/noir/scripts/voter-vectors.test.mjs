// NOT FOR PROFIT - civic public good, not a commercial product.
// The Noir voter circuit's test vectors must match what ballot-crypto.js and the operator's
// RollTree compute today. Runs without nargo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./voter-vectors.mjs', import.meta.url));

test('voter circuit vectors are up to date with ballot-crypto.js and RollTree', () => {
  const r = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stderr}\nRegenerate with: npm run circuits:noir:vectors`);
});
