#!/usr/bin/env node
// NOT FOR PROFIT — civic public good, not a commercial product.
// Run the L2 operator: follow ZkVotingRollup on L1, accept ballots, settle batches.
//
// Two opt-in flags, both off by default. They do not combine.
//   L2_ALLOW_DEGRADED=1            listen first, then retry init. /health is
//                                  "degraded" until the rollup is usable. This
//                                  path owns the process when the flag is on,
//                                  including safety failures that the standby
//                                  path would exit on.
//   L2_STANDBY_WHEN_UNCONFIGURED   only when L2_ALLOW_DEGRADED is off. Stay up
//                                  with /health status "standby" and do not
//                                  retry. Restart l2 after the rollup is fixed.
//                                  Safety refusals still exit.
// With both flags off, startup checks still exit the process.
//
// Environment:
//   L1_RPC                     L1 JSON-RPC (Anvil locally)
//   L1_RPC_AUTH_TOKEN          optional bearer token; empty sends no Authorization header
//   L1_CHAIN_ID                defaults to the RPC's chain id
//   ROLLUP_ADDRESS             ZkVotingRollup
//   ROLLUP_DEPLOYMENT_FILE     deployment record (DeployLocal output); fills ROLLUP_ADDRESS
//                              and L1_CHAIN_ID when they are unset
//   OPERATOR_PRIVATE_KEY       an operator registered with setOperator
//   L2_DATA_DIR                private operator state (default ./data)
//   L2_RPC_HOST / L2_RPC_PORT  API bind (default 127.0.0.1:8546)
//   L2_BATCH_SECONDS           how often the operator checks for work (default 10)
//   L2_BATCH_MAX_WAIT_SECONDS  how long ballots may wait for a fuller batch (default 0 on
//                              chain 31337, 600 elsewhere); each batch costs L1 gas
//   L2_BALLOT_TOKEN            bearer token the node uses to submit ballots
//   L2_ALLOW_DEGRADED          empty/false: this path is off. 1: stay up and retry
//   ZK_VOTING_ALLOW_MOCK_PROOFS=1  accept ballots without an eligibility proof (local only)
//   ROLLUP_V1_DEPLOYMENT_FILE  the record of an older ZkVotingRollup on the built-in chain, next to
//                              a v2 rollup: its votes go on here (ROLLUP_V1_L1_RPC: where it is,
//                              when that is not L1_RPC)
//   ROLLUP_VERSION             1 or 2; default: the deployment record's rollupVersion, else 1.
//                              2 runs the v2 operator on the Rust prover; v2/start.mjs lists its
//                              settings (docs/L2.md, "The v2 rollup")
//   L2_STANDBY_WHEN_UNCONFIGURED=true  opt-in, and only when L2_ALLOW_DEGRADED is off

import { createRequire } from 'node:module';
import { allowDegraded, startOperator, redactOperatorLog } from './boot.mjs';
import { redactL1RpcAuth } from '../l1RpcAuth.js';
import { createApi, createStandbyApi, openBallotsAllowed } from './server.mjs';

// Settings /setup saved on the shared install volume fill whatever the environment left
// empty (an explicit variable always wins). See packages/chain-client/install.js.
const install = createRequire(import.meta.url)('../../packages/chain-client/install.js');
const installed = install.applyInstallEnv(process.env);
if (installed.filled.length) {
  console.log(`l2 settings from setup (env still wins): ${installed.filled.sort().join(', ')}`);
}
// When /setup changes the voting mode, restart so the new settings apply. The container's
// restart policy brings the process straight back.
{
  const dir = install.installDir(process.env);
  if (dir) {
    const bootStamp = install.votingConfigStamp(dir);
    const timer = setInterval(() => {
      let now = bootStamp;
      try {
        now = install.votingConfigStamp(dir);
      } catch {
        return;
      }
      if (now !== bootStamp) {
        console.log('l2: its settings were changed in the browser; restarting to apply them');
        process.exit(0);
      }
    }, 5_000);
    timer.unref?.();
  }
}

// First line before loading l1.mjs (viem): names only, never RPC/key/token values.
{
  const has = (name) => (String(process.env[name] || '').trim() ? 'set' : 'unset');
  const names = ['L1_RPC', 'L1_RPC_AUTH_TOKEN', 'L1_CHAIN_ID', 'ROLLUP_ADDRESS', 'ROLLUP_DEPLOYMENT_FILE', 'OPERATOR_PRIVATE_KEY'];
  console.log(
    `zk-voting l2 starting: node ${process.version}, degraded mode ${allowDegraded(process.env) ? 'on' : 'off'},`,
    `standby flag ${has('L2_STANDBY_WHEN_UNCONFIGURED')},`,
    names.map((n) => `${n} ${has(n)}`).join(', '),
  );
}

if (allowDegraded(process.env)) {
  try {
    await startOperator({ env: process.env });
  } catch (err) {
    console.error('L2 operator failed to listen:', redactOperatorLog(err?.message || 'unknown error'));
    process.exit(2);
  }
} else {
  const env = process.env;
  const host = env.L2_RPC_HOST || '127.0.0.1';
  const port = Number(env.L2_RPC_PORT || 8546);
  const standbyAllowed = /^(1|true|yes|on)$/i.test(String(env.L2_STANDBY_WHEN_UNCONFIGURED || '').trim());
  const log = (...a) => console.log(new Date().toISOString(), ...a);

  /** A safety refusal: always exits, standby or not. */
  const refuse = (message) => {
    console.error(message);
    process.exit(2);
  };

  /** The rollup is not usable. Exit as before, or (opt-in) stay up in standby. */
  class Unusable extends Error {}
  const need = (name) => {
    if (!env[name]) throw new Unusable(`${name} is required`);
    return env[name];
  };

  const { assertKeyAllowedOnChain, mockSettlementAllowed, readDeployment, rollupVersionOf } = createRequire(import.meta.url)(
    '../../packages/chain-client/index.js'
  );
  const allowMockProofs = env.ZK_VOTING_ALLOW_MOCK_PROOFS === '1';
  let chainId = env.L1_CHAIN_ID ? Number(env.L1_CHAIN_ID) : null;

  async function start() {
    const { createL1, readL1ChainId } = await import('./l1.mjs');
    const { Operator } = await import('./operator.mjs');
    let deployment;
    try {
      deployment = readDeployment(env.ROLLUP_DEPLOYMENT_FILE);
    } catch (err) {
      throw new Unusable(err.message);
    }
    if (env.ROLLUP_DEPLOYMENT_FILE && !deployment) {
      throw new Unusable(`ROLLUP_DEPLOYMENT_FILE ${env.ROLLUP_DEPLOYMENT_FILE} does not exist yet`);
    }
    if (!env.ROLLUP_ADDRESS && deployment) env.ROLLUP_ADDRESS = deployment.rollup;

    const rpcUrl = need('L1_RPC');
    if (chainId == null) {
      try {
        chainId = Number(await readL1ChainId(rpcUrl, env));
      } catch (err) {
        throw new Unusable(`L1 chain id unavailable: ${err.shortMessage || err.message}`);
      }
    }
    try {
      assertKeyAllowedOnChain(env.OPERATOR_PRIVATE_KEY, chainId, 'OPERATOR_PRIVATE_KEY');
    } catch (err) {
      refuse(err.message);
    }
    if (allowMockProofs && !mockSettlementAllowed(chainId)) refuse('ZK_VOTING_ALLOW_MOCK_PROOFS is only for the local chain (31337) and trusted testnets (Sepolia 11155111, Hoodi 560048)');

    let rollupVersion;
    try {
      rollupVersion = rollupVersionOf(env, deployment);
    } catch (err) {
      throw new Unusable(err.message);
    }
    if (rollupVersion === 2) {
      need('ROLLUP_ADDRESS');
      const { startV2 } = await import('./v2/start.mjs');
      try {
        return await startV2({ env, chainId, privateKey: env.OPERATOR_PRIVATE_KEY || null, deployment, log });
      } catch (err) {
        throw new Unusable(`v2 rollup at ${env.ROLLUP_ADDRESS} is not usable: ${err.shortMessage || err.message}`);
      }
    }

    const l1 = createL1({ rpcUrl, chainId, rollup: need('ROLLUP_ADDRESS'), privateKey: need('OPERATOR_PRIVATE_KEY') });
    let operator;
    try {
      operator = await new Operator({
        l1,
        chainId,
        dataDir: env.L2_DATA_DIR || './data',
        allowMockProofs,
        batchMaxWaitSeconds:
          env.L2_BATCH_MAX_WAIT_SECONDS != null && env.L2_BATCH_MAX_WAIT_SECONDS !== ''
            ? Number(env.L2_BATCH_MAX_WAIT_SECONDS)
            : chainId === 31337
              ? 0
              : 600,
        log,
      }).init();
    } catch (err) {
      if (!standbyAllowed) throw err;
      throw new Unusable(`rollup at ${l1.address} is not usable: ${err.shortMessage || err.message}`);
    }

    let mock;
    try {
      mock = await l1.isMockVerifier();
    } catch (err) {
      if (!standbyAllowed) throw err;
      throw new Unusable(`cannot read the rollup's batch verifier: ${err.shortMessage || err.message}`);
    }
    if (!mock) throw new Unusable('This operator has no batch prover yet; it can only settle against MockBatchVerifier.');
    return { l1, operator };
  }

  /**
   * The first rollup on the built-in chain, for the votes that a site has put there before it
   * moved to the second. Nothing new goes there.
   */
  async function startOlder() {
    const record = readDeployment(env.ROLLUP_V1_DEPLOYMENT_FILE);
    if (record?.rollupVersion !== 1) return null;
    const { createL1 } = await import('./l1.mjs');
    const { Operator } = await import('./operator.mjs');
    const { l1Rpc, privateKey } = install.olderRollup(env, record, 'operator');
    const l1 = createL1({ rpcUrl: l1Rpc, chainId: 31337, rollup: record.rollup, privateKey });
    return new Operator({ l1, chainId: 31337, dataDir: env.L2_DATA_DIR || './data', allowMockProofs: true, batchMaxWaitSeconds: 0, log }).init();
  }

  const older = await startOlder().catch((err) => {
    console.error('the first rollup is not usable:', redactL1RpcAuth(err.shortMessage || err.message, env));
    return null;
  });
  if (older) log(`votes on the first rollup go on at ${older.l1.address}`);

  let started = null;
  /** Why the rollup for new votes is not usable, when only the older one is. */
  let waitsFor = null;
  try {
    started = await start();
  } catch (err) {
    if (!(err instanceof Unusable)) {
      console.error('L2 startup failed:', redactOperatorLog(err?.message || 'unknown error', env));
      throw err;
    }
    const reason = redactL1RpcAuth(err.message, env);
    if (!standbyAllowed && !older) refuse(reason);
    waitsFor = reason;
    // Standby: liveness only. No Operator, no batch loop, no L1 writes.
    console.error(`L2 STANDBY (not ready): ${reason}`);
    console.error(
      install.installDir(env)
        ? 'L2 STANDBY: no ballots are accepted and nothing is sent to L1. Choose where civic votes are counted on the /setup page; l2 restarts by itself when you save.'
        : 'L2 STANDBY: no ballots are accepted and nothing is sent to L1. Fix the rollup settings and restart l2.',
    );
    if (!older) {
      createStandbyApi({ reason, chainId: Number.isFinite(chainId) ? chainId : null, rollup: env.ROLLUP_ADDRESS || null }).listen(
        port,
        host,
        () => log(`L2 operator in STANDBY on http://${host}:${port} (/health answers status "standby")`),
      );
    }
    if (install.installDir(env) && (env.ROLLUP_ADDRESS || env.ROLLUP_DEPLOYMENT_FILE)) {
      // It is set up, so this may pass: a chain that is starting, a network that is down. The
      // container's restart policy starts this process again.
      const minutes = older ? 10 : 1;
      console.error(`L2 STANDBY: trying again in ${minutes} min`);
      setTimeout(() => process.exit(0), minutes * 60_000);
    }
  }

  const operators = [started?.operator, older].filter(Boolean);
  if (operators.length) {
    const openBallots = () => openBallotsAllowed({ host, chainId });
    if (!env.L2_BALLOT_TOKEN && !openBallots()) {
      console.error('L2_BALLOT_TOKEN is not set: no ballots will be accepted. Set the same value for the node and the operator.');
    }
    createApi(started?.operator ?? null, { ballotToken: env.L2_BALLOT_TOKEN, openBallots, older, waitsFor }).listen(port, host, () => {
      console.log(`L2 operator for ${operators.map((op) => op.l1.address).join(' and ')} on http://${host}:${port}`);
    });

    const interval = Math.max(1, Number(env.L2_BATCH_SECONDS || 10)) * 1000;
    setInterval(() => {
      for (const op of operators) {
        op.tick().catch((err) => console.error('batch failed:', redactL1RpcAuth(err.shortMessage || err.message, env)));
      }
    }, interval);
  }
}
