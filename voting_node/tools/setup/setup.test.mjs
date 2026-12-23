// NOT FOR PROFIT — civic public good, not a commercial product.
// ./setup.sh and ./update.sh with a stand-in for Docker that writes down what it is asked.

import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const made = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A copy of the scripts, and a `docker` that does nothing. */
function place({ env, docker = '' } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'zkv-setup-'));
  made.push(dir);
  for (const f of ['setup.sh', 'update.sh', 'scripts/lib/site.sh', 'docker-compose.yml']) cpSync(path.join(HERE, f), path.join(dir, f), { recursive: true });
  mkdirSync(path.join(dir, 'bin'));
  writeFileSync(path.join(dir, 'bin/docker'), `#!/usr/bin/env bash\necho "$*" >> "${dir}/asked"\n${docker}\ncase "$1 $2" in "volume inspect") exit 1 ;; "image inspect") [[ -f "${dir}/built" ]]; exit ;; esac\n[[ "$*" == *MemTotal* ]] && echo 4000000000\n[[ "$*" == "compose ps -q"* ]] && echo id\n[[ "$*" == *pg_dump* ]] && echo "-- the database"\nexit 0\n`);
  chmodSync(path.join(dir, 'bin/docker'), 0o755);
  if (env !== undefined) writeFileSync(path.join(dir, '.env'), env);
  const run = (script, args = [], input = '', shell = {}) => {
    const r = spawnSync('bash', [path.join(dir, script), ...args], { encoding: 'utf8', input, env: { ...shell, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, HOME: dir } });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const settings = () =>
    Object.fromEntries(
      readFileSync(path.join(dir, '.env'), 'utf8')
        .split('\n')
        .filter((l) => /^[A-Z]/.test(l))
        .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
    );
  const asked = () => (existsSync(path.join(dir, 'asked')) ? readFileSync(path.join(dir, 'asked'), 'utf8').trim().split('\n') : []);
  return { dir, run, settings, asked };
}

test('a public address: passwords, HTTPS, started, and a link that opens the setup', () => {
  const p = place();
  const r = p.run('setup.sh', ['--yes', '--domain', 'https://Vote.Example.org/']);
  assert.equal(r.code, 0, r.out);
  const s = p.settings();
  assert.equal(s.VOTE_FQDN, 'vote.example.org');
  assert.equal(s.COMPOSE_PROFILES, 'https');
  assert.equal(s.TRUST_PROXY, '1');
  assert.equal(s.ZK_VOTING_BIND, '127.0.0.1');
  assert.match(s.POSTGRES_PASSWORD, /^[a-z0-9]{32}$/);
  assert.match(s.SETUP_TOKEN, /^([a-z0-9]{5}-){3}[a-z0-9]{5}$/);
  assert.equal(statSync(path.join(p.dir, '.env')).mode & 0o777, 0o600);
  assert.ok(p.asked().includes('compose up -d --build --remove-orphans'));
  assert.ok(r.out.includes(`https://vote.example.org/setup#code=${s.SETUP_TOKEN}`));
  assert.equal(r.out.includes(s.POSTGRES_PASSWORD), false, 'the password is never printed');
  // Again: the same.
  const before = readFileSync(path.join(p.dir, '.env'), 'utf8');
  assert.equal(p.run('setup.sh', ['--yes']).code, 0);
  assert.equal(readFileSync(path.join(p.dir, '.env'), 'utf8'), before);
});

test('only on this computer, and behind a proxy of one\'s own', () => {
  const alone = place();
  const r = alone.run('setup.sh', ['-y', '--port', '8080', '--no-start']);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual([alone.settings().VOTE_FQDN, alone.settings().COMPOSE_PROFILES, alone.settings().ZK_VOTING_PORT], ['', '', '8080']);
  assert.match(r.out, /http:\/\/localhost:8080\/setup#code=/);
  assert.deepEqual(alone.asked(), [], 'nothing is started');

  const proxied = place();
  assert.equal(proxied.run('setup.sh', ['-y', '--domain', 'vote.example.org', '--own-proxy']).code, 0);
  assert.deepEqual([proxied.settings().COMPOSE_PROFILES, proxied.settings().TRUST_PROXY], ['', '1']);
});

test('what somebody has in their own shell stays out of the site', () => {
  const p = place({ docker: 'echo "sees:${DATABASE_URL:-}${AWS_ACCESS_KEY_ID:-}${POSTGRES_PASSWORD:-}${COMPOSE_PROFILES:-}." >> "$(dirname "$0")/seen"' });
  const r = p.run('setup.sh', ['-y'], '', { DATABASE_URL: 'postgres://work', AWS_ACCESS_KEY_ID: 'work', POSTGRES_PASSWORD: 'work', COMPOSE_PROFILES: 'work' });
  assert.equal(r.code, 0, r.out);
  assert.match(p.settings().POSTGRES_PASSWORD, /^[a-z0-9]{32}$/);
  assert.deepEqual([...new Set(readFileSync(path.join(p.dir, 'bin/seen'), 'utf8').trim().split('\n'))], ['sees:.']);
});

test('AWS keys reach the site only together with an address to send from', () => {
  for (const file of readdirSync(HERE).filter((f) => /^docker-compose.*\.yml$/.test(f))) {
    for (const [line] of readFileSync(path.join(HERE, file), 'utf8').matchAll(/^ +AWS_[A-Z_]+:.*$/gm)) assert.match(line, /: \$\{SES_FROM_ADDRESS:\+/, `${file}: ${line.trim()}`);
  }
});

test('what cannot work is said, and nothing is written', () => {
  for (const bad of ['localhost', '10.0.0.1', 'vote example', 'vote_1.example.org']) {
    const p = place();
    const r = p.run('setup.sh', ['-y', '--domain', bad]);
    assert.equal(r.code, 1, bad);
    assert.equal(existsSync(path.join(p.dir, '.env')), false);
  }
  const none = place({ docker: '[[ "$1" == info ]] && exit 1' });
  assert.match(none.run('setup.sh', ['-y']).out, /Docker does not answer/);
  const lost = place({ docker: '[[ "$1 $2" == "volume inspect" ]] && exit 0' });
  const r = lost.run('setup.sh', ['-y']);
  assert.equal(r.code, 1);
  assert.match(r.out, /database of an earlier installation/);
});

test('an installation from before keeps what it has', () => {
  const env = '# mine\nPOSTGRES_USER=u\nPOSTGRES_PASSWORD=p#1\nDATABASE_URL=postgres://u:p@db:5432/x\nVOTE_FQDN=vote.example.org\nTRUST_PROXY=loopback\nCOMPOSE_PROFILES=local-l1\nZK_VOTING_PORT=3100\n';
  const p = place({ env });
  assert.equal(p.run('setup.sh', ['-y']).code, 0);
  const now = readFileSync(path.join(p.dir, '.env'), 'utf8');
  assert.ok(now.startsWith(env), now);
  assert.match(now.slice(env.length), /^SETUP_TOKEN=\S+\n$/);
});

test('an update: build, backup, change over; and the way back', () => {
  const p = place({ env: 'POSTGRES_PASSWORD=x\n' });
  writeFileSync(path.join(p.dir, 'built'), '');
  let r = p.run('update.sh');
  assert.equal(r.code, 0, r.out);
  const order = p.asked().filter((l) => /^(tag|compose build|compose up)|pg_dump/.test(l)).map((l) => l.replace(/^compose exec.*pg_dump.*/, 'dump'));
  assert.deepEqual(order, ['tag zk-voting-node:local zk-voting-node:previous', 'tag zk-voting-l2:local zk-voting-l2:previous', 'compose build', 'dump', 'compose up -d --remove-orphans']);
  const [folder] = readdirSync(path.join(p.dir, 'backups'));
  const files = readdirSync(path.join(p.dir, 'backups', folder)).sort();
  assert.deepEqual(files, ['database.sql.gz', 'env', 'first-contract.tar.gz', 'keys.tar.gz', 'l2.tar.gz', 'practice-chain.tar.gz', 'site.tar.gz']);
  assert.equal(statSync(path.join(p.dir, 'backups', folder)).mode & 0o777, 0o700);
  assert.equal(statSync(path.join(p.dir, 'backups', folder, 'keys.tar.gz')).mode & 0o777, 0o600);

  r = p.run('update.sh', ['--back']);
  assert.equal(r.code, 0, r.out);
  assert.equal(p.settings().ZK_VOTING_IMAGE_TAG, 'previous');
  // The next update leaves that version alone, and takes the newest again.
  rmSync(path.join(p.dir, 'asked'));
  assert.equal(p.run('update.sh', ['--no-backup']).code, 0);
  assert.equal(p.settings().ZK_VOTING_IMAGE_TAG, '');
  assert.ok(!p.asked().some((l) => l.startsWith('tag ')));
  for (let i = 0; i < 7; i += 1) mkdirSync(path.join(p.dir, `backups/update-2020010${i}-000000`));
  mkdirSync(path.join(p.dir, 'backups/mine'));
  assert.equal(p.run('update.sh').code, 0);
  const left = readdirSync(path.join(p.dir, 'backups'));
  assert.equal(left.filter((d) => d.startsWith('update-')).length, 5);
  assert.ok(left.includes('mine') && left.includes(folder));
});

test('a build or a backup that fails changes nothing', () => {
  const build = place({ env: 'POSTGRES_PASSWORD=x\n', docker: '[[ "$*" == "compose build" ]] && exit 1' });
  assert.match(build.run('update.sh').out, /could not be built/);
  assert.ok(!build.asked().some((l) => l.startsWith('compose up')));
  const dump = place({ env: 'POSTGRES_PASSWORD=x\n', docker: '[[ "$*" == *pg_dump* ]] && exit 1' });
  assert.match(dump.run('update.sh').out, /backup of the database did not work/);
  assert.ok(!dump.asked().some((l) => l.startsWith('compose up')));
  assert.match(place().run('update.sh').out, /run \.\/setup\.sh/);
});

test('a port that is taken: how to go on', { skip: process.getuid?.() === 0 ? false : 'needs to listen on port 80' }, async () => {
  const p = place();
  const web = spawn(process.execPath, ['-e', "require('net').createServer().listen(80,'127.0.0.1',()=>console.log('on'))"], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const on = await Promise.race([new Promise((r) => web.stdout.once('data', () => r(true))), new Promise((r) => web.once('exit', () => r(false)))]);
    if (!on) return; // Something else has it, which is the same.
    const r = p.run('setup.sh', ['-y', '--domain', 'vote.example.org']);
    assert.equal(r.code, 1);
    assert.match(r.out, /Port 80 of this machine is in use[\s\S]*--own-proxy/);
  } finally {
    web.kill();
  }
});

test('nothing is changed while the last ballots of a civic vote are on their way', async () => {
  const p = place({ env: 'POSTGRES_PASSWORD=x\n', docker: '[[ "$*" == "compose exec -T node node -e"* ]] && echo "has ended 3 minutes ago"' });
  let r = p.run('update.sh');
  assert.equal(r.code, 1);
  assert.match(r.out, /A civic vote has ended 3 minutes ago\. .*\.\/update\.sh --now/s);
  assert.ok(!p.asked().some((l) => /^compose (build|up)|pg_dump/.test(l)));
  r = p.run('update.sh', ['--now']);
  assert.equal(r.code, 0, r.out);
  assert.ok(p.asked().some((l) => l.startsWith('compose up')));

  // What it asks the site, and when that matters.
  const [, code] = /node node -e '\n([\s\S]*?)' 2>\/dev\/null/.exec(readFileSync(path.join(HERE, 'update.sh'), 'utf8'));
  let elections = [];
  const site = createServer((req, res) => res.end(JSON.stringify({ elections })));
  await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
  const says = async (minutes, more = {}) => {
    elections = [{ cutoffTime: Date.now() / 1000 + minutes * 60, rollupElectionId: '4', cancelled: null, ...more }];
    return (await promisify(execFile)(process.execPath, ['-e', code], { env: { PORT: String(site.address().port) } })).stdout.trim();
  };
  try {
    assert.equal(await says(8), 'ends in 8 minutes');
    assert.equal(await says(-12), 'has ended 12 minutes ago');
    for (const quiet of [await says(30), await says(-25), await says(5, { rollupElectionId: null }), await says(5, { cancelled: { reason: 'x' } })]) assert.equal(quiet, '');
  } finally {
    site.close();
  }
});
