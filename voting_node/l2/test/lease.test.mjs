// NOT FOR PROFIT — civic public good, not a commercial product.
// The writer lease's count, and data that arrives from another host with a higher one.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { WriterLease } from '../lease/lease.mjs';

let dataDir;
beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'zkv-lease-'));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

const lease = (ownerId, over = {}) => new WriterLease({ dataDir, role: 'node', ownerId, ...over });

test('the holder moves the count past the one in restored data, and later holders follow', () => {
  const a = lease('a');
  assert.equal(a.tryAcquire().epoch, 1);
  assert.equal(a.advancePast(12), 13);
  assert.doesNotThrow(() => a.assertFence());
  assert.equal(a.advancePast(5), 13, 'never back');
  a.release();
  const b = lease('b');
  assert.equal(b.tryAcquire().epoch, 13);
});

test('a standby cannot move it, and a holder that lost the lock cannot either', () => {
  let now = 1_000;
  const a = lease('a', { nowFn: () => now });
  a.tryAcquire();
  const b = lease('b', { nowFn: () => now });
  assert.equal(b.tryAcquire().acquired, false);
  assert.equal(b.advancePast(50), 0);
  now += 60_000;
  assert.equal(b.tryAcquire().acquired, true);
  assert.throws(() => a.advancePast(50), { code: 'STALE_FENCE' });
  assert.equal(b.epoch, 2);
});
