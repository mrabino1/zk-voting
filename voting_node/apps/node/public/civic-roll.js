/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * The voter's side of the civic roll (src/civicRoll.mjs):
 *   - an honest status line: on the roll on L1, approved and waiting for L1, or too late;
 *   - "I lost my device": email code + new passkey → a request an officer approves;
 *   - roll carry-over opt-in, the cancelled-election notice, and re-casting a ballot the
 *     batch rejected. Nothing here reads or shows a choice.
 */

import { errorText } from "./errors.js";
import { isDeviceVote } from "./ballot-v2.js";
import { t } from "./i18n.js";

const STAGES = ["on_l1", "waiting_l1", "approved", "pending", "too_late", "not_admitted", "closed", "disqualified", "not_registered"];

/** The status line for GET /api/elections/:id `me`. A vote on ZkVotingRollupV2 has some words of its own. */
export function rollStageText(me, { formatTime = (s) => new Date(Number(s) * 1000).toLocaleString(), election = null } = {}) {
  const stage = STAGES.includes(me?.rollStage) ? me.rollStage : me?.registered ? "approved" : me?.pending ? "pending" : "not_registered";
  const when = me?.rollClosesAt ? formatTime(me.rollClosesAt) : "";
  const own = isDeviceVote(election) && ["on_l1", "waiting_l1", "approved"].includes(stage);
  return t(`civicRoll.${own ? "stageV2" : "stage"}.${stage}`, { when });
}

const ERROR_CODES = [
  "ROLL_CLOSED",
  "ROLL_FROZEN",
  "ELECTION_CANCELLED",
  "RECOVERY_CODE_BAD",
  "RECOVERY_CODE_EXPIRED",
  "SAME_COMMITMENT",
  "NOT_ON_ROLL",
  "REQUEST_PENDING",
  "BALLOT_LOCKED",
  "START_PASSED",
  "VOTE_PASS_ALREADY_ISSUED",
];

/** A known error code in the voter's language; otherwise the node's message. */
export function rollErrorText(err) {
  const code = err?.data?.code || err?.code;
  if (code && ERROR_CODES.includes(code)) return t(`civicRoll.errors.${code}`);
  return errorText(err, t("civicRoll.errors.generic"));
}

/** Banner for a cancelled election (vote and results pages). */
export function cancelledNotice(h, election) {
  if (!election?.cancelled) return null;
  return h(
    "div",
    { class: "notice notice-error", role: "alert", "data-cancelled": "" },
    h("p", {}, h("strong", { text: t("civicRoll.cancelled.title") })),
    h("p", { text: t("civicRoll.cancelled.reason", { reason: election.cancelled.reason || "" }) }),
    h("p", { text: t("civicRoll.cancelled.noVoting") })
  );
}

/** A ballot the batch rejected can be cast again under the same nullifier. */
export function canRecast(receipt) {
  return Boolean(receipt?.rollup) && receipt?.status === "rejected";
}

/** Receipt line for a rejected rollup ballot. */
export function rejectedReceiptText(receipt) {
  return t("civicRoll.recast.rejected", { reason: receipt?.reason || t("civicRoll.recast.noReason") });
}

/** May this voter ask to replace a lost device now? */
export function recoveryAvailable(me) {
  return Boolean(me?.registered) && !me?.recoveryPending && ["on_l1", "waiting_l1", "approved"].includes(me?.rollStage);
}

/**
 * The "Your place on the roll" panel on the register page. `getCommitment` returns this
 * device's identity commitment (from the passkey wallet) or throws.
 */
export function renderRollPanel(h, { api, electionId, me, election, formatTime, announce, getCommitment, onChange }) {
  const ui = { busy: false, message: "", error: "", codeSent: "" };
  const host = h("section", { class: "panel roll-status", "aria-labelledby": "roll-status-heading" });
  const base = `/api/elections/${encodeURIComponent(electionId)}`;

  async function run(fn) {
    if (ui.busy) return;
    ui.busy = true;
    ui.error = "";
    ui.message = "";
    paint();
    try {
      await fn();
    } catch (err) {
      ui.error = rollErrorText(err);
      announce?.(ui.error);
    } finally {
      ui.busy = false;
      paint();
    }
  }

  function lostDevice() {
    if (me?.recoveryPending) return h("p", { class: "notice", role: "status", text: t("civicRoll.lost.pending") });
    if (!recoveryAvailable(me)) return null;
    let codeInput;
    return h(
      "details",
      { class: "lost-device" },
      h("summary", { text: t("civicRoll.lost.heading") }),
      h("p", { text: t("civicRoll.lost.intro") }),
      h("p", { class: "field-hint", text: t("civicRoll.lost.privacy") }),
      h("p", { text: t("civicRoll.lost.step1") }),
      h("p", { text: t("civicRoll.lost.step2") }),
      h("button", {
        class: "btn btn-secondary",
        type: "button",
        disabled: ui.busy,
        text: t("civicRoll.lost.sendCode"),
        onClick: () =>
          run(async () => {
            const res = await api(`${base}/roll/recovery/start`, { method: "POST", body: {} });
            ui.codeSent = res?.sentTo || "";
            ui.message = t("civicRoll.lost.codeSent", { email: ui.codeSent });
          }),
      }),
      h(
        "label",
        { class: "field", for: `roll-recovery-code-${electionId}` },
        t("civicRoll.lost.codeLabel"),
        (codeInput = h("input", { id: `roll-recovery-code-${electionId}`, inputmode: "numeric", autocomplete: "one-time-code", maxlength: "6" }))
      ),
      h("button", {
        class: "btn",
        type: "button",
        disabled: ui.busy,
        text: t("civicRoll.lost.submit"),
        onClick: () =>
          run(async () => {
            let identityCommitment;
            try {
              identityCommitment = await getCommitment();
            } catch {
              throw new Error(t("civicRoll.lost.needPasskey"));
            }
            await api(`${base}/roll/recovery`, {
              method: "POST",
              body: { identityCommitment, code: String(codeInput?.value || "").trim() },
            });
            ui.message = t("civicRoll.lost.submitted");
            await onChange?.();
          }),
      })
    );
  }

  function paint() {
    const parts = [
      h("h2", { id: "roll-status-heading", text: t("civicRoll.statusHeading") }),
      cancelledNotice(h, election),
      h("p", { class: "notice", role: "status", "data-roll-stage": me?.rollStage || "", text: rollStageText(me, { formatTime, election }) }),
      me?.rollClosesAt && !["too_late", "closed"].includes(me?.rollStage)
        ? h("p", { class: "field-hint", text: t(isDeviceVote(election) ? "civicRoll.rollClosesBefore" : "civicRoll.rollClosesAt", { when: formatTime(me.rollClosesAt) }) })
        : null,
      me?.onEligibilityList && !me?.registered ? h("p", { class: "field-hint", text: t("civicRoll.preApproved") }) : null,
      lostDevice(),
      h(
        "label",
        { class: "choice" },
        h("input", {
          type: "checkbox",
          checked: Boolean(me?.rollCarryOver),
          disabled: ui.busy,
          onChange: (ev) =>
            run(async () => {
              await api("/api/me/roll-carryover", { method: "POST", body: { optIn: ev.target.checked } });
              me = { ...me, rollCarryOver: ev.target.checked };
              ui.message = t("civicRoll.carryOverSaved");
            }),
        }),
        h("span", { text: t(isDeviceVote(election) ? "civicRoll.carryOverV2" : "civicRoll.carryOver") })
      ),
      h("button", {
        class: "btn btn-secondary",
        type: "button",
        disabled: ui.busy,
        text: t("civicRoll.checkStatus"),
        onClick: () => run(async () => onChange?.()),
      }),
      ui.message ? h("p", { class: "notice", role: "status", text: ui.message }) : null,
      ui.error ? h("p", { class: "notice notice-error", role: "alert", text: ui.error }) : null,
    ].filter(Boolean);
    host.replaceChildren(...parts);
  }

  paint();
  return host;
}
