// NOT FOR PROFIT — civic public good, not a commercial product.
// A whole installation for tests of civic votes on ZkVotingRollupV2: a chain, the contracts, the
// L2 operator with the real prover, and the site. All clocks go together. The verifiers on L1
// believe everybody, so nothing is proved but the voters' ballots, and those really are.

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../src/server.mjs';

let helpers = null;
try {
  helpers = await import('../../../l2/rollup/test/helpers/v2.mjs');
} catch {
  /* the L2 workspace is not here */
}
/** Why these tests cannot run here, or false. */
export const skipCivic = helpers ? helpers.skipV2 : 'the L2 workspace is not here';

export async function until(f, what = 'it', { tries = 300, ms = 100 } = {}) {
  let last;
  for (let i = 0; i < tries; i += 1) {
    last = await f();
    if (last) return last;
    await new Promise((r) => setTimeout(r, ms));
  }
  throw new Error(`waited too long for ${what}`);
}

/** @param {{ rollLeadSeconds?: number, site?: object }} [options] `site`: more for createApp */
export async function startCivicWorld({ rollLeadSeconds = 600, site = {} } = {}) {
  const { CLERK_KEY } = await import('../../../l2/rollup/test/helpers/anvil.mjs');
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zkv-civic-'));
  const chain = await helpers.startWorld();
  const operator = await chain.operator();
  const clock = { ahead: 0 };
  const rollup = {
    version: 2,
    l1Rpc: chain.anvil.rpcUrl,
    chainId: 31337,
    address: chain.place.rollup,
    l2Id: chain.place.l2Id,
    privateKey: CLERK_KEY,
    l2Url: operator.url,
    authToken: '',
    rollLeadSeconds,
    browserRpcs: [],
    relay: null,
  };
  const start = async (more = {}) => {
    const created = await createApp({
      dataDir,
      allowDevLogin: true,
      adminHandle: 'admin',
      quiet: true,
      port: 0,
      allowMockProofs: false,
      useMockVerifier: false,
      nowFn: () => Math.floor(Date.now() / 1000) + clock.ahead,
      rollup,
      ...site,
      ...more,
    });
    created.rollup.second.log = (line) => lines.push(line);
    const server = await new Promise((resolve, reject) => {
      const s = created.app.listen(0, '127.0.0.1', () => resolve(s));
      s.on('error', reject);
    });
    return { created, server };
  };
  const lines = [];
  let { created, server } = await start();

  // What the containers do every few seconds.
  let on = true;
  const loop = async (f) => {
    while (on) {
      await f().catch((err) => lines.push(`tick: ${err.message}`));
      await new Promise((r) => setTimeout(r, 150));
    }
  };
  const loops = [loop(() => operator.op.tick()), loop(() => created.rollup.tick())];

  const world = {
    chain,
    operator,
    clock,
    lines,
    rollup,
    get base() {
      return `http://localhost:${server.address().port}`;
    },
    get created() {
      return created;
    },
    /** Moves the time for the chain, the site and the browsers alike. */
    async later(seconds) {
      clock.ahead += seconds;
      await chain.anvil.warp(seconds);
    },
    /** Signs somebody in, without a browser. */
    async person(handle) {
      const res = await fetch(`${world.base}/api/auth/dev-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle }) });
      const cookie = res.headers.getSetCookie()[0].split(';')[0];
      const call = async (method, url, body) => {
        const answer = await fetch(world.base + url, { method, headers: { 'content-type': 'application/json', cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        const text = await answer.text();
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* a page */
        }
        return { status: answer.status, json, text };
      };
      return {
        handle,
        cookie,
        call,
        async api(method, url, body) {
          const { status, json, text } = await call(method, url, body);
          assert.ok(status < 400, `${method} ${url}: ${status} ${text.slice(0, 300)}`);
          return json;
        },
      };
    },
    /** The site stops and comes back with what it had saved. */
    async restart(more) {
      await new Promise((r) => {
        server.closeAllConnections();
        server.close(r);
      });
      ({ created, server } = await start(more));
    },
    async close() {
      on = false;
      await Promise.all(loops);
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await chain.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
  return world;
}
