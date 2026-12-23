/**
 * @fileoverview Client constants for the one ZK-Voting L1 contract, ZkVotingRollup.
 *
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * The ABIs in ./abi are copied from the Foundry build by scripts/export-rollup-abi.mjs and
 * checked against it by test/abi.test.js. See smart-contracts/docs/ROLLUP.md.
 */

"use strict";

const ROLLUP_ABI = require("./abi/ZkVotingRollup.json");
const GUARDIANS_ABI = require("./abi/Guardians.json");
/** ZkVotingRollupV2 (docs/proposals/ROLLUP-V2.md): one contract for many L2s, FRI proofs. */
const ROLLUP_V2_ABI = require("./abi/ZkVotingRollupV2.json");

/** IZkVotingRollup.Status, in enum order. */
const ELECTION_STATUS = Object.freeze([
  "none",
  "keygen",
  "scheduled",
  "closing",
  "closed",
  "finalized",
  "withheld",
  "halted",
]);

/** Errors the rollup can raise, including those bubbled up from the Guardians library. */
const ERRORS_ABI = [...ROLLUP_ABI, ...GUARDIANS_ABI].filter((item) => item.type === "error");

const ELECTION_INFO_FIELDS = [
  "jurisdictionId",
  "configHash",
  "ballotSpecHash",
  "startTime",
  "cutoffTime",
  "createdAt",
  "optionCount",
  "questionStarts",
  "threshold",
  "guardianCount",
  "minBallots",
  "ballotCount",
  "status",
  "viaDesert",
  "clerk",
  "registrar",
  "officer",
  "jointKeyX",
  "jointKeyY",
];

/**
 * Normalize `election(id)` (a viem tuple object or array) into plain JSON-safe fields,
 * with `status` as a name from ELECTION_STATUS.
 */
function decodeElectionInfo(info) {
  const get = (name, i) => (Array.isArray(info) ? info[i] : info[name]);
  const out = {};
  ELECTION_INFO_FIELDS.forEach((name, i) => {
    const v = get(name, i);
    out[name] = typeof v === "bigint" ? (v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString()) : v;
  });
  const at = (name) => ELECTION_INFO_FIELDS.indexOf(name);
  out.status = ELECTION_STATUS[Number(get("status", at("status")))] || "none";
  out.jointKey = [String(get("jointKeyX", at("jointKeyX"))), String(get("jointKeyY", at("jointKeyY")))];
  // Options per question (BallotLayout.sol: bit i of questionStarts opens a question at option i).
  out.questionSizes = [];
  for (let i = 0; i < out.optionCount; i += 1) {
    if (i === 0 || (out.questionStarts >> i) & 1) out.questionSizes.push(0);
    out.questionSizes[out.questionSizes.length - 1] += 1;
  }
  delete out.jointKeyX;
  delete out.jointKeyY;
  return out;
}

/**
 * Anvil's dev keys (the public "test … junk" mnemonic, accounts 0–9). Anyone can sign with
 * them, so a key on this list is refused on any chain other than 31337.
 */
const ANVIL_DEV_KEYS = Object.freeze([
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
  "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e",
  "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356",
  "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97",
  "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6",
]);

const LOCAL_CHAIN_ID = 31337;

/**
 * Chains where the rollup may settle against MockBatchVerifier, matching
 * `ZkVotingRollup.mockVerifierAllowed`: the local chain, Sepolia and Hoodi. On a testnet
 * this is TRUSTED settlement (no validity proof), never a binding election.
 */
const TRUSTED_SETTLEMENT_CHAIN_IDS = Object.freeze([LOCAL_CHAIN_ID, 11155111, 560048]);

/**
 * Whether a ZkVotingRollup (v1) is from before December 2026. A site that is updated keeps the
 * contract it has, so everything has to go on working with it. Two things differ there: the batch
 * commitment leaves out the chain and the contract's address, and two calls do not name the
 * recipient of a disputed share (OLDER_ROLLUP_ABI).
 * @param {(functionName: string) => Promise<unknown>} read reads from the contract, with ROLLUP_ABI
 */
async function isOlderRollup(read) {
  try {
    await read("MIN_BALLOTS");
    return false;
  } catch (err) {
    if (/returned no data|reverted/i.test(String(err?.message))) return true;
    throw err;
  }
}

const OLDER_ROLLUP_ABI = Object.freeze([
  {
    type: "function",
    name: "revealShare",
    stateMutability: "nonpayable",
    inputs: [
      { name: "electionId", type: "uint32" },
      { name: "dealer", type: "uint8" },
      { name: "share", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "expireShareDispute",
    stateMutability: "nonpayable",
    inputs: [
      { name: "electionId", type: "uint32" },
      { name: "dealer", type: "uint8" },
    ],
    outputs: [],
  },
]);

/**
 * The built-in test chain (31337) makes a block only when somebody sends a transaction. In between
 * time stands still there, and no vote would ever start or end. Whoever runs votes calls this now
 * and then with the times (in seconds) that they wait for: it makes a block when one of them has
 * come since the last block, and otherwise one a minute. On other chains it does nothing.
 * @param {{ getBlock: Function, request: Function }} client a viem public client
 * @returns {Promise<boolean>} whether it has made one
 */
async function keepTime(client, { chainId, times, now = Date.now() / 1000 }) {
  if (Number(chainId) !== LOCAL_CHAIN_ID || !times.length) return false;
  const last = Number((await client.getBlock({ blockTag: "latest" })).timestamp);
  if (now - last < 60 && !times.some((t) => last < Number(t) && Number(t) <= now)) return false;
  await client.request({ method: "evm_mine", params: [] });
  return true;
}

function mockSettlementAllowed(chainId) {
  return TRUSTED_SETTLEMENT_CHAIN_IDS.includes(Number(chainId));
}

function isAnvilDevKey(key) {
  const k = String(key || "").trim().toLowerCase();
  return ANVIL_DEV_KEYS.includes(k.startsWith("0x") ? k : `0x${k}`);
}

/** Throw when a public dev key would sign on a chain other than the local one. */
function assertKeyAllowedOnChain(key, chainId, name = "key") {
  if (key && isAnvilDevKey(key) && Number(chainId) !== LOCAL_CHAIN_ID) {
    throw new Error(`${name} is a public Anvil dev key; it is allowed only on chain ${LOCAL_CHAIN_ID} (got ${chainId})`);
  }
}

/** Rollup contract generations this code knows: 1 `ZkVotingRollup`, 2 `ZkVotingRollupV2`. */
const ROLLUP_VERSIONS = Object.freeze([1, 2]);

/**
 * Read a deployment record written by DeployLocal.s.sol, Deploy.s.sol or DeployV2.s.sol
 * (`deployments/local.json`, `deployments/<chainId>.json`). A record without
 * `rollupVersion` is a v1 deployment.
 * @returns {null | { rollup: string, chainId: number, rollupVersion: number, trustedSettlement: boolean,
 *   deployBlock: number|null, l2Id: number|null, jurisdictionId: string|null, operator: string|null, clerk: string|null }}
 */
function readDeployment(file) {
  if (!file) return null;
  const fs = require("node:fs");
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw new Error(`cannot read deployment record ${file}: ${err.message}`);
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(raw.rollup || ""))) {
    throw new Error(`deployment record ${file} has no rollup address`);
  }
  const rollupVersion = raw.rollupVersion == null ? 1 : Number(raw.rollupVersion);
  if (!ROLLUP_VERSIONS.includes(rollupVersion)) {
    throw new Error(`deployment record ${file} has an unknown rollupVersion ${raw.rollupVersion}`);
  }
  return {
    rollup: raw.rollup,
    chainId: Number(raw.chainId),
    rollupVersion,
    trustedSettlement: raw.trustedSettlement === true,
    deployBlock: raw.deployBlock != null && Number.isSafeInteger(Number(raw.deployBlock)) ? Number(raw.deployBlock) : null,
    // v2: which L2 of the contract the record is about.
    l2Id: Number.isSafeInteger(Number(raw.l2Id)) && Number(raw.l2Id) > 0 ? Number(raw.l2Id) : null,
    jurisdictionId: raw.jurisdictionId || null,
    operator: raw.operator || null,
    clerk: raw.clerk || null,
  };
}

/**
 * Which rollup generation to drive: `ROLLUP_VERSION` (1 or 2) when set, else the deployment
 * record's `rollupVersion`, else a network's `rollup.version` from networks.json, else 1.
 * @param {Record<string, string|undefined>} env
 * @param {{ rollupVersion?: number } | null} [deployment] from readDeployment
 * @param {{ rollup?: { version?: number } } | null} [network] a networks.json entry
 */
function rollupVersionOf(env = {}, deployment = null, network = null) {
  const raw = String(env.ROLLUP_VERSION ?? "").trim();
  if (raw) {
    const v = Number(raw);
    if (!ROLLUP_VERSIONS.includes(v)) throw new Error(`ROLLUP_VERSION must be 1 or 2 (got ${raw})`);
    return v;
  }
  if (deployment?.rollupVersion) return Number(deployment.rollupVersion);
  if (network?.rollup?.version) return Number(network.rollup.version);
  return 1;
}

module.exports = {
  ROLLUP_ABI,
  ROLLUP_V2_ABI,
  ROLLUP_VERSIONS,
  rollupVersionOf,
  OLDER_ROLLUP_ABI,
  isOlderRollup,
  keepTime,
  GUARDIANS_ABI,
  ERRORS_ABI,
  ELECTION_STATUS,
  decodeElectionInfo,
  ANVIL_DEV_KEYS,
  LOCAL_CHAIN_ID,
  TRUSTED_SETTLEMENT_CHAIN_IDS,
  mockSettlementAllowed,
  isAnvilDevKey,
  assertKeyAllowedOnChain,
  readDeployment,
};
