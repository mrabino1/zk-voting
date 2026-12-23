/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * The ballot page's flow, as plain data so it can be tested without a browser:
 * which path a ballot takes (civic vote on L1, poll on this node, or a sample),
 * the steps a voter walks through, and what still blocks a live ballot.
 */

import { electionTypeNameOf } from "./election-type-ui.js";
import { isDeviceVote } from "./ballot-v2.js";
import { t } from "./i18n.js";
import { isRollupVote } from "./rollup-vote.js";

/**
 * How this ballot is counted. A civic vote is encrypted to the guardians and only the final
 * sum is decrypted on L1; a poll is counted by this node and may show interim results.
 */
export function ballotPath(election, source) {
  if (source === "sample") {
    return {
      kind: "sample",
      title: t("vote.sampleBallot"),
      body: t("vote.care.sampleBody", "Practice only. Nothing you mark here is counted."),
    };
  }
  if (isDeviceVote(election)) return { kind: "civic", title: t("vote.device.pathTitle"), body: t("vote.device.pathBody") };
  if (isRollupVote(election)) {
    return {
      kind: "civic",
      title: t("vote.care.civicTitle", "Civic vote, counted on Ethereum"),
      body:
        t("vote.care.civicBody", "Your ballot is closed in this browser, and nobody ever opens it. When the vote has ended, the guardians open only the total, and Ethereum checks it."),
    };
  }
  if (electionTypeNameOf(election) === "vote") {
    return {
      kind: "civic-draft",
      title: t("vote.care.draftTitle", "Civic vote, not open yet"),
      body: t("vote.care.draftBody", "The election office is still preparing this vote. When it opens, your ballot is closed in this browser, and only the total of all is ever opened."),
    };
  }
  return {
    kind: "poll",
    title: t("vote.care.pollTitle", "Poll, counted on this site"),
    body:
      t("vote.care.pollBody", "Your ballot is closed in this browser and counted on this site. A poll can show how it stands while it runs, and whoever runs the site holds the key. So it is not as secret as a civic vote."),
  };
}

const STEP_ORDER = ["ballot", "pin", "passkey", "receipt"];

/**
 * The voter's steps. `step` is the page step ("ballot", "pin" or "receipt"); `busy` on the
 * PIN step means the passkey and relay are running. Without a PIN (a signed-out sample) the
 * PIN step is left out.
 */
export function voteSteps(step, { busy = false, withPin = true } = {}) {
  const labels = {
    ballot: t("vote.care.stepMark", "Choose"),
    pin: t("vote.care.stepPin", "Tap your PIN"),
    passkey: t("vote.care.stepPasskey", "Confirm with your passkey"),
    receipt: t("vote.care.stepReceipt", "Keep your receipt"),
  };
  let current = step === "receipt" ? "receipt" : step === "pin" ? (busy ? "passkey" : "pin") : busy ? "passkey" : "ballot";
  const order = STEP_ORDER.filter((s) => withPin || s !== "pin");
  if (!order.includes(current)) current = "ballot";
  const at = order.indexOf(current);
  return order.map((id, i) => ({ id, label: labels[id], state: i < at ? "done" : i === at ? "current" : "todo" }));
}

/**
 * What still has to happen before a live ballot can be cast, in the order a voter does it.
 * An empty list means the ballot can go. A sample ballot is never blocked.
 */
export function voteBlockers({ source, signedIn, pinBound, publicRecord, electionId, election = null }) {
  if (source === "sample") return [];
  const out = [];
  const register = `/register${electionId != null ? `?election=${encodeURIComponent(electionId)}` : ""}`;
  if (isDeviceVote(election)) {
    // The device proves that somebody on the roll votes. The site need not know who, so nobody
    // has to sign in. It can only say if somebody who is signed in is not on the roll.
    const stage = election.me?.rollStage;
    if (stage && !["on_l1", "waiting_l1", "approved"].includes(stage)) {
      out.push({ id: "roll", text: t("vote.device.notRegistered"), href: register, cta: t(`civicRoll.stage.${stage}`) });
    }
    return out;
  }
  if (!signedIn) {
    out.push({ id: "signin", text: t("vote.signInFirst", "Sign in."), href: "/signin", cta: t("signin.signIn") });
  }
  if (!publicRecord) {
    out.push({ id: "passkey", text: t("vote.makePasskey", "Make a passkey on this device."), href: register, cta: t("chrome.navRegister") });
  } else if (publicRecord.staleWrap) {
    out.push({
      id: "passkey",
      text: t("vote.oldPasskey", "The passkey on this device is from an old version. Make a new one on the registration page."),
      href: register,
      cta: t("passkey.reset", "Make a new passkey"),
    });
  }
  if (signedIn && !pinBound) {
    out.push({ id: "pin", text: t("vote.setPin", "Set a vote PIN. You tap it when you hand in your ballot."), href: "/register", cta: t("vote.setPinButton", "Set vote PIN") });
  }
  return out;
}
