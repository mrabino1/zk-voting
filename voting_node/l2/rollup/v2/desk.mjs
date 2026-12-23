#!/usr/bin/env node
// NOT FOR PROFIT — civic public good, not a commercial product.
// For the people who run an election on a v2 rollup: its clerk and its guardians.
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
//   admin      desk register           starts an L2 for this account (once)
//   operator   desk revert             takes back batches that another operator sent and does not
//                                      prove. Ballots that only that operator had are lost
//
//   L1_RPC, ROLLUP_ADDRESS, ROLLUP_L2_ID     where; a guardian uses an RPC of their own choice
//   L2_OPERATOR                               address of the operator, e.g. https://l2.example.org
//   CLERK_PRIVATE_KEY | GUARDIAN_PRIVATE_KEY  the Ethereum account of whoever runs this
//   GUARDIAN_HOME, GUARDIAN_PASSPHRASE        where a guardian's secret is kept, and what locks it

import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { getAddress, isAddress, verifyMessage } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { onEthereum } from '../../../packages/ballot/booth.js';
import { nodeClient } from '../../../packages/ballot/node.js';
import { createL1V2 } from './l1.mjs';

const sha256 = (...parts) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return `0x${h.digest('hex')}`;
};
const PAGE = 256;
/** Pages in one transaction: 64 KB. */
const PAGES_PER_TX = 8;

/** What the guardians sign (`ZkVotingRollupV2.electionDigest`). */
export function electionTypedData({ chainId, rollup, l2Id }, election) {
  return {
    domain: { name: 'ZkVotingRollup', version: '2', chainId, verifyingContract: getAddress(rollup) },
    types: {
      Election: [
        { name: 'l2Id', type: 'uint32' },
        { name: 'configHash', type: 'bytes32' },
        { name: 'start', type: 'uint32' },
        { name: 'end', type: 'uint32' },
        { name: 'leastBallots', type: 'uint32' },
        { name: 'questionSizes', type: 'uint8[]' },
        { name: 'jointKey', type: 'uint64[10]' },
        { name: 'threshold', type: 'uint8' },
        { name: 'guardians', type: 'address[]' },
        { name: 'ceremony', type: 'bytes32' },
      ],
    },
    primaryType: 'Election',
    message: { l2Id, ...election },
  };
}

/**
 * Checks what voters will be shown: `{title, questions: [{text, options: [text]}], sealKey}`,
 * and anything else that a page wants to show. One option a question; at most 8 options in all.
 */
export function checkManifest(text) {
  const m = JSON.parse(text);
  if (!m.title || !Array.isArray(m.questions) || !m.questions.length) throw new Error('manifest.json needs a title and questions');
  for (const q of m.questions) {
    if (!q.text || !Array.isArray(q.options) || q.options.length < 2) throw new Error('every question needs a text and two or more options');
  }
  if (m.questions.reduce((n, q) => n + q.options.length, 0) > 8) throw new Error('an election has at most 8 options over all its questions');
  if (!/^0x04[0-9a-f]{128}$/.test(m.sealKey || '')) throw new Error("manifest.json needs sealKey, the operator's key for sealed ballots (GET /v2/status)");
  return m;
}

/** An election's folder. */
class Folder {
  constructor(dir) {
    this.dir = path.resolve(dir);
    this.manifest = this.text('manifest.json');
  }
  text(name) {
    const file = path.join(this.dir, name);
    if (!existsSync(file)) throw new Error(`${name} is not in ${this.dir}`);
    return readFileSync(file, 'utf8');
  }
  has = (name) => existsSync(path.join(this.dir, name));
  json = (name) => JSON.parse(this.text(name));
  write = (name, value) => writeFileSync(path.join(this.dir, name), `${JSON.stringify(value, null, 1)}\n`);

  get plan() {
    return this.json('plan.json');
  }
  /** Ties what guardians exchange to this plan and these questions. */
  get ceremony() {
    return sha256(this.text('plan.json'), '\0', this.manifest);
  }
  /** One file of every guardian, in order. */
  all(kind) {
    const missing = this.plan.guardians.filter((_, i) => !this.has(`${kind}-${i + 1}.json`));
    if (missing.length) throw new Error(`still missing: ${kind} of ${missing.join(', ')}`);
    return this.plan.guardians.map((_, i) => this.json(`${kind}-${i + 1}.json`));
  }
  /** The keys that guardians receive values with, each signed by its guardian. */
  async receivers() {
    const joins = this.all('join');
    for (const [i, j] of joins.entries()) {
      const ok = await verifyMessage({ address: this.plan.guardians[i], message: joinText(this.ceremony, j.receiver), signature: j.signature });
      if (!ok) throw new Error(`join-${i + 1}.json was not signed by ${this.plan.guardians[i]}`);
    }
    return joins.map((j) => j.receiver);
  }
}

const joinText = (ceremony, receiver) => `zk-voting guardian\nelection ${ceremony}\nreceives with ${receiver}`;

/** A guardian's secrets, one file for each election. */
class Home {
  constructor(env, ceremony) {
    this.dir = env.GUARDIAN_HOME || path.join(homedir(), '.zk-voting', 'guardian');
    this.file = path.join(this.dir, `${ceremony.slice(2, 18)}.json`);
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
    const l1 = l1For(p, need(env, 'CLERK_PRIVATE_KEY'));
    await l1.send('registerL2', []);
    const l2Id = await l1.read('l2Count');
    for (let id = Number(l2Id); id > 0; id -= 1) {
      if ((await l1.read('getL2', [id])).admin === l1.account) return say(`L2 ${id} is yours. Set ROLLUP_L2_ID=${id}`);
    }
    throw new Error('the L2 was not found');
  }
  if (command === 'revert') {
    const l1 = l1For(await place(), need(env, 'OPERATOR_PRIVATE_KEY'));
    const { committed, finalized } = await l1.now();
    if (committed === finalized) return say('every batch is final');
    await l1.send('revertBatches', [l1.l2Id, BigInt(finalized)]);
    return say(`batches ${finalized + 1} to ${committed} are taken back`);
  }
  if (!dir) throw new Error('desk plan | join | deal | sign | create | roll | open | result FOLDER (or: desk register | revert)');
  const folder = new Folder(dir);
  const manifest = checkManifest(folder.manifest);

  if (command === 'plan') {
    const guardians = String(flags.guardians || '').split(',').map((a) => a.trim()).filter(Boolean);
    if (!guardians.every((a) => isAddress(a))) throw new Error('--guardians are Ethereum addresses');
    const plan = {
      ...(await place()),
      start: seconds(flags.start, '--start'),
      end: seconds(flags.end, '--end'),
      leastBallots: Number(flags['least-ballots'] || 10),
      threshold: Number(flags.threshold),
      guardians: guardians.map((a) => getAddress(a)).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)),
    };
    const n = plan.guardians.length;
    if (!(plan.threshold >= 2 && plan.threshold <= Math.min(8, n) && n <= 16)) throw new Error('2 to 8 guardians open the result, of at most 16');
    if (plan.leastBallots < 5) throw new Error('--least-ballots is at least 5');
    folder.write('plan.json', plan);
    return say(`Send the folder to the ${n} guardians. Each of them runs: desk join, desk deal, desk sign`);
  }

  const { plan } = folder;
  const questionSizes = manifest.questions.map((q) => q.options.length);
  const showPlan = () => {
    say(`${manifest.title}\n${manifest.questions.map((q) => `  ${q.text}\n${q.options.map((o) => `    - ${o}`).join('\n')}`).join('\n')}`);
    say(`  from ${new Date(plan.start * 1000).toISOString()} to ${new Date(plan.end * 1000).toISOString()}`);
    say(`  ${plan.threshold} of ${plan.guardians.length} guardians open the result, if there are at least ${plan.leastBallots} ballots`);
  };

  if (command === 'create' || command === 'roll') {
    const l1 = l1For(plan, need(env, 'CLERK_PRIVATE_KEY'));
    if (command === 'create') {
      const signed = folder.all('sign');
      const election = signed[0].election;
      if (signed.some((s) => JSON.stringify(s.election) !== JSON.stringify(election))) throw new Error('the guardians have signed different things; start again');
      await l1.send('createElection', [plan.l2Id, forAbi(election), signed.map((s) => s.signature)]);
      const count = (await l1.now()).elections;
      for (let id = count; id > 0; id -= 1) {
        if ((await l1.election(id)).configHash === election.configHash) {
          folder.write('election.json', { election: id });
          return say(`Election ${id} is on L1. Next: desk roll`);
        }
      }
      throw new Error('the election was not found');
    }
    const { election } = folder.json('election.json');
    if (!file) throw new Error('desk roll FOLDER ENTRIES');
    const entries = readFileSync(file, 'utf8').split(/\s+/).filter(Boolean).map((e) => e.toLowerCase());
    if (!entries.length || entries.some((e) => !/^0x[0-9a-f]{64}$/.test(e))) throw new Error('every line is an entry: 0x and 64 digits');
    if (new Set(entries).size !== entries.length) throw new Error('an entry is there twice');
    // In an order that says nothing about when somebody was put on the list.
    entries.sort();
    for (let at = 0; at < entries.length; at += PAGE * PAGES_PER_TX) {
      const part = entries.slice(at, at + PAGE * PAGES_PER_TX);
      await l1.send('registerVoters', [plan.l2Id, election, at / PAGE, `0x${part.map((e) => e.slice(2)).join('')}`]);
    }
    await untilKnown(env, election);
    await put(env, `elections/${election}/manifest`, folder.manifest);
    const dealings = folder.all('deal').map((d) => d.dealing);
    await put(env, `elections/${election}/ceremony`, JSON.stringify({ ceremony: folder.ceremony, dealings }));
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
  const account = privateKeyToAccount(need(env, 'GUARDIAN_PRIVATE_KEY'));
  const me = plan.guardians.indexOf(account.address) + 1;
  if (!me) throw new Error(`${account.address} is not a guardian of this election`);
  const { ceremony } = folder;
  const home = new Home(env, ceremony);
  const client = await nodeClient();
  const dealings = () => {
    const all = folder.all('deal').map((d) => d.dealing);
    // Everybody signs the same dealings, so nobody can have changed one on its way.
    if (JSON.stringify(all[me - 1]) !== JSON.stringify(home.read().dealing)) throw new Error('your own dealing was altered on its way; stop, and tell the others');
    return all;
  };

  if (command === 'join') {
    showPlan();
    const { receive, receiver } = client.call('guardianNew');
    home.create({ receive });
    folder.write(`join-${me}.json`, { receiver, signature: await account.signMessage({ message: joinText(ceremony, receiver) }) });
    return say(`You are guardian ${me}. Send join-${me}.json to the others. Keep ${home.file}: without it your part of the result is lost`);
  }
  if (command === 'deal') {
    const secret = home.read();
    const receivers = await folder.receivers();
    if (folder.has(`deal-${me}.json`) || secret.dealing) throw new Error('you have dealt already');
    const dealing = client.call('guardianDeal', { ceremony, from: me, threshold: plan.threshold, receivers });
    home.write({ ...secret, dealing });
    folder.write(`deal-${me}.json`, { dealing });
    return say(`Send deal-${me}.json to the others`);
  }
  if (command === 'sign') {
    showPlan();
    const { receive } = home.read();
    const { keys, digest } = client.call('guardianKeys', { ceremony, threshold: plan.threshold, dealings: dealings(), me, receive });
    const election = {
      configHash: sha256(folder.manifest),
      start: plan.start,
      end: plan.end,
      leastBallots: plan.leastBallots,
      questionSizes,
      jointKey: keys.jointKey.slice(2).match(/.{16}/g).map((x) => `0x${x}`),
      threshold: plan.threshold,
      guardians: plan.guardians,
      ceremony: digest,
    };
    const signature = await account.signTypedData(electionTypedData(plan, forAbi(election)));
    folder.write(`sign-${me}.json`, { election, signature });
    return say(`Your share of the key works. Send sign-${me}.json to the clerk`);
  }
  if (command === 'open') {
    const { election } = folder.json('election.json');
    const at = `${need(env, 'L2_OPERATOR').replace(/\/$/, '')}/v2/elections/${election}`;
    const said = await (await fetch(at)).json();
    if (!said.evidence) throw new Error('the election is not on L1 yet');
    // From L1, not from the operator: is it over, and what are its sums?
    const real = await onEthereum({ rpc: need(env, 'L1_RPC'), place: plan, election, number: said.number });
    if (real.configHash !== sha256(folder.manifest)) throw new Error('election.json is about another election');
    const { receive } = home.read();
    const { share } = client.call('guardianKeys', { ceremony, threshold: plan.threshold, dealings: dealings(), me, receive });
    const part = client.call('guardianOpen', { me, share, election, leastBallots: real.leastBallots, state: real.state, evidence: said.evidence });
    await put(env, `elections/${election}/shares`, JSON.stringify(part.share), 'POST');
    return say(`Your part of the result over ${part.ballots} ballots is with the operator`);
  }
  throw new Error(`there is no command ${command}`);
}

/** The JSON form of an election, as viem wants it. */
const forAbi = (e) => ({ ...e, jointKey: e.jointKey.map(BigInt) });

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
