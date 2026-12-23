/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 * One worker of `ballot.js`: it has a client of its own and does what it is asked, in order.
 * Works as a browser's module worker and as a Node worker thread.
 */

import { INTEGRITY } from './integrity.js';
import { openClient } from './wasm.js';

const node = typeof process !== 'undefined' && process.versions?.node ? await import('node:worker_threads') : null;
const port = node ? node.parentPort : globalThis;

const listen = (f) => (node ? port.on('message', f) : port.addEventListener('message', (e) => f(e.data)));

async function load() {
  const url = new URL('./client.wasm', import.meta.url);
  // The browser refuses a file with another hash.
  if (!node) return openClient(fetch(url, { integrity: INTEGRITY }));
  return openClient(await (await import('node:fs/promises')).readFile(url));
}
const client = load();
client.catch(() => {}); // told to whoever asks first

listen(async ({ id, op, args }) => {
  try {
    const value = await (await client)[op](...args);
    port.postMessage({ id, value }, value instanceof Uint8Array ? [value.buffer] : []);
  } catch (err) {
    port.postMessage({ id, error: String(err?.message || err) });
  }
});
