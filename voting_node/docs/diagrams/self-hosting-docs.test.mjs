// NOT FOR PROFIT — civic public good, not a commercial product.
// Keeps docs/self-hosting, docker-compose.tailscale.yml, and the README in step.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(path.join(root, p), 'utf8');
const dir = 'docs/self-hosting';

function envKeys(compose) {
  return new Set([...compose.matchAll(/\$\{([A-Z0-9_]+)(?::?[-?][^}]*)?\}/g)].map((m) => m[1]));
}

test('docker-compose.tailscale.yml uses every variable docker-compose.yml uses', () => {
  const base = envKeys(read('docker-compose.yml'));
  const ts = envKeys(read('docker-compose.tailscale.yml'));
  const missing = [...base].filter((k) => !ts.has(k));
  assert.deepEqual(missing, [], `copy these into docker-compose.tailscale.yml: ${missing.join(', ')}`);
});

// A line in .env does nothing for a variable the Compose file does not list, and nothing says so.
// These change how the site looks, what it reveals about voters, or who may frame it.
test('settings an operator puts in .env reach the node in every Compose file', () => {
  const wanted = [
    'CLIENT_BRAND_NAME', 'CLIENT_LOGO_URL', 'CLIENT_BRAND_URL', 'CLIENT_BRAND_SUBTITLE',
    'LANDING_FILE', 'CUSTOM_CSS_FILE', 'CUSTOM_HEADER_FILE', 'CUSTOM_FOOTER_FILE', 'LAYOUT_FILE', 'LAYOUT_OVERRIDE_MODULE',
    'PLUGINS_ALLOW_UPLOAD', 'PLUGINS_SAFE_MODE', 'PLUGIN_UPDATE_INTERVAL_MS',
    'FRAME_ANCESTORS', 'CORS_ALLOWED_ORIGINS', 'WEBAUTHN_HOST_SUFFIXES',
    'RESULTS_MIN_VOTES', 'DISCLOSURE_INTERVAL_SECONDS', 'DISCLOSURE_DELAY_SECONDS', 'DISCLOSURE_MIN_BLOCK_VOTES', 'TALLY_CHALLENGE_SECONDS', 'ALLOW_REVOTE',
    'NOTIFY_SCAN_SECONDS', 'NOTIFY_DIGEST_MINUTES', 'NOTIFY_EMAIL_PER_MINUTE', 'ALERT_WEBHOOK_URL', 'ALERT_WEBHOOK_SECRET',
  ];
  const docs = read(`${dir}/configuration.md`);
  for (const file of ['docker-compose.yml', 'docker-compose.tailscale.yml', 'docker-compose.coolify.yml']) {
    const compose = read(file);
    const node = /\n  node:\n([\s\S]*?)\n  [a-z0-9_-]+:\n/.exec(compose)[1];
    assert.deepEqual(wanted.filter((k) => !new RegExp(`^ +${k}: \\$\\{${k}`, 'm').test(node)), [], file);
  }
  assert.deepEqual(wanted.filter((k) => !docs.includes(`\`${k}\``)), [], 'documented in configuration.md');
});

test('compose bundles postgres alpine and requires the operator to set credentials', () => {
  for (const file of ['docker-compose.yml', 'docker-compose.tailscale.yml']) {
    const text = read(file);
    assert.match(text, /image: postgres:16-alpine/, file);
    assert.match(text, /POSTGRES_USER: \$\{POSTGRES_USER:\?/, file);
    assert.match(text, /POSTGRES_PASSWORD: \$\{POSTGRES_PASSWORD:\?/, file);
    assert.match(text, /POSTGRES_DB: \$\{POSTGRES_DB:\?/, file);
    assert.match(text, /DATABASE_URL: \$\{DATABASE_URL:\?/, file);
    assert.match(text, /postgres-data:\/var\/lib\/postgresql\/data/, file);
    assert.equal(text.includes('5432:5432'), false, file);
  }
});

test('Tailscale sidecar keeps its required wiring', () => {
  const ts = read('docker-compose.tailscale.yml');
  assert.match(ts, /image: tailscale\/tailscale:stable/);
  assert.match(ts, /TS_AUTHKEY: \$\{TS_AUTHKEY:\?/);
  assert.match(ts, /TS_STATE_DIR: \/var\/lib\/tailscale/);
  assert.match(ts, /tailscale-state:\/var\/lib\/tailscale/);
  assert.match(ts, /TS_ENABLE_HEALTH_CHECK: "true"/);
  assert.match(ts, /"Proxy": "http:\/\/node:3000"/);
  assert.match(ts, /127\.0\.0\.1:\$\{ZK_VOTING_PORT:-3000\}:3000/);
});

test('every self-hosting page is in nav.json and every nav entry has a page', () => {
  const nav = JSON.parse(read(`${dir}/nav.json`));
  const listed = nav.sections.flatMap((s) => s.pages.map((p) => `${p.slug}.md`)).sort();
  const files = readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.md')).sort();
  assert.deepEqual(listed, files);
});

test('self-hosting pages carry the charter line and no host-only admin details', () => {
  for (const f of readdirSync(path.join(root, dir)).filter((x) => x.endsWith('.md'))) {
    const text = read(`${dir}/${f}`);
    assert.match(text, /NOT FOR PROFIT/, f);
    for (const banned of ['/api/_sa', 'zksa_', 'SUPER_ADMIN_API']) {
      assert.ok(!text.includes(banned), `${f} mentions ${banned}`);
    }
  }
});

test('README links the self-hosting docs', () => {
  const readme = read('README.md');
  assert.match(readme, /docs\/self-hosting\/README\.md/);
  assert.match(readme, /docker-compose\.tailscale\.yml/);
});
