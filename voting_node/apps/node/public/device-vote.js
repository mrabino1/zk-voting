/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * The ballot page's part for a vote on ZkVotingRollupV2 (packages/ballot/booth.js does the work).
 * The voter's own device asks Ethereum about the vote, encrypts the choices to the guardians,
 * and proves that somebody on the roll makes this ballot, once, without saying who. So this page
 * sends no vote PIN and no session with it: the site never learns who votes when.
 */

import { createBallotMaker } from "../../../packages/ballot/ballot.js";
import { openBooth } from "../../../packages/ballot/booth.js";
import { choicesOf, sameQuestions } from "./ballot-v2.js";
import { programError } from "./errors.js";
import { regionTag, t } from "./i18n.js";
import { voterKeys } from "./voter-key.js";

const text = (key, vars) => t(`vote.device.${key}`, vars);
const absolute = (url) => new URL(url, location.href).href;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const BEGIN = "-----BEGIN ZK-VOTING BALLOT RECEIPT-----";
const END = "-----END ZK-VOTING BALLOT RECEIPT-----";

/** A receipt as text: enough to look the ballot up on Ethereum, on this site or any other. */
export function receiptText(r) {
  return [
    BEGIN,
    `vote: ${r.vote}`,
    `ethereum: chain ${r.place.chainId}, contract ${r.place.rollup}, L2 ${r.place.l2Id}, election ${r.election}`,
    `ballot: ${r.nullifier}`,
    END,
  ].join("\n");
}

/** Reads such a text; null when it is another kind of receipt. */
export function readReceipt(proof) {
  const m = new RegExp(
    `${BEGIN}\\s+vote: (\\S+)\\s+ethereum: chain (\\d+), contract (0x[0-9a-fA-F]{40}), L2 (\\d+), election (\\d+)\\s+ballot: (0x[0-9a-f]{16})\\s+${END}`,
  ).exec(String(proof || ""));
  return m && { vote: m[1], place: { chainId: Number(m[2]), rollup: m[3], l2Id: Number(m[4]) }, election: Number(m[5]), nullifier: m[6] };
}

/** Where a vote takes place, from this site. */
async function boothOf(api, electionId, maker) {
  const b = await api(`/api/elections/${encodeURIComponent(electionId)}/rollup/booth`, { credentials: "omit" });
  const booth = await openBooth({
    place: b.place,
    rpc: b.rpc.map(absolute),
    operator: absolute(b.operator),
    relay: b.relay,
    election: b.election,
    maker,
  });
  return { booth, place: b.place, election: b.election, relay: Boolean(b.relay) };
}

/** Is this ballot on Ethereum? The device gets the list of all ballots and looks for its own. */
export async function isCounted(api, receipt) {
  const { booth, place, election } = await boothOf(api, receipt.vote, null);
  const same = place.chainId === receipt.place.chainId && place.rollup.toLowerCase() === receipt.place.rollup.toLowerCase() && place.l2Id === receipt.place.l2Id;
  if (!same || election !== receipt.election) throw new Error(text("otherPlace"));
  return booth.counted(receipt.nullifier);
}

/**
 * Gets ready for one ballot. The heavy part starts at once, while the voter reads the questions.
 * @param {{ api: Function, election: object, onChange: (said: { phase: string, share?: number }) => void }} what
 */
export function openDeviceVote({ api, election, onChange }) {
  let phase = "preparing";
  const tell = (next, share) => {
    phase = next;
    onChange({ phase, share });
  };
  queueMicrotask(() => tell(phase));
  const maker = createBallotMaker({ onProgress: (share) => (phase === "preparing" || phase === "making") && onChange({ phase, share }) });
  let closed = false;

  // Right after the start the roll may still be on its way into a batch. The page waits for it.
  const opened = (async () => {
    for (;;) {
      try {
        const found = await boothOf(api, election.id, maker);
        if (!sameQuestions(found.booth.manifest, election)) throw Object.assign(new Error(text("otherQuestions")), { final: true });
        return found;
      } catch (err) {
        if (err.final || closed) throw err;
        onChange({ phase: "waiting", reason: err.message });
        await sleep(4000);
      }
    }
  })();
  opened.catch(() => {});
  const ready = Promise.all([opened, maker.ready]).then(([found]) => {
    if (phase === "preparing") tell("ready");
    return found;
  });
  ready.catch(() => {});

  return {
    ready,
    /**
     * Votes. The passkey is asked first, in the turn of the click.
     * @param {{ answers: object[], questions: object[], passkeys: string[] }} what
     * @returns {Promise<object>} the receipt, for this device to keep
     */
    async vote({ answers, questions, passkeys }) {
      const choices = choicesOf(answers, questions);
      const keys = await voterKeys(election.id, { passkeys });
      tell("preparing");
      const { booth, place, election: number, relay } = await ready;
      let mine = null;
      for (const k of keys) if (!mine && (await booth.onRoll(k.entry))) mine = k;
      if (!mine) throw Object.assign(new Error(text("notOnRoll")), { code: "NOT_ON_ROLL" });
      const receipt = (nullifier, more = {}) => ({ device: true, accepted: true, vote: String(election.id), place, election: number, nullifier, status: "sent", at: new Date().toISOString(), by: expectedBy(booth.wait), ...more });
      tell("making", 0);
      try {
        // Making and sending are one step for the booth; the progress ends when it is made.
        const watch = setInterval(() => booth.ballot() && phase === "making" && tell(relay ? "relay" : "sending"), 200);
        const { nullifier } = await booth.vote({ secret: mine.secret, choices }).finally(() => clearInterval(watch));
        return receipt(nullifier);
      } catch (err) {
        // The same person's ballot has arrived already, from this page or another device. A second
        // one never counts, and the receipt of the first is known: it belongs to the person.
        if (/has voted/.test(err.message) && booth.ballot()) return receipt(booth.ballot().nullifier, { earlier: true });
        throw programError(err);
      } finally {
        tell("ready");
      }
    },
    close() {
      closed = true;
      maker.close();
    },
  };
}

/**
 * A ballot waits for others, because Ethereum checks many of them at the price of one. Then its
 * batch needs a proof: at most so long, in seconds.
 */
const PROOF_TIME = 30 * 60;

/** Until when a ballot that is sent now should be on Ethereum. */
export const expectedBy = (wait, now = Date.now()) => new Date(now + ((Number(wait) || 0) + PROOF_TIME) * 1000).toISOString();

/** The same of a receipt; those from before this was written down waited ten minutes at most. */
const dueAt = (receipt) => Date.parse(receipt.by) || Date.parse(receipt.at) + PROOF_TIME * 1000;

/** What a page says about a ballot that is not there yet. */
function onItsWay(receipt) {
  const by = dueAt(receipt);
  if (!(by - Date.parse(receipt.at) > (PROOF_TIME + 900) * 1000)) return text("notYet");
  return text("notYetBy", { time: new Intl.DateTimeFormat(regionTag(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(by)) });
}

/** What the page says while the device works. */
export function progressBar(h, said) {
  if (!said || said.phase === "ready") return null;
  const share = said.phase === "making" || said.phase === "preparing" ? Math.round(100 * (said.share || 0)) : null;
  return h(
    "div",
    { class: "device-progress", role: "status", "data-phase": said.phase },
    h("p", { text: text(`phase_${said.phase}`) }),
    share == null ? h("progress", { max: "100" }) : h("progress", { max: "100", value: String(share) }),
  );
}

/**
 * The receipt on the ballot page. It looks at Ethereum by itself until the ballot is there. With
 * `again`, somebody whose ballot does not get there can make it once more, because the operator
 * may have lost its files: only one ever counts.
 */
export function deviceReceipt(h, { receipt, api, announce, copyText, save, paint, again = null }) {
  const proof = receiptText(receipt);
  if (receipt.status !== "counted" && !receipt.watching) {
    // Kept out of what is saved: a page that is opened again starts to look again.
    Object.defineProperty(receipt, "watching", { value: true, enumerable: false, configurable: true });
    (async () => {
      for (let i = 0; i < 400; i += 1) {
        const there = await isCounted(api, receipt).catch(() => false);
        if (there) {
          receipt.status = "counted";
          save(receipt);
          announce(text("isCounted"));
          paint();
          return;
        }
        await sleep(i < 20 ? 5_000 : 30_000);
      }
    })();
  }
  const row = (label, value) => h("li", {}, h("span", { class: "lbl", text: label }), h("span", { class: "hex", text: String(value) }));
  return h(
    "section",
    { class: "receipt", "aria-labelledby": "receipt-heading", "data-counted": receipt.status === "counted" ? "yes" : "no" },
    h("h2", { id: "receipt-heading", text: text(receipt.status === "counted" ? "receiptCounted" : "receiptSent") }),
    receipt.earlier ? h("p", { class: "notice", text: text("earlier") }) : null,
    h("p", { text: receipt.status === "counted" ? text("isCounted") : onItsWay(receipt) }),
    again && receipt.status !== "counted" && Date.now() > dueAt(receipt)
      ? h("div", { class: "notice notice-warn" }, h("p", { text: text("late") }), h("div", { class: "cluster" }, h("button", { class: "btn btn-secondary", type: "button", text: text("again"), onClick: again })))
      : null,
    h("p", { text: text("receiptWhat") }),
    h(
      "ul",
      { class: "meta-list" },
      row(text("ballotNumber"), receipt.nullifier),
      row(text("onEthereum"), text("where", { ...receipt.place, election: receipt.election })),
    ),
    h("label", { class: "field", for: "receipt-proof-copy" }, text("copyLabel")),
    h("textarea", { id: "receipt-proof-copy", class: "proof-paste", readOnly: true, rows: 6, value: proof }),
    h("div", { class: "cluster" }, h("button", { class: "btn", type: "button", text: text("copy"), onClick: () => copyText(proof, announce) })),
  );
}
