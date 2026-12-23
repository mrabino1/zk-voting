#!/usr/bin/env node
// NOT FOR PROFIT — civic public good, not a commercial product.
// For the people who run an election on a v2 rollup: its clerk and its guardians. A site does all
// this on its own pages (docs/L2.md); this is for those who want no site in between, and for a
// guardian who trusts a terminal more than a page.
//
// An election is a folder. It holds nothing secret and goes around by mail, a shared drive or
// a repository; each command reads what is there and adds a file. What a guardian must keep
// to themselves stays in their own GUARDIAN_HOME.
//
//   clerk      desk plan FOLDER --guardians 0x..,0x.. --threshold 2 --start TIME --end TIME [--least-ballots 10]
//              (FOLDER/manifest.json has the questions: see `manifest` below)
//   guardian   desk join FOLDER        a key to receive values with
//   guardian   desk deal FOLDER        once all have joined: their part of the election's key
//   guardian   desk sign FOLDER        once all have dealt: checks everything, then signs
//   clerk      desk create FOLDER      once all have signed: puts the election on L1
//   clerk      desk roll FOLDER ENTRIES   a file with one voter's entry a line
//   guardian   desk open FOLDER        after the end: their part of the result
//   anybody    desk result FOLDER      what L1 says
//   guardian   desk join ROOM          for an election on a site: prints what its page asks for
//   anybody    desk fetch FOLDER URL   gets the folder of an election from a site
//                                      (https://vote.example.org/api/elections/<id>)
//   admin      desk register           starts an L2 for this account (once)
//   operator   desk revert             takes back batches that another operator sent and does not
//                                      prove. Ballots that only that operator had are lost
//
//   L1_RPC, ROLLUP_ADDRESS, ROLLUP_L2_ID     where; a guardian uses an RPC of their own choice
//   L2_OPERATOR                               address of the operator, e.g. https://l2.example.org
//   CLERK_PRIVATE_KEY | GUARDIAN_PRIVATE_KEY  the Ethereum account of whoever runs this
//   GUARDIAN_HOME, GUARDIAN_PASSPHRASE        where a guardian's secret is kept, and what locks it

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { getAddress, isAddress } from 'viem';

import * as ceremony from '../../../packages/ballot/ceremony.js';
import { addressOf } from '../../../packages/ballot/ethereum.js';
import { nodeClient } from '../../../packages/ballot/node.js';
import { createL1V2, forAbi, pagesOf } from './l1.mjs';

const { checkManifest, checkPlan } = ceremony;

/** An election's folder. */
class Folder {
  constructor(dir) {
    this.dir = path.resolve(dir);
  }
  text(name) {
    const file = path.join(this.dir, name);
    if (!existsSync(file)) throw new Error(`${name} is not in ${this.dir}`);
    return readFileSync(file, 'utf8');
  }
  has = (name) => existsSync(path.join(this.dir, name));
  json = (name) => JSON.parse(this.text(name));
  write = (name, value) => writeFileSync(path.join(this.dir, name), `${JSON.stringify(value, null, 1)}\n`);

  /** What is there, as `packages/ballot/ceremony.js` wants it. */
  get papers() {
    const [plan, manifest] = [this.text('plan.json'), this.text('manifest.json')];
    const all = (kind) => checkPlan(plan).guardians.map((_, i) => (this.has(`${kind}-${i + 1}.json`) ? this.json(`${kind}-${i + 1}.json`) : null));
    return { plan, manifest, joins: all('join'), deals: all('deal'), signs: all('sign') };
  }
}

/** A guardian's secrets, one file for each election. */
class Home {
  constructor(env, room) {
    this.dir = env.GUARDIAN_HOME || path.join(homedir(), '.zk-voting', 'guardian');
    this.file = path.join(this.dir, `${room.slice(2, 18)}.json`);
    this.passphrase = env.GUARDIAN_PASSPHRASE || '';
  }
  _key = (salt) => scryptSync(this.passphrase, salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 2 ** 28 });
  read() {
    if (!existsSync(this.file)) throw new Error(`there is no secret of yours for this election in ${this.dir}`);
    const saved = JSON.parse(readFileSync(this.file, 'utf8'));
    if (!saved.salt) return saved;
    if (!this.passphrase) throw new Error('GUARDIAN_PASSPHRASE is needed to unlock your secret');
    const [salt, iv, tag, data] = ['salt', 'iv', 'tag', 'data'].map((k) => Buffer.from(saved[k], 'base64'));
    const d = createDecipheriv('aes-256-gcm', this._key(salt), iv).setAuthTag(tag);
    try {
      return JSON.parse(Buffer.concat([d.update(data), d.final()]).toString('utf8'));
    } catch {
      throw new Error('GUARDIAN_PASSPHRASE does not unlock your secret');
    }
  }
  create(secret) {
    if (existsSync(this.file)) throw new Error(`you have joined already (${this.file})`);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.write(secret);
  }
  write(secret) {
    let saved = secret;
    if (this.passphrase) {
      const [salt, iv] = [randomBytes(16), randomBytes(12)];
      const c = createCipheriv('aes-256-gcm', this._key(salt), iv);
      const data = Buffer.concat([c.update(JSON.stringify(secret)), c.final()]);
      saved = Object.fromEntries(Object.entries({ salt, iv, tag: c.getAuthTag(), data }).map(([k, v]) => [k, v.toString('base64')]));
    }
    writeFileSync(`${this.file}.tmp`, JSON.stringify(saved), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }
}

function seconds(value, name) {
  const t = /^\d+$/.test(value || '') ? Number(value) : Math.floor(Date.parse(value) / 1000);
  if (!Number.isSafeInteger(t) || t <= 0) throw new Error(`${name} needs a time, such as 2027-03-01T08:00:00Z`);
  return t;
}

async function put(env, what, body, method = 'PUT') {
  if (!env.L2_OPERATOR) throw new Error('L2_OPERATOR is not set');
  const res = await fetch(`${env.L2_OPERATOR.replace(/\/$/, '')}/v2/${what}`, { method, body });
  if (!res.ok) throw new Error(`the operator says: ${(await res.json().catch(() => ({}))).error || res.status}`);
}

const need = (env, name) => env[name] || (() => { throw new Error(`${name} is not set`); })();

/** @param {string[]} argv @param {Record<string, string|undefined>} env @param {(line: string) => void} say */
export async function desk(argv, env = process.env, say = console.log) {
  const words = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[(i += 1)];
    else words.push(argv[i]);
  }
  const [command, dir, file] = words;
  const place = async () => {
    const l1 = createL1V2({ rpcUrl: need(env, 'L1_RPC'), chainId: 0, rollup: need(env, 'ROLLUP_ADDRESS'), l2Id: env.ROLLUP_L2_ID || 0, env });
    return { chainId: await l1.publicClient.getChainId(), rollup: getAddress(env.ROLLUP_ADDRESS), l2Id: Number(env.ROLLUP_L2_ID || 0) };
  };
  const l1For = ({ chainId, rollup, l2Id }, key) => createL1V2({ rpcUrl: need(env, 'L1_RPC'), chainId, rollup, l2Id, privateKey: key, env });

  if (command === 'register') {
    const p = await place();
    const id = await l1For(p, need(env, 'CLERK_PRIVATE_KEY')).registerL2();
    return say(`L2 ${id} is yours. Set ROLLUP_L2_ID=${id}`);
  }
  if (command === 'revert') {
    const l1 = l1For(await place(), need(env, 'OPERATOR_PRIVATE_KEY'));
    const { committed, finalized } = await l1.now();
    if (committed === finalized) return say('every batch is final');
    await l1.send('revertBatches', [l1.l2Id, BigInt(finalized)]);
    return say(`batches ${finalized + 1} to ${committed} are taken back`);
  }
  if (!dir) throw new Error('desk plan | join | deal | sign | create | roll | open | result FOLDER (or: desk register | revert)');
  // With a site: the guardian takes the files to the site's page by hand.
  if (command === 'join' && /^0x[0-9a-f]{64}$/.test(dir)) {
    const key = need(env, 'GUARDIAN_PRIVATE_KEY');
    const { secret, file: joined } = await ceremony.join(await nodeClient(), dir, { key });
    new Home(env, dir).create(secret);
    return say(JSON.stringify({ address: addressOf(key), ...joined }));
  }
  if (command === 'fetch') {
    const res = await fetch(`${need({ URL: file }, 'URL').replace(/\/$/, '')}/rollup/papers`);
    if (!res.ok) throw new Error(`the site says: ${(await res.json().catch(() => ({}))).error || res.status}`);
    const got = await res.json();
    mkdirSync(path.resolve(dir), { recursive: true });
    const put = (name, text) => writeFileSync(path.resolve(dir, name), text);
    put('plan.json', got.plan);
    put('manifest.json', got.manifest);
    for (const [kind, list] of [['join', got.joins], ['deal', got.deals], ['sign', got.signs]]) {
      list.forEach((one, i) => one && put(`${kind}-${i + 1}.json`, JSON.stringify(one)));
    }
    if (got.election) put('election.json', JSON.stringify({ election: got.election }));
    return say(`${path.resolve(dir)} has what the site has`);
  }
  const folder = new Folder(dir);
  const manifest = checkManifest(folder.text('manifest.json'));

  if (command === 'plan') {
    const guardians = String(flags.guardians || '').split(',').map((a) => a.trim()).filter(Boolean);
    if (!guardians.every((a) => isAddress(a))) throw new Error('--guardians are Ethereum addresses');
    const plan = {
      ...(await place()),
      room: ceremony.newRoom(),
      start: seconds(flags.start, '--start'),
      end: seconds(flags.end, '--end'),
      leastBallots: Number(flags['least-ballots'] || 10),
      threshold: Number(flags.threshold),
      guardians: ceremony.inOrder(guardians.map((a) => getAddress(a))),
    };
    checkPlan(JSON.stringify(plan));
    folder.write('plan.json', plan);
    return say(`Send the folder to the ${guardians.length} guardians. Each of them runs: desk join, desk deal, desk sign`);
  }

  const { papers } = folder;
  const plan = checkPlan(papers.plan);
  const showPlan = async () => {
    say(`${manifest.title}\n${manifest.questions.map((q) => `  ${q.text}\n${q.options.map((o) => `    - ${o}`).join('\n')}`).join('\n')}`);
    say(`  from ${new Date(plan.start * 1000).toISOString()} to ${new Date(plan.end * 1000).toISOString()}`);
    say(`  ${plan.threshold} of ${plan.guardians.length} guardians open the result, if there are at least ${plan.leastBallots} ballots`);
    say(`  check code, the same for every guardian: ${ceremony.checkCode(await ceremony.ceremonyOf(papers))}`);
  };

  if (command === 'create' || command === 'roll') {
    const l1 = l1For(plan, need(env, 'CLERK_PRIVATE_KEY'));
    if (command === 'create') {
      const { election } = await ceremony.electionOf(await nodeClient(), papers);
      const missing = ceremony.unsigned(plan, election, papers.signs);
      if (missing) throw new Error(`${missing} has not signed this election`);
      const id = await l1.createElection(election, papers.signs.map((s) => s.signature));
      folder.write('election.json', { election: id });
      return say(`Election ${id} is on L1. Next: desk roll`);
    }
    const { election } = folder.json('election.json');
    if (!file) throw new Error('desk roll FOLDER ENTRIES');
    const entries = readFileSync(file, 'utf8').split(/\s+/).filter(Boolean).map((e) => e.toLowerCase());
    if (!entries.length || entries.some((e) => !/^0x[0-9a-f]{64}$/.test(e))) throw new Error('every line is an entry: 0x and 64 digits');
    if (new Set(entries).size !== entries.length) throw new Error('an entry is there twice');
    for (const part of pagesOf(entries)) await l1.send('registerVoters', [plan.l2Id, election, part.page, part.bytes]);
    await untilKnown(env, election);
    await put(env, `elections/${election}/manifest`, papers.manifest);
    await put(env, `elections/${election}/ceremony`, JSON.stringify({ ceremony: await ceremony.ceremonyOf(papers), dealings: papers.deals.map((d) => d.dealing) }));
    return say(`${entries.length} voters are on the roll of election ${election}`);
  }

  if (command === 'result') {
    const e = await l1For(plan).election(folder.json('election.json').election);
    say(`${manifest.title}: ${e.status}${['counted', 'withheld'].includes(e.status) ? `, ${e.ballots} ballots` : ''}`);
    if (e.status !== 'counted') return undefined;
    let i = 0;
    for (const q of manifest.questions) {
      say(`  ${q.text}`);
      for (const o of q.options) say(`    ${Number((e.totals >> BigInt(32 * (7 - i++))) & 0xffffffffn)}  ${o}`);
    }
    return e;
  }

  // ---------------------------------------------------------------- guardians
  const key = need(env, 'GUARDIAN_PRIVATE_KEY');
  const account = { key, address: addressOf(key) };
  const me = ceremony.numberOf(plan, account.address);
  const home = new Home(env, plan.room);
  const client = await nodeClient();

  if (command === 'join') {
    await showPlan();
    const { secret, file: joined } = await ceremony.join(client, plan.room, account);
    home.create(secret);
    folder.write(`join-${me}.json`, joined);
    return say(`You are guardian ${me}. Send join-${me}.json to the others. Keep ${home.file}: without it your part of the result is lost`);
  }
  if (command === 'deal') {
    const { secret, file: dealt } = await ceremony.deal(client, papers, home.read(), account);
    home.write(secret);
    folder.write(`deal-${me}.json`, dealt);
    return say(`Send deal-${me}.json to the others`);
  }
  if (command === 'sign') {
    await showPlan();
    folder.write(`sign-${me}.json`, await ceremony.sign(client, papers, home.read(), account));
    return say(`Your share of the key works. Send sign-${me}.json to the clerk`);
  }
  if (command === 'open') {
    const { election } = folder.json('election.json');
    const said = await (await fetch(`${need(env, 'L2_OPERATOR').replace(/\/$/, '')}/v2/elections/${election}`)).json();
    const part = await ceremony.open(client, papers, home.read(), account, { rpc: need(env, 'L1_RPC'), election, said });
    await put(env, `elections/${election}/shares`, JSON.stringify(part.share), 'POST');
    return say(`Your part of the result over ${part.ballots} ballots is with the operator`);
  }
  throw new Error(`there is no command ${command}`);
}

/** Waits until the operator has read the election from L1. */
async function untilKnown(env, election) {
  for (let i = 0; i < 100; i += 1) {
    const res = await fetch(`${need(env, 'L2_OPERATOR').replace(/\/$/, '')}/v2/elections/${election}`);
    if (res.ok) return;
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error('the operator does not know the election yet; run desk roll again later');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  desk(process.argv.slice(2)).catch((err) => {
    console.error(err.shortMessage || err.message);
    process.exit(1);
  });
}
