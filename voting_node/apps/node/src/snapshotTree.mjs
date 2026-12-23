// NOT FOR PROFIT — civic public good, not a commercial product.
//
// Poseidon Merkle commitment of (address, voting power) at one Ethereum block.
// The hash is zk-voting.hash.poseidon-bn254-x5-t3-v1, the same HashLeftRight
// the civic vote circuit uses. Depth 16 matches circuits/weight_snapshot.circom.
//
// This is a membership argument, not a secret ballot. The address and the
// weight are public. The path is the witness. The Node checks it directly.
// There is no Groth16 ceremony for this circuit.

import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { F, poseidonHashLeftRight } = require('../../../packages/proof-helpers/poseidon.js');

export const SNAPSHOT_DEPTH = 16;
export const SNAPSHOT_SCHEME = 'zk-voting.hash.poseidon-bn254-x5-t3-v1';
export const WEIGHT_HOLD = 'balance_hold';
export const WEIGHT_VOTES = 'erc20_votes';

function hash(left, right) {
  return poseidonHashLeftRight(left, right);
}

export function snapshotZeros(depth = SNAPSHOT_DEPTH) {
  const zeros = [0n];
  for (let i = 0; i < depth; i += 1) zeros.push(hash(zeros[i], zeros[i]));
  return zeros;
}

export function addressToField(address) {
  const n = BigInt(address);
  if (n <= 0n || n >= F) throw new Error('address does not fit the poseidon field');
  return n;
}

export function weightToField(weight) {
  const n = typeof weight === 'bigint' ? weight : BigInt(weight);
  if (n < 0n || n >= F) throw new Error('weight does not fit the poseidon field');
  return n;
}

export function snapshotLeaf(address, weight) {
  return hash(addressToField(address), weightToField(weight));
}

export function compareAddresses(a, b) {
  const left = String(a).toLowerCase();
  const right = String(b).toLowerCase();
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function orderedRows(rows, depth) {
  const ordered = [...(rows || [])].sort((a, b) => compareAddresses(a.address, b.address));
  if (ordered.length > 2 ** depth) {
    const err = new Error(
      `${ordered.length} addresses have voting power and a snapshot holds at most ${2 ** depth}; set a higher minimum ballot weight`,
    );
    err.code = 'SNAPSHOT_TOO_LARGE';
    throw err;
  }
  for (let i = 1; i < ordered.length; i += 1) {
    if (compareAddresses(ordered[i - 1].address, ordered[i].address) === 0) {
      const err = new Error('duplicate delegate in snapshot');
      err.code = 'SNAPSHOT_DUPLICATE';
      throw err;
    }
  }
  return ordered;
}

/**
 * Every layer of the tree, one hash at a time: about two hashes per delegate. `yield`s now
 * and then, so a large snapshot can be built in slices without stopping the server.
 */
function* treeSteps(ordered, depth) {
  const zeros = snapshotZeros(depth);
  const layers = [[]];
  for (let i = 0; i < ordered.length; i += 1) {
    layers[0].push(snapshotLeaf(ordered[i].address, ordered[i].weight));
    if (i % 32 === 31) yield;
  }
  for (let level = 0; level < depth; level += 1) {
    const layer = layers[level];
    const next = [];
    for (let i = 0; i < layer.length; i += 2) {
      next.push(hash(layer[i], i + 1 < layer.length ? layer[i + 1] : zeros[level]));
      if (i % 64 === 62) yield;
    }
    layers.push(next);
  }
  const index = new Map(ordered.map((row, i) => [String(row.address).toLowerCase(), i]));
  return {
    depth,
    scheme: SNAPSHOT_SCHEME,
    root: layers[depth][0] ?? zeros[depth],
    leaves: layers[0],
    layers,
    ordered,
    index,
    zeros,
  };
}

/** Trees already built, by content. Every snapshot of a poll is asked for again and again. */
const TREES_KEPT = 32;
const trees = new Map();

function contentKey(ordered, depth) {
  const digest = createHash('sha256').update(`${depth}\n`);
  for (const row of ordered) digest.update(`${String(row.address).toLowerCase()} ${BigInt(row.weight)}\n`);
  return digest.digest('hex');
}

function keep(key, tree) {
  trees.delete(key);
  trees.set(key, tree);
  if (trees.size > TREES_KEPT) trees.delete(trees.keys().next().value);
  return tree;
}

/**
 * Poseidon Merkle tree over the sorted addresses, padded with zero subtrees. An empty
 * tree's root is the depth-16 zero hash, so nobody can prove a leaf.
 */
export function buildSnapshotTree(rows, depth = SNAPSHOT_DEPTH) {
  const ordered = orderedRows(rows, depth);
  const key = contentKey(ordered, depth);
  if (trees.has(key)) return keep(key, trees.get(key));
  const steps = treeSteps(ordered, depth);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return keep(key, step.value);
}

const building = new Map();

/** The same tree, built in slices of a few milliseconds. The server uses this one. */
export function prepareSnapshotTree(rows, depth = SNAPSHOT_DEPTH) {
  const ordered = orderedRows(rows, depth);
  const key = contentKey(ordered, depth);
  if (trees.has(key)) return Promise.resolve(keep(key, trees.get(key)));
  if (!building.has(key)) {
    const run = (async () => {
      const steps = treeSteps(ordered, depth);
      let started = Date.now();
      let step = steps.next();
      while (!step.done) {
        if (Date.now() - started > 15) {
          await new Promise((resolve) => setImmediate(resolve));
          started = Date.now();
        }
        step = steps.next();
      }
      return keep(key, step.value);
    })().finally(() => building.delete(key));
    building.set(key, run);
  }
  return building.get(key);
}

export function fieldToHex(value) {
  return `0x${BigInt(value).toString(16).padStart(64, '0')}`;
}

export function proofForAddress(rows, address) {
  const tree = buildSnapshotTree(rows);
  const index = tree.index.get(String(address).toLowerCase());
  if (index === undefined) return null;
  const pathElements = [];
  const pathIndices = [];
  for (let level = 0, i = index; level < tree.depth; level += 1, i = Math.floor(i / 2)) {
    const sibling = tree.layers[level][i % 2 === 0 ? i + 1 : i - 1] ?? tree.zeros[level];
    pathElements.push(sibling.toString());
    pathIndices.push(i % 2);
  }
  const row = tree.ordered[index];
  return {
    address: row.address,
    weight: String(row.weight),
    index,
    depth: tree.depth,
    scheme: tree.scheme,
    root: fieldToHex(tree.root),
    pathElements,
    pathIndices,
  };
}

export function verifySnapshotProof({ address, weight, pathElements, pathIndices, root }) {
  if (!Array.isArray(pathElements) || !Array.isArray(pathIndices)) return false;
  if (pathElements.length !== pathIndices.length || pathElements.length !== SNAPSHOT_DEPTH) return false;
  let current = snapshotLeaf(address, weight);
  for (let i = 0; i < pathElements.length; i += 1) {
    const bit = Number(pathIndices[i]);
    const sibling = BigInt(pathElements[i]);
    if (bit === 0) current = hash(current, sibling);
    else if (bit === 1) current = hash(sibling, current);
    else return false;
  }
  const expected = typeof root === 'bigint' ? root : BigInt(root);
  return current === expected;
}

export function snapshotRootOf(rows) {
  return fieldToHex(buildSnapshotTree(rows).root);
}

export function normalizeWeightSource(raw) {
  if (raw == null || raw === '' || raw === WEIGHT_HOLD) return WEIGHT_HOLD;
  if (raw === WEIGHT_VOTES) return WEIGHT_VOTES;
  const err = new Error('weightSource must be balance_hold or erc20_votes');
  err.code = 'INVALID_CHOICES';
  throw err;
}
