// NOT FOR PROFIT — civic public good, not a commercial product.
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { privateKeyToAccount } = require("viem/accounts");

const { ANVIL_DEV_KEYS, assertKeyAllowedOnChain, isAnvilDevKey, mockSettlementAllowed, readDeployment, rollupVersionOf } = require("..");
const install = require("../install.js");

test("the Anvil dev keys are the ten public mnemonic accounts", () => {
  assert.equal(ANVIL_DEV_KEYS.length, 10);
  assert.equal(privateKeyToAccount(ANVIL_DEV_KEYS[0]).address, "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
  assert.equal(privateKeyToAccount(ANVIL_DEV_KEYS[9]).address, "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720");
});

test("a dev key is refused off chain 31337", () => {
  assert.equal(isAnvilDevKey(ANVIL_DEV_KEYS[1].toUpperCase().replace("0X", "")), true);
  assert.doesNotThrow(() => assertKeyAllowedOnChain(ANVIL_DEV_KEYS[1], 31337));
  assert.throws(() => assertKeyAllowedOnChain(ANVIL_DEV_KEYS[1], 1, "ROLLUP_PRIVATE_KEY"), /ROLLUP_PRIVATE_KEY is a public Anvil dev key/);
  assert.doesNotThrow(() => assertKeyAllowedOnChain(`0x${"ab".repeat(32)}`, 1));
  assert.doesNotThrow(() => assertKeyAllowedOnChain("", 1));
});

test("readDeployment reads DeployLocal output and returns null when absent", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zkv-deploy-"));
  try {
    assert.equal(readDeployment(path.join(dir, "missing.json")), null);
    const file = path.join(dir, "local.json");
    fs.writeFileSync(file, JSON.stringify({ chainId: 31337, rollup: "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0", jurisdictionId: `0x${"12".repeat(32)}`, operator: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" }));
    const d = readDeployment(file);
    assert.equal(d.rollup, "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0");
    assert.equal(d.chainId, 31337);
    assert.equal(d.clerk, null);
    fs.writeFileSync(file, JSON.stringify({ chainId: 1 }));
    assert.throws(() => readDeployment(file), /no rollup address/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("mock settlement is allowed only on the local chain and the trusted testnets", () => {
  for (const id of [31337, "31337", 11155111, 560048]) assert.equal(mockSettlementAllowed(id), true, String(id));
  for (const id of [1, 10, 8453, 17000, 0, undefined]) assert.equal(mockSettlementAllowed(id), false, String(id));
});

test("readDeployment reads the rollup version: absent is v1, DeployV2 writes 2", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zkv-deploy-"));
  try {
    const file = path.join(dir, "local.json");
    const rollup = "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0";
    fs.writeFileSync(file, JSON.stringify({ chainId: 31337, rollup }));
    assert.equal(readDeployment(file).rollupVersion, 1);
    assert.equal(readDeployment(file).deployBlock, null);
    fs.writeFileSync(file, JSON.stringify({ chainId: 31337, rollup, rollupVersion: 2, trustedSettlement: true, deployBlock: 12 }));
    const d = readDeployment(file);
    assert.equal(d.rollupVersion, 2);
    assert.equal(d.trustedSettlement, true);
    assert.equal(d.deployBlock, 12);
    fs.writeFileSync(file, JSON.stringify({ chainId: 31337, rollup, rollupVersion: 3 }));
    assert.throws(() => readDeployment(file), /unknown rollupVersion 3/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rollupVersionOf: ROLLUP_VERSION, then the record, then the network, then 1", () => {
  assert.equal(rollupVersionOf({}), 1);
  assert.equal(rollupVersionOf({}, { rollupVersion: 2 }), 2);
  assert.equal(rollupVersionOf({}, null, { rollup: { version: 2 } }), 2);
  assert.equal(rollupVersionOf({ ROLLUP_VERSION: "1" }, { rollupVersion: 2 }), 1);
  assert.equal(rollupVersionOf({ ROLLUP_VERSION: " 2 " }), 2);
  assert.throws(() => rollupVersionOf({ ROLLUP_VERSION: "3" }), /ROLLUP_VERSION must be 1 or 2/);
});

test("ZK_VOTING_NETWORKS_FILE turns a network on by configuration, field by field", () => {
  const shipped = install.listNetworks({});
  const sepolia = shipped.find((n) => n.id === "sepolia");
  const mainnet = shipped.find((n) => n.id === "mainnet");
  assert.equal(mainnet.civicVotes.available, false, "nothing is audited, so mainnet is off");
  for (const n of shipped) assert.equal(n.rollup.version, 2, n.id);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zkv-nets-"));
  try {
    const file = path.join(dir, "networks.json");
    const rollup = "0x1111111111111111111111111111111111111111";
    fs.writeFileSync(
      file,
      JSON.stringify({
        networks: [
          { id: "sepolia", civicVotes: { available: true }, rollup: { address: rollup, deployBlock: 100 } },
          { id: "local-test", builtIn: false },
          { id: "own", name: "Our own chain", chainId: 4242, kind: "test", rollup: { address: rollup, version: 2 } },
        ],
      }),
    );
    const nets = install.listNetworks({ ZK_VOTING_NETWORKS_FILE: file });
    const s = nets.find((n) => n.id === "sepolia");
    assert.equal(s.civicVotes.available, true);
    assert.equal(s.civicVotes.note, sepolia.civicVotes.note, "unlisted fields are kept");
    assert.deepEqual(s.rollup, { address: rollup, deployBlock: 100, version: 2 });
    assert.equal(s.name, sepolia.name);
    assert.equal(nets.find((n) => n.id === "local-test").builtIn, true, "builtIn is not overridable");
    assert.equal(nets.find((n) => n.id === "own").chainId, 4242);
    fs.writeFileSync(file, "{");
    assert.throws(() => install.listNetworks({ ZK_VOTING_NETWORKS_FILE: file }), /not readable JSON/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("setup carries the network's rollup version to the containers", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zkv-install-"));
  try {
    install.writeVotingConfig(dir, {
      mode: "shared",
      network: "sepolia",
      chainId: 11155111,
      l1Rpc: "https://rpc.example",
      rollupAddress: "0x1111111111111111111111111111111111111111",
      rollupVersion: 2,
    });
    const { env } = install.installEnv({ INSTALL_DIR: dir });
    assert.equal(env.ROLLUP_VERSION, "2");
    assert.equal(install.installEnv({ INSTALL_DIR: dir, ROLLUP_VERSION: "1" }).env.ROLLUP_VERSION, "1", "the environment wins");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
