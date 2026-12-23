/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * Ballot UI: every aspect on one envelope. After accept, do not print selections.
 */

import { expectedCountLength, openingIndexFromAnswers } from "./tally-crypto.js";
import { proveVote } from "./vote-proof.js";
import { encryptRankingEnvelope } from "./ranked-envelope.js";
import {
  collectAnswers,
  cssQuestionName,
  isMultiSelect,
  isRankedQuestion,
  isRankedType,
  questionsOf,
  typeLabel,
} from "./ballot.js";
import { copyText, rememberProof } from "./receipt.js";
import { renderPinPad, STANDARD_PAD } from "./pin-pad.js";
import { verifyVotePin } from "./identity-methods.js";
import { castSlot, obtainVotePass } from "./vote-pass.js";
import { contestFacts, contestPhaseStrip, contestPlace, contestTags, guardiansText, practiceNotice } from "./contests.js";
import { electionTypeLabel, electionTypeNameOf, resultsAreSealed, sealedUntilLabel } from "./election-type-ui.js";
import { freshChoiceRandomness } from "./aggregate-ballot.js";
import {
  describeRollupReceipt,
  encryptRollupBallot,
  fetchRollupReceipt,
  isRollupVote,
  loadBallotContext,
  rollupBallotCommitment,
  rollupChoices,
} from "./rollup-vote.js";
import { encryptPollBallot } from "./poll-ballot.js";

import { isDeviceVote } from "./ballot-v2.js";
import { deviceReceipt, openDeviceVote, progressBar, receiptText } from "./device-vote.js";
import { ballotPath, voteBlockers, voteSteps } from "./vote-flow.js";
import { canRecast, cancelledNotice, rejectedReceiptText, rollErrorText } from "./civic-roll.js";
import { errorText, serverError } from "./errors.js";
import { t } from "./i18n.js";
import { proxyBallotBanner, proxyErrorText, proxyNullifierScope } from "./proxy-voting.js";

/** Why a ballot cannot be cast yet, in plain words, with the scheduled time. */
function notOpenMessage(election, formatTime, now = Date.now() / 1000) {
  const opens = formatTime(election.startTime);
  if (now < Number(election.rollClosesAt)) {
    return t("vote.care.opensRegister", "Voting opens {start}. You can register until {until}, and read the questions now.", { start: opens, until: formatTime(election.rollClosesAt) });
  }
  if (election.state === 1) {
    return t("vote.care.opensRollFinal", "Voting opens {start}. Registration is closed. You can read the questions now.", { start: opens });
  }
  if (now < Number(election.startTime)) {
    return t("vote.care.opensLater", "Voting opens {start}. Until then you can register and read the questions.", { start: opens });
  }
  return t("vote.care.opensLate", "Voting should have opened {start}, but the election office has not opened it yet. You need not do anything. Look again soon.", { start: opens });
}
import { SEALED_RANKED_DISCLOSURE_KEY } from "./sealed-ranked-disclosure.js";

function tallyEncryptionBlurb(election) {
  const ceremony = election.tallyCeremony;
  if (ceremony?.siteHeld) return t("vote.care.keyHere", "Ballots are closed with a key that this site holds (P-256, ElGamal). Only the totals are opened, with a proof that everybody can check.");
  const needed = ceremony?.threshold;
  const total = ceremony?.guardians;
  if (needed > 1 && total >= needed) {
    return t("vote.care.keyOfGuardians", "Ballots are closed with a key that {total} guardians hold; {needed} of them together open only the totals (P-256, ElGamal). For trying out, not for a vote that matters.", { needed, total });
  }
  return t("vote.care.keyPlain", "Ballots are closed with a key that guardians hold; they open only the totals (P-256, ElGamal). For trying out, not for a vote that matters.");
}

export const SAMPLE_QUESTIONS = [
  {
    id: "q-ordinance",
    type: "YES_NO",
    prompt: "Shall Ordinance 2026-14, extending public library hours on Sundays, be adopted?",
    description: "A Yes vote adopts the ordinance. A No vote rejects it. You may undervote only if you intend to leave this question blank.",
    options: [
      { id: "yes", label: "Yes", summary: "Adopt the ordinance." },
      { id: "no", label: "No", summary: "Reject the ordinance." },
    ],
  },
  {
    id: "q-council",
    type: "MULTI_CHOICE",
    prompt: "City Council, at-large — choose up to two candidates.",
    description: "Select one or two names. Selecting none is an undervote on this aspect.",
    maxSelections: 2,
    options: [
      {
        id: "cand-rivera",
        label: "Alex Rivera",
        summary: "Neighborhood organizer.",
        body: "Alex Rivera organizes tenant unions in Northbridge.",
        links: [{ label: "Campaign site", url: "https://example.org/rivera" }],
      },
      { id: "cand-chen", label: "Morgan Chen", summary: "Civil engineer." },
      { id: "cand-okonkwo", label: "Sam Okonkwo", summary: "School teacher." },
      { id: "cand-berg", label: "Jordan Berg", summary: "Small-business owner." },
    ],
  },
];

const ZERO_ROOT = "0x" + "00".repeat(32);

/**
 * Mock Groth16 public instance. Same order as `@zk-voting/proof-helpers`
 * `serializePublicInputs` and `IBallotInbox.submitVote`:
 * `[eligibleRoot, disqRoot, nullifier, ballotHash, electionId]`.
 */
export function mockVotePublicInputs({ eligibleRoot, disqRoot, nullifier, ballotHash, electionId }) {
  return [
    eligibleRoot || ZERO_ROOT,
    disqRoot || ZERO_ROOT,
    nullifier,
    ballotHash,
    String(electionId),
  ];
}

/**
 * Relay envelope only. Choice stays inside `encryptedBallot`. The leaf, wallet,
 * credential id, PIN token, userOp hash and plaintext `answers` are not fields
 * of this POST. Eligibility rides on a blind-signed vote pass, and the request
 * is sent without cookies, so the Node cannot tie the ballot to an account.
 */
export function buildVoteRequestBody({
  electionId,
  nullifier,
  ballotHash,
  encryptedBallot,
  encryptedRanking,
  votePass,
  proof,
  recastTag,
  recastSecret,
}) {
  const body = {
    electionId: electionId == null || electionId === "" ? undefined : String(electionId),
    nullifier,
    ballotHash,
    encryptedBallot,
    proof,
  };
  if (encryptedRanking) body.encryptedRanking = encryptedRanking;
  if (recastTag) body.recastTag = recastTag;
  if (recastSecret) body.recastSecret = recastSecret;
  if (votePass?.token && votePass?.signature) {
    body.votePass = { token: votePass.token, signature: votePass.signature };
  }
  return body;
}

export async function renderVote(main, ctx) {
  const {
    h,
    api,
    fill,
    announce,
    wallet,
    loadElection,
    loadMe,
    readVoterStore,
    recordVoteReceipt,
    forgetVoteReceipt,
    formatTime,
    electionStateInfo,
    electionId,
    localElectionIdOf,
    SAMPLE_QUESTIONS: sampleQs,
    route,
  } = ctx;
  // A proxy voting on a member's behalf (proxy-voting.js): the ballot takes the member's pass.
  const onBehalfOf = route?.query?.get?.("onBehalfOf") || "";

  const [{ election, source }, me, publicRecord, nodeConfig] = await Promise.all([
    loadElection(electionId),
    loadMe(),
    wallet.getPublicRecord().catch(() => null),
    api("/api/config").catch(() => null),
  ]);
  const allowRevote = nodeConfig?.allowRevote === true;
  const voteCopy = (key) => t(allowRevote ? `${key}Revote` : key);

  if (!election) {
    main.replaceChildren(
      h("div", { class: "page-head" }, h("h1", { text: t("common.electionNotFound") }), h("p", { text: t("common.noElectionOnNode", { id: electionId }) })),
      h("p", {}, h("a", { class: "btn", href: "/", "data-nav": "", text: t("common.backToElections") }))
    );
    return;
  }

  // A cancelled election takes no ballots: say why instead of showing the ballot.
  if (election.cancelled) {
    main.replaceChildren(
      h("div", { class: "page-head" }, h("h1", { text: election.title || String(election.id) }), cancelledNotice(h, election)),
      h("p", {}, h("a", { class: "btn btn-secondary", href: "/", "data-nav": "", text: t("civicRoll.cancelled.back") }))
    );
    return;
  }

  const questions =
    source === "sample" ? questionsOf({ questions: election.questions?.length ? election.questions : sampleQs || SAMPLE_QUESTIONS }) : questionsOf(election);
  const rankingState = new Map();
  for (const q of questions) {
    if (isRankedQuestion(q)) rankingState.set(q.id, []);
  }
  // A proxy ballot keeps its own receipt, apart from the proxy's own ballot.
  const receiptKey = onBehalfOf ? `${election.id}#proxy:${onBehalfOf}` : String(election.id);
  let proxyMember = "";
  if (onBehalfOf && source === "api") {
    try {
      const view = await api(`/api/elections/${encodeURIComponent(election.id)}/proxies`);
      proxyMember = (view?.me?.asProxy || []).find((a) => a.id === onBehalfOf)?.grantor || "";
    } catch {
      proxyMember = "";
    }
  }
  const store = readVoterStore();
  const prior = store.votes[receiptKey];
  const st = electionStateInfo(election.state, election.cancelled);
  const state = {
    busy: false,
    error: "",
    info: "",
    step: prior ? "receipt" : "ballot",
    receipt: prior || null,
    answersPreview: null,
    pendingAnswers: null,
    pinDigits: "",
    pinKeypad: null,
    pinToken: null,
    votePass: null,
    recastSecret: null,
    emailOptIn: false,
    emailTo: "",
    emailBusy: false,
    downloadBusy: false,
  };
  // The pass and ballot in progress, kept in this browser until there is a receipt.
  const slot = await castSlot(receiptKey, me?.user?.id || "");
  if (!prior && slot.read().sent) state.info = t("vote.noAnswer");

  const root = h("div", { class: "ballot-page" });
  main.replaceChildren(root);

  // Somebody who waits here for the start need not load the page anew.
  const untilOpen = Number(election.startTime) * 1000 - Date.now();
  if (source === "api" && Number(election.state) < 2 && untilOpen < 24 * 3600_000 && untilOpen > -30 * 60_000) {
    setTimeout(() => {
      if (!root.isConnected) return;
      if (!root.querySelector("input:checked")) return void renderVote(main, ctx);
      root.prepend(h("div", { class: "notice notice-ok", role: "status" }, h("p", { text: t("vote.openNow", "Voting has started.") }), h("button", { class: "btn", type: "button", onClick: () => renderVote(main, ctx), text: t("vote.toBallot", "To the ballot") })));
    }, Math.max(untilOpen + 2000, 15_000));
  }

  // The voter's own device makes the ballot. It gets ready while they read the questions. What it
  // says goes into a place of its own: the marks on the ballot must not be drawn anew.
  let device = null;
  const deviceSays = h("div", { class: "device-says" });
  function getDeviceReady() {
    device = openDeviceVote({
      api,
      election,
      onChange: (said) => {
        const bar = deviceSays.querySelector(".device-progress");
        const meter = bar?.querySelector("progress");
        if (bar?.dataset.phase === said.phase && meter && said.share != null) meter.value = Math.round(100 * said.share);
        else if (bar?.dataset.phase !== said.phase) deviceSays.replaceChildren(...[progressBar(h, said)].filter(Boolean));
      },
    });
    device.ready.catch((err) => deviceSays.replaceChildren(h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: errorText(err) }))));
    const leave = setInterval(() => {
      if (root.isConnected && !state.receipt) return;
      clearInterval(leave);
      device.close();
    }, 3000);
  }

  function header() {
    return h(
      "div",
      { class: "page-head" },
      h("p", { class: "kicker", text: contestPlace(election) }),
      h("h1", { text: election.title }),
      contestTags(h, [
        { text: st.label, accent: Number(election.state) === 2 },
        { text: electionTypeLabel(election), accent: true },
        { text: t("contest.oneVote", "One person, one vote") },
        election.practice ? { text: t("contest.care.practice", "Practice") } : null,
        source === "sample" ? { text: t("vote.sampleBallot") } : null,
      ]),
      contestPhaseStrip(h, election, { tabs: true }),
      state.step === "receipt"
        ? h("p", { class: "lede", text: t("vote.care.accepted", "Your ballot is accepted. The receipt below does not show how you voted.") })
        : null,
      contestFacts(h, [
        { label: t("polls.opens"), value: formatTime(election.startTime) },
        { label: t("polls.closes"), value: formatTime(election.cutoffTime) },
        election.shortCode ? { label: t("vote.shortLink"), value: `/v/${election.shortCode}` } : null,
      ]),
      practiceNotice(h, election),
      resultsAreSealed(election) ? h("p", { class: "notice", text: sealedUntilLabel(election, formatTime) }) : null,
      h(
        "p",
        { class: "ballot-links" },
        h("a", {
          href: `/elections/${encodeURIComponent(election.id)}/info`,
          "data-nav": "",
          text: t("vote.readAbout", "Read about the choices"),
        }),
        " · ",
        h("a", { href: `/elections/${encodeURIComponent(election.id)}/results`, "data-nav": "", text: t("vote.results") })
      ),
      howCounted()
    );
  }

  /** Every explanation of how the ballot is counted, behind one disclosure. */
  function howCounted() {
    const path = ballotPath(election, source);
    const facts = contestFacts(h, [
      isRollupVote(election)
        ? { label: t("outcomes.runsOn", "Counted on"), value: isDeviceVote(election) ? t("vote.onEthereum", "On Ethereum, vote {id}", { id: election.rollupElectionId }) : t("vote.onRollup", "On Ethereum (first contract), vote {id}", { id: election.rollupElectionId }) }
        : null,
      isRollupVote(election) && !isDeviceVote(election)
        ? {
            label: t("vote.encryption", "How it is closed"),
            value: t("vote.care.encryption", "Your browser closes the ballot with the key that the guardians hold together. After the end they open only the total, and Ethereum checks it."),
          }
        : election.tallyPubKey
          ? { label: t("vote.tallyEncryptionLabel"), value: tallyEncryptionBlurb(election) }
          : null,
      election.guardians ? { label: t("guardian.v2.guardians"), value: guardiansText(election.guardians) } : null,
    ]);
    return h(
      "details",
      { class: "how-counted" },
      h("summary", { text: t("vote.howCounted", "How this is counted") }),
      path.kind === "sample" ? null : h("p", {}, h("strong", { text: path.title }), ` ${path.body}`),
      isDeviceVote(election)
        ? h("p", { text: t("vote.device.noPin") })
        : h("p", { text: election.tallyPubKey && !election.tallyCeremony?.siteHeld ? voteCopy("vote.envelopeHelpTally") : voteCopy("vote.envelopeHelp") }),
      election.tallyCeremony?.siteHeld ? h("p", { "data-site-key": "", text: t("vote.siteKeyNote") }) : null,
      resultsAreSealed(election) ? h("p", { text: t("results.sealedBody") }) : null,
      facts
    );
  }

  function optionById(question, id) {
    return (question.options || []).find((o) => String(o.id) === String(id));
  }

  function setRanking(question, next, index) {
    rankingState.set(question.id, next);
    const mount = document.getElementById(`question-${question.id}`);
    if (mount) mount.replaceWith(questionField(question, index));
  }

  function rankedField(question, index) {
    const rankedIds = rankingState.get(question.id) || [];
    const rankedSet = new Set(rankedIds);
    const unranked = question.options.filter((o) => !rankedSet.has(o.id));
    const n = question.options.length;

    function applyRankNumber(optionId, rankValue) {
      const current = (rankingState.get(question.id) || []).filter((id) => id !== optionId);
      if (!rankValue) {
        setRanking(question, current, index);
        return;
      }
      const rank = Math.max(1, Math.min(n, Number(rankValue)));
      current.splice(rank - 1, 0, optionId);
      setRanking(question, current, index);
    }

    function rankRow(opt, rankIndex, total) {
      return h(
        "li",
        {
          class: "rank-row",
          draggable: "true",
          "data-option-id": opt.id,
          onDragstart: (ev) => {
            ev.dataTransfer.setData("text/plain", opt.id);
            ev.dataTransfer.effectAllowed = "move";
          },
          onDragover: (ev) => {
            ev.preventDefault();
          },
          onDrop: (ev) => {
            ev.preventDefault();
            const from = ev.dataTransfer.getData("text/plain");
            if (!from || from === opt.id) return;
            const list = [...(rankingState.get(question.id) || [])];
            const fromIdx = list.indexOf(from);
            if (fromIdx >= 0) list.splice(fromIdx, 1);
            const insertAt = list.indexOf(opt.id);
            if (insertAt < 0) list.push(from);
            else list.splice(insertAt, 0, from);
            setRanking(question, list, index);
          },
        },
        h("span", { class: "rank-handle", "aria-hidden": "true", text: "⋮⋮" }),
        h(
          "label",
          { class: "rank-number" },
          h("span", { class: "visually-hidden", text: t("vote.rankFor", { label: opt.label }) }),
          h(
            "select",
            {
              "aria-label": t("vote.rankFor", { label: opt.label }),
              value: String(rankIndex + 1),
              onChange: (ev) => applyRankNumber(opt.id, ev.target.value),
            },
            ...Array.from({ length: total }, (_, i) =>
              h("option", { value: String(i + 1), text: String(i + 1), selected: i === rankIndex })
            )
          )
        ),
        h("span", { class: "rank-label", text: opt.label }),
        h(
          "span",
          { class: "rank-move" },
          h("button", {
            type: "button",
            class: "btn btn-secondary rank-btn",
            text: t("vote.up"),
            "aria-label": t("vote.moveUp", "Move {label} up", { label: opt.label }),
            disabled: rankIndex === 0,
            onClick: () => {
              const list = [...(rankingState.get(question.id) || [])];
              if (rankIndex <= 0) return;
              [list[rankIndex - 1], list[rankIndex]] = [list[rankIndex], list[rankIndex - 1]];
              setRanking(question, list, index);
            },
          }),
          h("button", {
            type: "button",
            class: "btn btn-secondary rank-btn",
            text: t("vote.down"),
            "aria-label": t("vote.moveDown", "Move {label} down", { label: opt.label }),
            disabled: rankIndex === total - 1,
            onClick: () => {
              const list = [...(rankingState.get(question.id) || [])];
              if (rankIndex >= list.length - 1) return;
              [list[rankIndex + 1], list[rankIndex]] = [list[rankIndex], list[rankIndex + 1]];
              setRanking(question, list, index);
            },
          }),
          h("button", {
            type: "button",
            class: "btn btn-secondary rank-btn",
            text: t("vote.remove"),
            "aria-label": t("vote.removeRank", "Take {label} out of your order", { label: opt.label }),
            onClick: () =>
              setRanking(
                question,
                (rankingState.get(question.id) || []).filter((id) => id !== opt.id),
                index
              ),
          })
        )
      );
    }

    return h(
      "div",
      { class: "rank-list-wrap" },
      h("p", {
        class: "field-hint",
        text: t("vote.rankedHelp"),
      }),
      rankedIds.length
        ? h(
            "ol",
            { class: "rank-list", "aria-label": t("vote.yourRanking") },
            ...rankedIds.map((id, i) => rankRow(optionById(question, id) || { id, label: id }, i, rankedIds.length))
          )
        : h("p", { class: "field-hint", text: t("vote.noneRanked") }),
      unranked.length
        ? h(
            "div",
            { class: "unranked-list" },
            h("p", { class: "field-hint", text: t("vote.notRanked") }),
            ...unranked.map((opt) =>
              h(
                "div",
                { class: "rank-row unranked" },
                h(
                  "label",
                  { class: "rank-number" },
                  h("span", { class: "visually-hidden", text: t("vote.assignRank", { label: opt.label }) }),
                  h(
                    "select",
                    {
                      "aria-label": t("vote.rankFor", { label: opt.label }),
                      onChange: (ev) => applyRankNumber(opt.id, ev.target.value),
                    },
                    h("option", { value: "", text: "—" }),
                    ...Array.from({ length: n }, (_, i) => h("option", { value: String(i + 1), text: String(i + 1) }))
                  )
                ),
                h("span", { class: "rank-label", text: opt.label }),
                h("button", {
                  type: "button",
                  class: "btn btn-secondary rank-btn",
                  text: t("vote.addNext"),
                  "aria-label": t("vote.addRank", "Put {label} into your order", { label: opt.label }),
                  onClick: () => setRanking(question, [...(rankingState.get(question.id) || []), opt.id], index),
                })
              )
            )
          )
        : null
    );
  }

  function questionField(question, index) {
    const multi = isMultiSelect(question);
    const ranked = isRankedQuestion(question) || isRankedType(question.type);
    const inputType = multi ? "checkbox" : "radio";
    return h(
      "fieldset",
      { class: "question", id: `question-${question.id}` },
      h(
        "legend",
        {},
        h("span", { class: "aspect-kicker", text: t("vote.questionKicker", { index: index + 1, total: questions.length, type: typeLabel(question.type) }) }),
        h("span", { class: "aspect-prompt", text: question.prompt })
      ),
      question.description ? h("p", { class: "field-hint", text: question.description }) : null,
      ranked && electionTypeNameOf(election) === "vote" && election.sealedRankedChoice === true
        ? h("p", { class: "field-hint ranked-disclosure", role: "note", text: t(SEALED_RANKED_DISCLOSURE_KEY) })
        : null,
      ranked
        ? rankedField(question, index)
        : h("p", { class: "field-hint", text: multi ? t("vote.selectUpTo", { count: question.maxSelections }) : isRollupVote(election) ? t("vote.care.selectOne", "Choose one.") : t("vote.selectOne") }),
      ranked
        ? null
        : h(
            "div",
            { class: "choice-list", role: "group", "aria-label": question.prompt },
            ...question.options.map((opt) =>
              h(
                "div",
                { class: "choice-row" },
                h(
                  "label",
                  { class: "choice", for: `${cssQuestionName(question.id)}-${opt.id}` },
                  h("input", {
                    id: `${cssQuestionName(question.id)}-${opt.id}`,
                    name: cssQuestionName(question.id),
                    type: inputType,
                    value: opt.id,
                    onChange: (ev) => enforceMax(ev, question),
                  }),
                  h(
                    "span",
                    { class: "choice-copy" },
                    h("span", { text: opt.label }),
                    opt.summary ? h("span", { class: "field-hint", text: opt.summary }) : null
                  )
                ),
                source === "sample"
                  ? null
                  :                 h("a", {
                      class: "choice-info",
                      href: `/elections/${encodeURIComponent(election.id)}/info/${encodeURIComponent(question.id)}/${encodeURIComponent(opt.id)}`,
                      "data-nav": "",
                      text: t("vote.about"),
                      "aria-label": t("vote.aboutOption", "About {label}", { label: opt.label }),
                    })
              )
            )
          )
    );
  }

  function enforceMax(event, question) {
    if (!isMultiSelect(question)) return;
    const form = event.target.form;
    const boxes = [...form.querySelectorAll(`input[name="${cssQuestionName(question.id)}"]`)];
    const checked = boxes.filter((b) => b.checked);
    if (checked.length > question.maxSelections) {
      event.target.checked = false;
      announce(t("vote.maxOptions", { count: question.maxSelections }));
    }
  }

  function signedIn() {
    return Boolean(me?.user);
  }

  function identityOf() {
    return me?.identity || me?.user?.identity || null;
  }

  function pinBound() {
    const id = identityOf();
    return Boolean(id?.pinBound || me?.user?.pinBound);
  }

  function needsVotePin() {
    return signedIn() && !isDeviceVote(election);
  }

  function currentBlockers() {
    return voteBlockers({ source, signedIn: signedIn(), pinBound: pinBound(), publicRecord, electionId: election.id, election });
  }

  /** Where the voter is, and which path the ballot takes. Shown on every step. */
  function flowGuide() {
    const path = ballotPath(election, source);
    const steps = voteSteps(state.step, { busy: state.busy, withPin: needsVotePin() || (source !== "sample" && !isDeviceVote(election)) });
    return h(
      "div",
      { class: "vote-flow" },
      h(
        "ol",
        { class: "vote-steps", "aria-label": t("vote.steps", "Voting steps") },
        ...steps.map((s) =>
          h("li", { class: `vote-step is-${s.state}`, ...(s.state === "current" ? { "aria-current": "step" } : {}), text: s.label })
        )
      ),
      // A sample ballot says so up front; a live ballot's path is in "How this is counted".
      path.kind === "sample"
        ? h(
            "div",
            { class: `notice vote-path vote-path-${path.kind}`, role: "note" },
            h("p", {}, h("strong", { text: path.title }), ` ${path.body}`)
          )
        : null
    );
  }

  /** Clear the in-flight ballot state once a receipt exists. */
  function voteAnew() {
    forgetVoteReceipt(receiptKey);
    renderVote(main, ctx);
  }

  function acceptReceipt(receipt, announcement) {
    recordVoteReceipt(receiptKey, receipt);
    state.receipt = receipt;
    state.step = "receipt";
    state.info = "";
    state.answersPreview = null;
    state.pendingAnswers = null;
    state.pinToken = null;
    state.votePass = null;
    state.pinDigits = "";
    announce(announcement);
  }

  function renderPinStep() {
    if (!state.pinKeypad && !state.busy) {
      state.busy = true;
      api("/api/me/pin/keypad", { method: "POST", body: { purpose: "vote" } })
        .then((issued) => {
          state.pinKeypad = issued;
        })
        .catch((err) => {
          state.error = err.message || t("vote.noKeypad", "The keypad could not be loaded.");
        })
        .finally(() => {
          state.busy = false;
          paint();
        });
    }
    return h(
      "section",
      { class: "panel pin-panel", "aria-labelledby": "vote-pin-final-heading" },
      h("h2", { id: "vote-pin-final-heading", text: t("vote.enterPin", "Enter your vote PIN") }),
      h("p", {
        text: t("vote.enterPinHelp", "The digits change places each time, so that nobody who looks on can copy where you tap. After that you confirm with your passkey."),
      }),
      renderPinPad(h, {
        layout: state.pinKeypad?.layout || STANDARD_PAD,
        scramble: true,
        value: state.pinDigits,
        disabled: Boolean(state.busy || !state.pinKeypad),
        labelledBy: "vote-pin-final-heading",
        confirmText: state.busy ? t("vote.checkingPin", "Checking PIN…") : t("vote.confirmPin", "Go on"),
        onChange: (next) => {
          state.pinDigits = next;
        },
        onConfirm: (pin) => submitPinThenBallot(pin),
      }),
      h(
        "p",
        { class: "cluster" },
        h("button", {
          type: "button",
          class: "btn btn-secondary",
          text: t("vote.backToBallot", "Back to the ballot"),
          onClick: () => {
            state.step = "ballot";
            state.pinDigits = "";
            paint();
          },
        }),
        h("a", { href: "/register", "data-nav": "", text: t("vote.forgotPin", "I forgot my PIN") })
      )
    );
  }

  async function submitPinThenBallot(pin) {
    if (state.busy) return;
    state.busy = true;
    state.error = "";
    paint();
    try {
      const verified = await verifyVotePin(api, { pin, purpose: "vote" });
      state.pinToken = verified.pinToken;
      state.pinDigits = "";
      await submitBallot(state.pendingAnswers);
    } catch (err) {
      state.error = err.message || t("vote.wrongPin", "That is not your PIN.");
      announce(state.error);
      state.busy = false;
      paint();
    }
  }

  function paint() {
    const closed = election.state >= 3;
    const notOpen = election.state !== 2;
    const children = [header(), flowGuide()];
    if (onBehalfOf) {
      children.push(h("div", { class: "notice notice-warn", role: "note", "data-proxy-ballot": "" }, h("p", { text: proxyBallotBanner(proxyMember) })));
    }
    if (state.error) children.push(h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: state.error })));
    if (state.info) children.push(h("div", { class: "notice notice-ok", role: "status" }, h("p", { text: state.info })));

    if (state.step === "pin") {
      children.push(renderPinStep());
      fill(root, ...children);
      return;
    }

    if (state.receipt && (state.step === "receipt" || election.state === 2)) {
      children.push(
        state.receipt.device
          ? deviceReceipt(h, { receipt: state.receipt, api, announce, copyText, paint, save: (r) => recordVoteReceipt(receiptKey, r), again: election.state === 2 ? voteAnew : null })
          : state.receipt.rollup
          ? renderRollupReceipt(state, { h, api, announce, election, paint, recordVoteReceipt })
          : renderReceipt(state, { h, api, announce, election, paint, voteCopy, formatTime, allowRevote })
      );
      children.push(
        h(
          "p",
          { class: "cluster" },
          h("a", { class: "btn", href: "/", "data-nav": "", text: t("common.returnElections") }),
          h("a", {
            class: "btn btn-secondary",
            href: `/receipt`,
            "data-nav": "",
            text: t("receipt.check", "Check it"),
            onClick: () => state.receipt.device && rememberProof(receiptText(state.receipt)),
          }),
          h("a", { class: "btn btn-secondary", href: `/elections/${encodeURIComponent(election.id)}/results`, "data-nav": "", text: t("vote.results") })
        )
      );
      fill(root, ...children);
      return;
    }

    if (closed) {
      children.push(
        h(
          "div",
          { class: "notice notice-warn", role: "status" },
          h("p", { text: t("vote.pollsClosed") }),
          h("a", { class: "btn", href: `/elections/${encodeURIComponent(election.id)}/results`, "data-nav": "", text: t("vote.certifiedResults") })
        )
      );
    } else if (notOpen) {
      children.push(
        h(
          "div",
          { class: "notice notice-warn", role: "status" },
          h("p", { text: notOpenMessage(election, formatTime) }),
          election.state === 0 && Date.now() / 1000 < Number(election.startTime)
            ? h("a", {
                class: "btn btn-secondary",
                href: `/register?election=${encodeURIComponent(election.id)}`,
                "data-nav": "",
                text: t("vote.registerHere", "Register for this vote"),
              })
            : null
        )
      );
    }

    const blockers = currentBlockers();
    if (blockers.length) {
      children.push(
        h(
          "section",
          { class: "notice notice-warn vote-blockers", "aria-labelledby": "vote-blockers-heading" },
          h("h2", { id: "vote-blockers-heading", text: t("vote.before", "Before you can vote") }),
          h(
            "ol",
            {},
            ...blockers.map((b) => h("li", {}, `${b.text} `, h("a", { href: b.href, "data-nav": "", text: b.cta })))
          ),
          h("p", { text: t("vote.markNow", "You can choose already. Nothing is sent before you hand in the ballot.") })
        )
      );
    }

    if (!questions.length) {
      children.push(
        h(
          "div",
          { class: "notice notice-error", role: "alert" },
          h("p", { text: t("vote.noQuestions") })
        )
      );
      fill(root, ...children);
      return;
    }

    if (device) children.push(deviceSays);

    children.push(
      h(
        "form",
        { class: "ballot", id: "ballot-form", autocomplete: "off", onSubmit: onSubmit },
        h("h2", { text: t("vote.officialBallot", { count: questions.length }) }),
        ...questions.map((q, i) => questionField(q, i)),
        h(
          "label",
          { class: "choice", for: "swear" },
          h("input", { id: "swear", name: "swear", type: "checkbox", required: true }),
          h(
            "span",
            {
              text: t("vote.swear"),
            }
          )
        ),
        h(
          "div",
          { class: "toolbar" },
          h(
            "button",
            {
              class: "btn",
              type: "submit",
              disabled: Boolean(state.busy || blockers.length || (notOpen && source !== "sample")),
              "aria-busy": state.busy ? "true" : "false",
              text: isDeviceVote(election) && source !== "sample"
                ? t(state.busy ? "vote.device.working" : "vote.device.cast")
                : state.busy
                ? t("vote.waitingPasskey", "Waiting for your passkey…")
                : needsVotePin()
                  ? t("vote.nextPin", "Next: your PIN")
                  : source === "sample"
                    ? t("vote.trySample", "Try it with your passkey")
                    : t("vote.cast", "Vote with your passkey"),
            }
          ),
          h("a", { class: "btn btn-secondary", href: "/", "data-nav": "", text: t("common.cancel") })
        )
      )
    );

    fill(root, ...children);
  }

  async function onSubmit(event) {
    event.preventDefault();
    if (state.busy) return;
    const form = event.target;
    const answers = collectAnswers(form, questions);
    if (device) return submitDeviceBallot(answers, form.querySelector("button[type=submit]"));
    const blank = answers.every((a) => (a.ranking ? a.ranking.length === 0 : (a.optionIds || []).length === 0));
    if (blank && !window.confirm(t("vote.undervoteConfirm"))) return;
    if (election.state !== 2 && source !== "sample") {
      state.error = t("vote.notOpenNow", "This vote takes no ballots now.");
      paint();
      return;
    }

    const blockers = currentBlockers();
    if (blockers.length) {
      state.error = blockers[0].text;
      paint();
      return;
    }

    // PIN is the last keypad step before the passkey ceremony.
    if (needsVotePin() && !state.pinToken) {
      state.pendingAnswers = answers;
      state.step = "pin";
      state.pinDigits = "";
      state.pinKeypad = null;
      paint();
      return;
    }

    await submitBallot(answers);
  }

  /**
   * Send a ballot, without cookies: the pass is its only credential. When the node does not
   * answer, nobody can tell whether the ballot arrived. The page then says so and keeps the
   * pass and the receipt (see castSlot), so sending again is safe, also after a reload. If the
   * node now calls the pass or the nullifier used, the first attempt did arrive, and its
   * receipt is the one to show.
   */
  async function sendBallot(body, draft) {
    const earlier = slot.read().sent;
    // Written first: a page that closes while waiting still knows what it sent.
    slot.update({ sent: earlier || draft });
    try {
      const res = await api(`/api/elections/${encodeURIComponent(election.id)}/vote`, { method: "POST", body, credentials: "omit" });
      slot.clear();
      return { res };
    } catch (err) {
      const code = err.data?.code;
      if (earlier && ["VOTE_PASS_SPENT", "NULLIFIER_USED"].includes(code)) {
        slot.clear();
        return { earlier: { ...earlier, message: t("vote.firstArrived") } };
      }
      // A 4xx is an answer: this attempt was refused, so only an earlier one can be out there.
      if (err.status >= 400 && err.status < 500) {
        if (!earlier) slot.update({ sent: null });
        if (["VOTE_PASS_SPENT", "VOTE_PASS_INVALID"].includes(code)) state.votePass = null;
        throw err;
      }
      throw err.status ? err : new Error(t("vote.noAnswer"));
    }
  }

  /**
   * Civic vote on the rollup: encrypt in this browser under the guardians' joint key and
   * hand the ciphertexts to the node with the vote pass, without cookies. The node relays
   * to the L2 operator and keeps only a receipt; nobody decrypts a single ballot.
   */
  async function submitRollupBallot(answers) {
    state.busy = true;
    state.error = "";
    state.info = "";
    paint();
    announce(t("vote.confirmEncrypted", "Confirm with your passkey. This browser then closes your ballot."));
    try {
      const context = await loadBallotContext(api, election.id);
      const choices = rollupChoices(answers, context);
      const { nullifier } = await wallet.rollupNullifier(context.electionId);
      const ballot = encryptRollupBallot({ context, choices, nullifier });
      const commitment = rollupBallotCommitment(ballot);
      const recast = await recastSecret();
      if (!state.votePass || state.votePass.electionId !== String(election.id)) {
        const pass = await obtainVotePass(api, election.id, { pinToken: state.pinToken || undefined, slot });
        state.votePass = { electionId: String(election.id), ...pass };
      }
      const draft = {
        rollup: true,
        at: new Date().toISOString(),
        l1ElectionId: String(context.electionId),
        rollupAddress: context.rollup,
        chainId: String(context.chainId),
        nullifier,
        // Computed here from the ballot this browser encrypted; it is what L1 must show.
        commitment,
        passKeyHash: state.votePass.keyHash || null,
        status: "pending",
        accepted: true,
        receiptsProveChoice: false,
        // Spent and unlinked; kept only so a ballot the batch rejects can be cast again.
        votePass: { token: state.votePass.token, signature: state.votePass.signature },
        recastSecret: recast.secret,
      };
      const { res, earlier } = await sendBallot(
        {
          ...ballot,
          votePass: draft.votePass,
          // Proves on a re-cast that this browser cast the rejected ballot (see canRecast).
          recastTag: recast.tag,
          ...(state.recastSecret ? { recastSecret: state.recastSecret } : {}),
        },
        draft
      );
      const r = res?.receipt || {};
      const receipt = earlier || {
        ...draft,
        mismatch: r.commitment != null && String(r.commitment) !== commitment,
        status: r.status || "pending",
      };
      state.recastSecret = null;
      acceptReceipt(receipt, t("vote.castDone", "You have voted. The receipt does not show how."));
    } catch (err) {
      state.error = rollErrorText(err) || t("vote.notAccepted", "The ballot was not accepted.");
      announce(state.error);
    } finally {
      state.busy = false;
      paint();
    }
  }

  /**
   * A vote on ZkVotingRollupV2: this device makes the ballot, proves it, and sends it past this
   * site's accounts. The passkey is asked in the turn of the click, before anything is drawn.
   */
  async function submitDeviceBallot(answers, button) {
    const passkeys = (identityOf()?.passkeys || []).map((p) => p.credentialId || p.id).filter(Boolean);
    const work = device.vote({ answers, questions, passkeys });
    state.busy = true;
    button.disabled = true;
    button.textContent = t("vote.device.working");
    try {
      acceptReceipt(await work, t("vote.device.receiptSent"));
      paint();
    } catch (err) {
      const why = errorText(err, t("civicRoll.errors.generic"));
      deviceSays.replaceChildren(h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: why })));
      deviceSays.scrollIntoView({ block: "center" });
      announce(why);
      button.disabled = false;
      button.textContent = t("vote.device.cast");
    } finally {
      state.busy = false;
    }
  }

  async function submitBallot(answers) {
    if (isRollupVote(election)) return submitRollupBallot(answers);
    state.busy = true;
    state.error = "";
    state.info = "";
    state.answersPreview = answers;
    paint();
    announce(t("vote.confirmPasskey"));

    // Sealed ranked-choice: the full ranking is encrypted to the guardian
    // key; the one-hot ciphertext below carries the first choice only.
    // Polls always seal rankings; a sealed vote only with the opt-in setting.
    const isVote = electionTypeNameOf(election) === "vote";
    const hasRanked =
      questions.some((q) => isRankedQuestion(q, election.ballotMethod)) &&
      (!isVote || election.sealedRankedChoice === true);
    let sealedRanking = null;
    const tallyPubKey = election.tallyPubKey || election.tallyCeremony?.publicKey || null;

    try {
      const localId = localElectionIdOf ? localElectionIdOf(election) : String(election.localElectionId ?? election.id);
      if (source !== "sample" && !tallyPubKey) throw new Error(t("vote.noTallyKey"));
      // Sealed ranked-choice: encrypt the ranking first (with the first-choice
      // index and tag randomness inside), then bind its hash into the ballot,
      // so the ranking cannot be swapped after the ballot is cast.
      let ranking;
      if (hasRanked) {
        const randomness = freshChoiceRandomness();
        const index = openingIndexFromAnswers(answers, questions);
        sealedRanking = await encryptRankingEnvelope({
          jointPublicKey: tallyPubKey,
          electionId: election.id,
          answers: answers.filter((a) => Array.isArray(a.ranking)),
          questions,
          first: { index, r: randomness.toString() },
        });
        ranking = { index, randomness, bindHash: sealedRanking.rankingHash };
      }
      let auth;
      if (source === "sample") {
        // Practice: a passkey prompt and a local receipt. Nothing is counted.
        auth = await wallet.authorizeBallot({
          electionId: election.id,
          localElectionId: localId,
          choiceIndex: openingIndexFromAnswers(answers, questions),
          nOptions: expectedCountLength(questions),
        });
      } else {
        // A proxy ballot needs its own nullifier, apart from the proxy's own ballot.
        const nullifier = await wallet.pollNullifier(onBehalfOf ? await proxyNullifierScope(localId, onBehalfOf) : localId);
        auth = {
          nullifier,
          ...encryptPollBallot({ jointPublicKey: tallyPubKey, electionId: String(election.id), nullifier, questions: election.questions, answers, ranking }),
        };
      }
      // Blind-signed, one-per-voter pass: the only credential on the ballot. The issuance
      // request does not send the identity commitment. The ballot request below does not send
      // the account address, the credential id, or a userOp hash.
      if (source === "sample") {
        state.votePass = null;
      } else if (!state.votePass || state.votePass.electionId !== String(election.id)) {
        const pass = await obtainVotePass(api, election.id, {
          pinToken: state.pinToken || undefined,
          onBehalfOf: onBehalfOf || undefined,
          slot,
        });
        state.votePass = { electionId: String(election.id), ...pass };
      }
      // A replacement keeps the secret of the ballot it replaces, so it also works when an
      // earlier attempt may or may not have arrived.
      const kept = state.recastSecret || slot.read().sent?.recastSecret;
      const recast = allowRevote ? await recastSecret(kept) : null;
      const body = buildVoteRequestBody({
        encryptedRanking: sealedRanking?.rankingEnvelope,
        electionId: String(election.id),
        nullifier: auth.nullifier,
        ballotHash: auth.ballotHash,
        encryptedBallot: auth.encryptedBallot,
        votePass: state.votePass,
        recastTag: recast?.tag,
        recastSecret: (recast && kept) || undefined,
        ...(source === "sample" ? { proof: await proveVote({ chainId: 31337 }) } : {}),
      });

      const draft = {
        at: new Date().toISOString(),
        // This browser's own hash of the ballot it encrypted, not the node's word for it.
        ballotHash: auth.ballotHash,
        nullifier: auth.nullifier,
        passKeyHash: state.votePass?.keyHash || null,
        // Kept only where a ballot may be replaced: the spent pass and the proof it is ours.
        ...(recast && state.votePass
          ? { votePass: { token: state.votePass.token, signature: state.votePass.signature }, recastSecret: recast.secret }
          : {}),
        token: null,
        proofText: null,
        pdfProtected: true,
        pdfModify: false,
        accepted: true,
        receiptsProveChoice: false,
      };
      let receipt;
      if (source === "sample") {
        const answer = await api(`/api/elections/${encodeURIComponent(election.id)}/vote`, { method: "POST", body, credentials: "omit" }).catch((err) => ({ message: err.message }));
        receipt = {
          ...draft,
          message: t("vote.sampleAccept", { error: answer?.message || t("vote.sampleAnswer", "sample") }),
        };
      } else {
        const { res, earlier } = await sendBallot(body, draft);
        const fromNode = res?.receipt && typeof res.receipt === "object" ? res.receipt : {};
        receipt = earlier || {
          ...draft,
          at: fromNode.acceptedAtIso || draft.at,
          mismatch: fromNode.ballotHash != null && BigInt(fromNode.ballotHash) !== BigInt(auth.ballotHash),
          token: fromNode.token || null,
          proofText: fromNode.proofText || null,
          published: fromNode.published,
          nextPublishAt: fromNode.nextPublishAt,
          pdfSha256: fromNode.pdfSha256 || null,
          pdfProtected: fromNode.pdfProtected !== false,
          integrity: fromNode.integrity || null,
          // The server says the same in English, for programs.
          message: fromNode.published
            ? t("vote.accepted")
            : t("desk.care.hourly", "How many have voted in a poll is published once an hour, when the hour is over. So nobody who sees you leave can tell which ballot is yours."),
        };
      }
      if (receipt.proofText) rememberProof(receipt.proofText);
      state.recastSecret = null;
      acceptReceipt(receipt, t("vote.submitted"));
    } catch (err) {
      state.error = onBehalfOf ? proxyErrorText(err) : err.message || t("vote.rejected");
      announce(state.error);
    } finally {
      state.busy = false;
      paint();
    }
  }

  if (source === "api" && isDeviceVote(election) && election.state === 2 && !state.receipt) getDeviceReady();
  paint();
}

/** Receipt for a civic vote on the rollup. It proves the ballot is in the sum, not how it voted. */
function renderRollupReceipt(state, { h, api, announce, election, paint, recordVoteReceipt }) {
  const receipt = state.receipt || {};
  const proof = [
    "-----BEGIN ZK-VOTING ROLLUP BALLOT RECEIPT-----",
    `electionId: ${election.id}`,
    `l1ElectionId: ${receipt.l1ElectionId}`,
    `rollup: ${receipt.rollupAddress} (chain ${receipt.chainId})`,
    `nullifier: ${receipt.nullifier}`,
    receipt.commitment ? `ballotCommitment: ${receipt.commitment}` : null,
    receipt.passKeyHash ? `votePassKey: ${receipt.passKeyHash}` : null,
    "-----END ZK-VOTING ROLLUP BALLOT RECEIPT-----",
  ]
    .filter(Boolean)
    .join("\n");

  async function refresh() {
    if (state.receiptBusy) return;
    state.receiptBusy = true;
    paint();
    try {
      const r = await fetchRollupReceipt(api, election.id, receipt.nullifier);
      receipt.status = r?.status || receipt.status;
      if (r?.commitment != null) receipt.mismatch = String(r.commitment) !== String(receipt.commitment);
      receipt.batchNumber = r?.batchNumber ?? receipt.batchNumber;
      receipt.l1Tx = r?.l1Tx ?? receipt.l1Tx;
      receipt.reason = r?.reason ?? receipt.reason;
      recordVoteReceipt(election.id, receipt);
      announce(describeRollupReceipt(receipt));
    } catch (err) {
      state.error = err.message || t("vote.statusFailed", "It could not be checked where your ballot stands.");
      announce(state.error);
    } finally {
      state.receiptBusy = false;
      paint();
    }
  }

  const row = (label, value, hex) =>
    h("li", {}, h("span", { class: "lbl", text: label }), h("span", { class: hex ? "hex" : "", text: value || "—" }));

  return h(
    "section",
    { class: "receipt", "aria-labelledby": "receipt-heading" },
    h("h2", { id: "receipt-heading", text: t("vote.receiptTitle") }),
    h("p", {
      text: t("vote.care.rollupReceipt", "Your ballot was closed in this browser and is on its way to Ethereum. Only the total of all ballots is ever opened, by the guardians together. This receipt shows that your ballot is in that total. It does not show how you voted."),
    }),
    receipt.mismatch ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: t("vote.receiptMismatch") })) : null,
    h("p", { class: "notice", role: "status", text: canRecast(receipt) ? rejectedReceiptText(receipt) : describeRollupReceipt(receipt) }),
    canRecast(receipt)
      ? h("button", {
          class: "btn",
          type: "button",
          "data-recast": "",
          text: t("civicRoll.recast.button"),
          onClick: () => {
            // Same nullifier (it comes from this passkey) and the pass already spent on it.
            if (receipt.votePass) state.votePass = { electionId: String(election.id), ...receipt.votePass };
            state.recastSecret = receipt.recastSecret || null;
            state.receipt = null;
            state.step = "ballot";
            state.error = "";
            state.info = t("civicRoll.recast.info");
            paint();
          },
        })
      : null,
    h(
      "ul",
      { class: "meta-list" },
      row(t("vote.castAt", "Handed in"), receipt.at),
      row(t("results.l1Election", "Number on Ethereum"), receipt.l1ElectionId),
      row(t("vote.nullifier"), receipt.nullifier, true),
      row(t("vote.ballotHash"), receipt.commitment, true),
      receipt.passKeyHash ? row(t("vote.passKey", "Key of the voting pass"), receipt.passKeyHash, true) : null,
      receipt.batchNumber != null ? row(t("vote.batch", "Batch"), String(receipt.batchNumber)) : null,
      receipt.l1Tx ? row(t("vote.l1Transaction", "Transaction on Ethereum"), receipt.l1Tx, true) : null
    ),
    h("label", { class: "field", for: "receipt-proof-copy" }, t("vote.receiptToCopy", "Receipt to copy")),
    h("textarea", { id: "receipt-proof-copy", class: "proof-paste", readOnly: true, rows: 7, value: proof }),
    h(
      "div",
      { class: "cluster" },
      h("button", { class: "btn", type: "button", text: t("vote.device.copy"), onClick: () => copyText(proof, announce) }),
      h("button", {
        class: "btn btn-secondary",
        type: "button",
        disabled: Boolean(state.receiptBusy),
        text: state.receiptBusy ? t("common.checking") : t("vote.checkStatus", "Look again"),
        onClick: refresh,
      })
    )
  );
}

function renderReceipt(state, { h, api, announce, election, paint, voteCopy, formatTime, allowRevote }) {
  const receipt = state.receipt || {};
  const proof =
    receipt.proofText ||
    [
      "-----BEGIN ZK-VOTING VOTE RECEIPT-----",
      "schema: zk-voting.receipt.v1",
      election?.id ? `electionId: ${election.id}` : null,
      receipt.nullifier ? `nullifier: ${receipt.nullifier}` : null,
      receipt.ballotHash ? `ballotHash: ${receipt.ballotHash}` : null,
      receipt.token ? `token: ${receipt.token}` : null,
      "-----END ZK-VOTING VOTE RECEIPT-----",
    ]
      .filter(Boolean)
      .join("\n");

  async function onEmail(event) {
    event.preventDefault();
    if (state.emailBusy) return;
    if (!receipt.token) {
      state.error = t("vote.noTokenEmail", "This receipt is only on this device and cannot be sent by email.");
      announce(state.error);
      paintFromReceipt();
      return;
    }
    state.emailBusy = true;
    state.error = "";
    paintFromReceipt();
    try {
      const to = String(state.emailTo || "").trim();
      if (!to) throw new Error(t("vote.typeAddress", "Which email address shall it go to?"));
      if (!state.emailOptIn) throw new Error(t("vote.tickBox", "Tick the box to confirm you want a copy by email."));
      const res = await api("/api/receipts/email", {
        method: "POST",
        // Cookie-less: the send is not tied to the signed-in account.
        credentials: "omit",
        body: { token: receipt.token, email: to, optIn: true },
      });
      state.info = res?.toHint
        ? t("vote.emailedTo", "The receipt is on its way to {email}. It does not say how you voted.", { email: res.toHint })
        : t("vote.emailed", "The receipt is on its way. It does not say how you voted.");
      announce(state.info);
    } catch (err) {
      state.error = err.message || t("vote.emailFailed", "The receipt could not be sent.");
      announce(state.error);
    } finally {
      state.emailBusy = false;
      paintFromReceipt();
    }
  }

  async function onDownload() {
    if (state.downloadBusy) return;
    if (!receipt.token) {
      state.error = t("vote.noTokenPdf", "This receipt is only on this device, and there is no PDF of it.");
      announce(state.error);
      paintFromReceipt();
      return;
    }
    state.downloadBusy = true;
    state.error = "";
    paintFromReceipt();
    try {
      const res = await fetch("/api/receipts/pdf", {
        method: "POST",
        // Cookie-less: the token and nullifier next to a session would say whose ballot this is.
        credentials: "omit",
        headers: { Accept: "application/pdf", "Content-Type": "application/json" },
        body: JSON.stringify({ token: receipt.token, proof }),
      });
      if (!res.ok) {
        let data = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }
        throw serverError(res.status, data, t("vote.pdfNotDownloaded", "The PDF could not be downloaded."));
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "zk-voting-vote-receipt.pdf";
      a.click();
      URL.revokeObjectURL(url);
      const sha = res.headers.get("x-pdf-sha256");
      if (sha) receipt.pdfSha256 = sha;
      announce(t("vote.pdfDone", "The PDF is downloaded. It does not say how you voted."));
    } catch (err) {
      state.error = err.message || t("vote.pdfNotDownloaded", "The PDF could not be downloaded.");
      announce(state.error);
    } finally {
      state.downloadBusy = false;
      paintFromReceipt();
    }
  }

  function paintFromReceipt() {
    paint?.();
  }

  return h(
    "section",
    { class: "receipt", "aria-labelledby": "receipt-heading" },
    h("h2", { id: "receipt-heading", text: t("vote.receiptTitle") }),
    h(
      "p",
      {
        text: voteCopy("vote.receiptHelp"),
      }
    ),
    h("p", {
      class: "field-hint",
      text: t("vote.care.pdfLocked", "The PDF can be printed and copied, but not changed: the site knows its fingerprint, and a changed file no longer fits."),
    }),
    receipt.message ? h("p", { text: receipt.message }) : null,
    receipt.mismatch ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: t("vote.receiptMismatch") })) : null,
    allowRevote && election.state === 2 && receipt.recastSecret && receipt.votePass
      ? h("button", {
          class: "btn btn-secondary",
          type: "button",
          "data-change-vote": "",
          text: t("vote.changeVote"),
          onClick: () => {
            // Same nullifier (it comes from this passkey), and the pass already spent on it.
            state.votePass = { electionId: String(election.id), ...receipt.votePass };
            state.recastSecret = receipt.recastSecret;
            state.receipt = null;
            state.step = "ballot";
            state.error = "";
            state.info = t("vote.changeVoteInfo");
            paint?.();
          },
        })
      : null,
    h(
      "ul",
      { class: "meta-list" },
      h("li", {}, h("span", { class: "lbl", text: t("vote.recorded") }), h("span", { text: receipt.at || receipt.acceptedAtIso || "—" })),
      h("li", {}, h("span", { class: "lbl", text: t("vote.ballotHash") }), h("span", { class: "hex", text: receipt.ballotHash || "—" })),
      h("li", {}, h("span", { class: "lbl", text: t("vote.nullifier") }), h("span", { class: "hex", text: receipt.nullifier || "—" })),
      h("li", {}, h("span", { class: "lbl", text: "PDF" }), h("span", { text: t("receipt.fixed.locked", "Protected against changes") })),
      receipt.pdfSha256
        ? h("li", {}, h("span", { class: "lbl", text: "PDF SHA-256" }), h("span", { class: "hex", text: receipt.pdfSha256 }))
        : null,
      receipt.passKeyHash
        ? h("li", {}, h("span", { class: "lbl", text: t("vote.passKey", "Key of the voting pass") }), h("span", { class: "hex", text: receipt.passKeyHash }))
        : null,
      resultsAreSealed(election)
        ? h("li", {}, h("span", { text: sealedUntilLabel(election, formatTime) }))
        : null,
      receipt.published === false
        ? h("li", {}, h("span", { class: "lbl", text: t("vote.publicProof", "In the public record") }), h("span", { text: t("receipt.fixed.hourOpen", "After the end of this hour") }))
        : receipt.published
          ? h("li", {}, h("span", { class: "lbl", text: t("vote.publicProof", "In the public record") }), h("span", { text: t("vote.disclosed", "Made public") }))
          : null
    ),
    h("label", { class: "field", for: "receipt-proof-copy" }, t("vote.receiptToCopy", "Receipt to copy")),
    h("textarea", {
      id: "receipt-proof-copy",
      class: "proof-paste",
      readOnly: true,
      rows: 10,
      value: proof,
    }),
    h(
      "div",
      { class: "cluster" },
      h("button", {
        class: "btn",
        type: "button",
        text: t("vote.copyProof", "Copy the receipt"),
        onClick: () => {
          rememberProof(proof);
          return copyText(proof, announce);
        },
      }),
      h("button", {
        class: "btn btn-secondary",
        type: "button",
        disabled: state.downloadBusy || !receipt.token,
        text: state.downloadBusy ? t("vote.preparingPdf", "Making the PDF…") : t("vote.downloadPdf", "Download as a PDF"),
        onClick: onDownload,
      }),
      h("a", {
        class: "btn btn-secondary",
        href: "/receipt",
        "data-nav": "",
        text: t("vote.openReceiptCheck", "Check a receipt"),
        onClick: () => rememberProof(proof),
      })
    ),
    h(
      "details",
      { class: "receipt-email-optin" },
      h("summary", { text: t("vote.emailCopy", "Send me a copy by email (only if you want)") }),
      h(
        "form",
        { class: "stack receipt-email-form", onSubmit: onEmail },
        h("p", {
          class: "field-hint",
          text: t("vote.care.emailWhat", "A receipt that you download or copy stays on this device. By email it also lies in your mailbox and with your mail provider, and whoever has it can look up at /receipt that this ballot counts. The email names the vote and the receipt, not how you voted. The site does not write down with the ballot that it was sent."),
        }),
        h(
          "label",
          { class: "field", for: "receipt-email" },
          t("vote.emailAddress", "Email address"),
          h("input", {
            id: "receipt-email",
            name: "email",
            type: "email",
            autocomplete: "off",
            required: true,
            value: state.emailTo,
            onInput: (event) => {
              state.emailTo = event.target.value;
            },
          })
        ),
        h(
          "label",
          { class: "field field-check", for: "receipt-email-optin" },
          h("input", {
            id: "receipt-email-optin",
            type: "checkbox",
            checked: Boolean(state.emailOptIn),
            onChange: (event) => {
              state.emailOptIn = event.target.checked;
            },
          }),
          ` ${t("vote.emailAgree", "I understand that, and want the receipt by email.")}`
        ),
        h("button", {
          class: "btn btn-secondary",
          type: "submit",
          disabled: state.emailBusy || !receipt.token,
          text: state.emailBusy ? t("feedback.submitting") : t("vote.emailMe", "Send me the receipt"),
        })
      )
    )
  );
}

/** A random secret kept in the receipt (or the one given), and its SHA-256 to send with the ballot. */
async function recastSecret(secret) {
  const bytes = secret ? Uint8Array.from(secret.match(/../g), (b) => parseInt(b, 16)) : crypto.getRandomValues(new Uint8Array(32));
  const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return { secret: hex(bytes), tag: hex(digest) };
}
