/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 * The client in Node: for guardians who prefer a terminal, for tools and for tests.
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

import { createBallotMaker } from './ballot.js';
import { openClient } from './wasm.js';

const wasm = fileURLToPath(new URL('./client.wasm', import.meta.url));

/** Has `npm run ballot:build` been run? */
export const clientBuilt = () => existsSync(wasm);

/** The client's functions in this thread: `newVoter`, `guardianDeal` and so on. */
export const nodeClient = () => openClient(readFileSync(wasm));

export const nodeBallotMaker = (options = {}) =>
  createBallotMaker({
    helpers: Math.max(1, availableParallelism() - 1),
    newWorker: () => new Worker(new URL('./worker.js', import.meta.url)),
    ...options,
  });
