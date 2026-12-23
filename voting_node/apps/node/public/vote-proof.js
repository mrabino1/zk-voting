/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * In-browser Groth16 for the vote circuit. The witness stays in this page.
 * snarkjs is loaded from this Node (`/vendor/snarkjs.min.js`), not a CDN.
 * wasm and zkey are loaded from `/zk/`, which serves `circuits/build` when
 * a dev setup has been run. Those keys are UNTRUSTED until a ceremony zkey
 * is swapped in. Missing keys fall back to a mock proof only on chain 31337.
 */

import { t } from "./i18n.js";

const LOCAL_DEV_CHAIN_ID = 31337;

/** Without the files under /zk/ (docs/CEREMONY.md) there is no proof, and a real chain takes no ballot without one. */
const unavailable = () =>
  Object.assign(new Error(t("vote.proofUnavailable", "This device could not make the proof that goes with your ballot, so nothing was sent. Load the page again. If it still fails, tell the election office.")), {
    code: "VOTE_PROOF_UNAVAILABLE",
  });

export function mockProofAllowedForChain(chainId) {
  return Number(chainId) === LOCAL_DEV_CHAIN_ID;
}

function mockProof(publicInputs) {
  return {
    mock: true,
    accept: true,
    a: ["0", "0"],
    b: [
      ["0", "0"],
      ["0", "0"],
    ],
    c: ["0", "0"],
    publicInputs,
  };
}

async function loadSnarkjs() {
  if (globalThis.snarkjs?.groth16?.fullProve) return globalThis.snarkjs;
  if (typeof document === "undefined") return null;
  await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/vendor/snarkjs.min.js";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("snarkjs failed to load"));
    document.head.appendChild(script);
  });
  return globalThis.snarkjs || null;
}

async function loadArtifacts() {
  const wasmUrl = "/zk/vote.wasm";
  const zkeyUrl = "/zk/vote.zkey";
  const [wasmRes, zkeyRes] = await Promise.all([fetch(wasmUrl), fetch(zkeyUrl)]);
  if (!wasmRes.ok || !zkeyRes.ok) return null;
  return {
    wasm: new Uint8Array(await wasmRes.arrayBuffer()),
    zkey: new Uint8Array(await zkeyRes.arrayBuffer()),
  };
}

/**
 * @param {{ witness?: object, publicInputs: unknown[], chainId?: number }} opts
 * witness is the snarkjs input (private values included). It is not returned.
 */
export async function proveVote({ witness, publicInputs, chainId } = {}) {
  const allowMock = mockProofAllowedForChain(chainId);
  try {
    const artifacts = witness ? await loadArtifacts() : null;
    const snarkjs = artifacts ? await loadSnarkjs() : null;
    if (artifacts && snarkjs?.groth16?.fullProve) {
      const { proof, publicSignals } = await snarkjs.groth16.fullProve(witness, artifacts.wasm, artifacts.zkey);
      return {
        mock: false,
        a: proof.pi_a.slice(0, 2),
        b: proof.pi_b.slice(0, 2),
        c: proof.pi_c.slice(0, 2),
        publicInputs: publicSignals,
        protocol: "groth16",
      };
    }
  } catch (err) {
    if (!allowMock) {
      console.warn("no proof was made in this browser:", err?.message || err);
      throw unavailable();
    }
  }
  if (!allowMock) {
    throw unavailable();
  }
  return mockProof(publicInputs);
}
