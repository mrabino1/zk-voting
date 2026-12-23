// NOT FOR PROFIT — civic public good, not a commercial product.
"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const { isOlderRollup, keepTime } = require("..");

function chain(last) {
  const mined = [];
  return {
    mined,
    getBlock: async () => ({ timestamp: BigInt(last) }),
    request: async ({ method }) => mined.push(method),
  };
}

test("time passes on the built-in test chain while a vote waits for it, and only there", async () => {
  const blocks = async (chainId, last, now, times) => {
    const c = chain(last);
    assert.equal(await keepTime(c, { chainId, times, now }), c.mined.length > 0);
    return c.mined;
  };
  assert.deepEqual(await blocks(31337, 1000, 1010, [1005, 9000]), ["evm_mine"], "a start has come since the last block");
  assert.deepEqual(await blocks(31337, 1000, 1010, [1010]), ["evm_mine"], "to the second");
  assert.deepEqual(await blocks(31337, 1000, 1010, [900, 1000, 1011]), [], "nothing has come");
  assert.deepEqual(await blocks(31337, 1000, 1060, [9000]), ["evm_mine"], "once a minute for whatever else waits");
  assert.deepEqual(await blocks(31337, 1000, 9000, []), [], "no vote, no blocks: the chain's file would grow for nothing");
  assert.deepEqual(await blocks(31337, 5000, 1010, [1005]), [], "a chain whose clock was moved ahead is left alone");
  assert.deepEqual(await blocks(1, 1000, 9000, [1005]), [], "never on another chain");
  assert.deepEqual(await blocks("11155111", 1000, 9000, [1005]), []);
});

test("a contract from before December 2026 is recognised, and no answer is no answer", async () => {
  const says = (message) => async () => {
    throw new Error(message);
  };
  assert.equal(await isOlderRollup(async () => 5), false);
  assert.equal(await isOlderRollup(says('The contract function "MIN_BALLOTS" reverted.')), true);
  assert.equal(await isOlderRollup(says('The contract function "MIN_BALLOTS" returned no data ("0x").')), true);
  await assert.rejects(isOlderRollup(says("HTTP request failed.")), /HTTP/);
});
