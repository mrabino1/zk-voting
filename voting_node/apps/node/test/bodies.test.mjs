// NOT FOR PROFIT — civic public good, not a commercial product.
// What the body is called that holds a vote: on a new site the site itself, never "Demo jurisdiction" or a number.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { bodyName, bodyOfVote, isTheSiteItself } from '../src/bodies.mjs';
import { setBrandingProvider } from '../src/branding.mjs';
import { officialOutcomeFacts } from '../src/outcomeReports.mjs';
import { DEMO_JURISDICTION_ID } from '../src/recordIds.mjs';
import { Store } from '../src/store.mjs';

test('a new site holds its votes itself, under its own name', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'zkv-bodies-'));
  setBrandingProvider(() => ({ name: 'Elmwood votes', shortName: 'Elmwood', tagline: '' }));
  try {
    const store = await Store.open({ dataDir: dir, adminHandle: 'admin', quiet: true });
    const own = store.getJurisdiction('demo');
    assert.equal(own.id, DEMO_JURISDICTION_ID);
    assert.equal(isTheSiteItself(own), true);
    assert.equal(bodyName(own), 'Elmwood votes');
    // The name of the site stands on every page already; above the name of a vote it would only repeat.
    assert.equal(bodyOfVote(store, { jurisdictionId: own.id }), null);
    assert.equal(officialOutcomeFacts({ id: 'e', title: 'Mayor', jurisdictionId: own.id, questions: [] }, { store, config: {} }).jurisdictionName, 'Elmwood votes');

    const county = await store.createJurisdiction({ name: 'Ash County' });
    assert.equal(bodyName(county), 'Ash County');
    assert.equal(bodyOfVote(store, { jurisdictionId: county.id }), 'Ash County');
    assert.equal(bodyOfVote(store, { jurisdictionId: 'nobody' }), null);
    assert.equal(bodyName(null), null);
    // Somebody has given the first one a name of its own.
    assert.equal(bodyName({ ...own, name: 'Town of Elmwood' }), 'Town of Elmwood');
  } finally {
    setBrandingProvider(null);
    await rm(dir, { recursive: true, force: true });
  }
});

test('no page for voters shows the number of a body in place of its name', async () => {
  const dir = new URL('../public/', import.meta.url);
  for (const file of await readdir(dir)) {
    // The back office shows these numbers on purpose, next to the names.
    if (!file.endsWith('.js') || ['admin.js', 'back-office.js', 'cms.js'].includes(file)) continue;
    const code = await readFile(new URL(file, dir), 'utf8');
    assert.doesNotMatch(code, /text:[^\n]*(?<!bodyLabel\([\w.]*)\bjurisdictionId/, file);
  }
});
