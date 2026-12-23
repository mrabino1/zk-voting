/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * Voter home and application shell for the ZK-Voting Node SPA.
 */

import { brandName } from "./brand.js";
import { noAnswer, serverError } from "./errors.js";
import { getLocale, LOCALE_EVENT, parts, regionTag, t } from "./i18n.js";
import { electionTypeLabel, resultsAreSealed, sealedUntilLabel } from "./election-type-ui.js";
import { fetchWithStandbyRetry } from "./standby-retry.js";
import { startRouter, navigate, currentRoute } from "./router.js";
import * as wallet from "./passkey-wallet.js";
import { renderRegister } from "./register.js";
import { isDeviceVote } from "./ballot-v2.js";
import { renderMessages } from "./messages.js";
import { renderVote, SAMPLE_QUESTIONS } from "./vote.js";
import { questionsOf, typeLabel } from "./ballot.js";
import { renderElectionInfo, renderOptionInfo } from "./info.js";
import { renderResults, renderResultsIndex } from "./results.js";
import { SESSION_EVENT, logout, mountSignInPanel } from "./signin.js";
import { loadSetupStatus, renderSetup, setupRedirectFor } from "./setup.js";
import { entropySetupSteps } from "./setup-entropy.js";
import { siteSetupSteps } from "./setup-site.js";
import {
  registerEthAccount,
  removeBoundEmail,
  removePasskey,
  setActiveEthAddress,
  setPrimaryEmail,
} from "./identity-methods.js";
import {
  atPasskeyCap,
  identityCapNote,
  renderCivicCredentials,
  renderEmailAccounts,
  renderEthAccounts,
  renderPasskeyAccounts,
} from "./identity-accounts.js";
import { renderEmailVerifyPage, renderProfilePage } from "./person-pages.js";
import { renderPinManager } from "./pin-pad.js";
import { renderApiKeysSection } from "./api-keys.js";
import {
  COMMUNITY_URL,
  applyAudienceChrome,
  audienceOf,
  homeDestination,
} from "./audience.js";
import { allowSampleRoll, footerMetaKey, namedVotingHost, ownSite, paintClientHost, showsDemoChrome } from "./host-chrome.js";
import { renderVoteDesk, renderVoteForm, renderVotes } from "./office-votes.js";
import { renderAbout, renderFaq, renderPublicHome, renderSignIn } from "./public-pages.js";
import { renderLandingPage } from "./landing.js";
import { isLandingPreview, isSafeMode, loadSiteTheme } from "./site-theme.js";
import { civicContestCard, contestGrid } from "./contests.js";
import { renderPollDetail, renderPollResults, renderPollVote, renderPollsIndex } from "./polls.js";
import { renderPollPropose } from "./poll-propose.js";
import { renderDelegateDetail, renderDelegatesIndex } from "./delegates.js";
import { renderTerms } from "./terms.js";
import { renderFeedback } from "./feedback.js";
import { renderReceiptPortal } from "./receipt.js";
import { renderOutcomesIndex, renderOutcomesDetail } from "./outcomes.js";
import { renderOutcomeVerify } from "./outcome-verify.js";
import {
  loadPublicCms,
  renderCmsPage,
  renderOfficePageEditor,
  renderOfficePages,
  renderOfficeSite,
} from "./cms.js";

const VOTER_STORE_KEY = "zk-voting.voter.v1";

const STATE_KEYS = {
  0: "status.election.created",
  1: "status.election.rollFrozen",
  2: "status.election.open",
  3: "status.election.closed",
  4: "status.election.tallied",
};

const STATE_CLASS = {
  0: "status-created",
  1: "status-rollfrozen",
  2: "status-open",
  3: "status-closed",
  4: "status-tallied",
};

const REASON_CODES = {
  1: "NOT_OF_AGE",
  2: "NOT_RESIDENT",
  3: "NOT_CITIZEN_OR_MEMBER",
  4: "DUPLICATE_IDENTITY",
  5: "DECEASED",
  6: "MOVED_OUT",
  7: "DISTRICT_MISMATCH",
  8: "ALREADY_VOTED",
  9: "COURT_ORDER",
  10: "INELIGIBLE_STATUS",
  11: "FRAUD_HOLD",
  12: "EXPIRED_OR_SUSPENDED",
  13: "SANCTION_OR_PROHIBITION",
  14: "OTHER",
};

export function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === "class" || key === "className") node.className = value;
    else if (key === "for" || key === "htmlFor") node.htmlFor = value;
    else if (key === "text") node.textContent = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key === "style" && typeof value === "object") Object.assign(node.style, value);
    else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === "aria" && typeof value === "object") {
      for (const [a, av] of Object.entries(value)) node.setAttribute(`aria-${a}`, String(av));
    } else if (key === "value" && "value" in node) node.value = value;
    else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function fill(node, ...children) {
  node.replaceChildren(...children.flat(Infinity).filter((c) => c != null && c !== false));
}

export async function api(path, options = {}) {
  const headers = {
    Accept: "application/json",
    // What the site then sends by email is in the language of the page.
    "X-Site-Language": getLocale(),
    ...(options.body != null ? { "Content-Type": "application/json" } : {}),
    ...(options.headers || {}),
  };
  const res = await fetchWithStandbyRetry(path, {
    credentials: "same-origin",
    ...options,
    headers,
    body:
      options.body == null || typeof options.body === "string"
        ? options.body
        : JSON.stringify(options.body),
  }).catch((err) => Promise.reject(noAnswer(err)));
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }
  if (!res.ok) throw serverError(res.status, data);
  return data;
}

function asList(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.elections)) return data.elections;
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.data)) return data.data;
  return [];
}

/** `cancelled`: what the vote says about being called off; it then stays in the state that it was in. */
export function electionStateInfo(state, cancelled = null) {
  const n = Number(state);
  if (cancelled) return { code: Number.isFinite(n) ? n : 0, label: t("results.device.cancelled"), className: "status-created" };
  return {
    code: Number.isFinite(n) ? n : 0,
    label: STATE_KEYS[n] ? t(STATE_KEYS[n]) : t("status.election.state", { state }),
    className: STATE_CLASS[n] || "status-created",
  };
}

export function formatTime(value) {
  if (value == null || value === "") return "—";
  let ms = Number(value);
  if (!Number.isFinite(ms)) {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return String(value);
    ms = parsed;
  } else if (ms < 1e12) {
    ms *= 1000;
  }
  try {
    return new Intl.DateTimeFormat(regionTag(), {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

export function electionRefEquals(election, ref) {
  if (!election || ref == null || ref === "") return false;
  const r = String(ref);
  if (String(election.id) === r) return true;
  if (election.shortCode && String(election.shortCode) === r) return true;
  if (election.localElectionId != null && String(election.localElectionId) === r) return true;
  if (Array.isArray(election.aliases) && election.aliases.some((a) => String(a) === r)) return true;
  return false;
}

export function localElectionIdOf(election) {
  if (election?.localElectionId != null && String(election.localElectionId) !== "") {
    return String(election.localElectionId);
  }
  return String(election?.id ?? "");
}

export function unixSeconds(value) {
  if (value == null || value === "") return null;
  let n = Number(value);
  if (!Number.isFinite(n)) {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) return null;
    return Math.floor(parsed / 1000);
  }
  if (n > 1e12) n = Math.floor(n / 1000);
  return n;
}

export function normalizeElection(raw, now = Math.floor(Date.now() / 1000)) {
  if (!raw || typeof raw !== "object") return null;
  const params = raw.params || {};
  const id = String(raw.id ?? raw.electionId ?? raw.election_id ?? "");
  let state = raw.state ?? raw.statusCode ?? raw.status;
  if (typeof state === "string") {
    const map = {
      created: 0,
      rollfrozen: 1,
      roll_frozen: 1,
      open: 2,
      closed: 3,
      tallied: 4,
    };
    state = map[state.toLowerCase().replace(/\s+/g, "")] ?? state;
  }
  state = Number(state);
  const startTime = unixSeconds(raw.startTime ?? raw.start ?? params.startTime);
  const cutoffTime = unixSeconds(raw.cutoffTime ?? raw.cutoff ?? params.cutoffTime);
  if (!Number.isFinite(state)) {
    if (raw.tallied) state = 4;
    else if (cutoffTime && now >= cutoffTime) state = 3;
    else if (startTime && now >= startTime) state = 2;
    else if (raw.rollFrozen) state = 1;
    else state = 0;
  }
  const questions = raw.questions || raw.ballot?.questions || raw.ballotSpec?.questions || [];
  return {
    ...raw,
    id,
    shortCode: raw.shortCode || raw.short_code || null,
    localElectionId:
      raw.localElectionId != null
        ? String(raw.localElectionId)
        : raw.on_chain_election_id != null
          ? String(raw.on_chain_election_id)
          : null,
    aliases: Array.isArray(raw.aliases) ? raw.aliases.map((a) => String(a)) : [],
    links: raw.links || null,
    title: raw.title || params.title || t("sample.electionFallback", { id }),
    jurisdiction:
      raw.jurisdiction ||
      raw.jurisdictionName ||
      raw.jurisdictionLabel ||
      (raw.jurisdictionId ? String(raw.jurisdictionId) : t("sample.jurisdictionFallback")),
    jurisdictionId: raw.jurisdictionId || params.jurisdictionId || null,
    state,
    startTime,
    cutoffTime,
    participantCount: Number(raw.participantCount ?? raw.participants ?? 0) || 0,
    maxParticipants: Number(raw.maxParticipants ?? params.maxParticipants ?? 0) || 0,
    questionCount: Number(raw.questionCount ?? params.questionCount ?? questions.length) || questions.length,
    rollFrozen: Boolean(raw.rollFrozen) || state >= 1,
    ballotSpecHash: raw.ballotSpecHash || params.ballotSpecHash || null,
    ballotMethod: raw.ballotMethod || params.ballotMethod || "plurality",
    eligibleRoot: raw.eligibleRoot || null,
    disqualificationRoot: raw.disqualificationRoot || null,
    description: raw.description || raw.summary || "",
    questions,
  };
}

export function sampleElections(now = Math.floor(Date.now() / 1000)) {
  return [
    {
      id: "3f1c0a6e-9b2d-4e11-8c7a-1a2b3c4d5e01",
      shortCode: "nbrdge2k3m",
      localElectionId: "1",
      aliases: ["1"],
      title: "City of Northbridge General Municipal Election",
      jurisdiction: "City of Northbridge",
      jurisdictionId: "northbridge",
      state: 2,
      startTime: now - 86400,
      cutoffTime: now + 86400 * 12,
      participantCount: 1840,
      maxParticipants: 0,
      questionCount: 2,
      rollFrozen: true,
      ballotSpecHash: "0x" + "ab".repeat(32),
      description: "Mayor is not on this ballot. Council at-large and one ordinance.",
      questions: SAMPLE_QUESTIONS,
    },
    {
      id: "7a8b9c0d-1e2f-4a3b-9c4d-5e6f70819202",
      shortCode: "ctymeas4n8",
      localElectionId: "2",
      aliases: ["2"],
      title: "County Measure A — Public Library Bond",
      jurisdiction: "Northbridge County",
      jurisdictionId: "northbridge-county",
      state: 1,
      startTime: now + 86400 * 3,
      cutoffTime: now + 86400 * 20,
      participantCount: 22011,
      maxParticipants: 0,
      questionCount: 1,
      rollFrozen: true,
      description: "Roll is certified. Voting opens at the published start time.",
      questions: [SAMPLE_QUESTIONS[0]],
    },
    {
      id: "4b5c6d7e-8f90-41a2-a3b4-c5d6e7f80903",
      shortCode: "schbrd5p2q",
      localElectionId: "3",
      aliases: ["3"],
      title: "School Board, District 4",
      jurisdiction: "Northbridge Unified School District",
      jurisdictionId: "nusd",
      state: 3,
      startTime: now - 86400 * 20,
      cutoffTime: now - 3600,
      participantCount: 903,
      maxParticipants: 0,
      questionCount: 1,
      rollFrozen: true,
      description: "Polls are closed. Tally has not been posted.",
      questions: [SAMPLE_QUESTIONS[1]],
    },
    {
      id: "90ab12cd-34ef-4a56-8b78-90abcdef0404",
      shortCode: "stref6q3r4",
      localElectionId: "4",
      aliases: ["4"],
      title: "Statewide special referendum — transit authority",
      jurisdiction: "State of example",
      jurisdictionId: "state-ex",
      state: 4,
      startTime: now - 86400 * 40,
      cutoffTime: now - 86400 * 10,
      participantCount: 501204,
      maxParticipants: 0,
      questionCount: 1,
      rollFrozen: true,
              description: "Tally posted. Receipts list hashes only and cannot prove which option you marked.",
      questions: [SAMPLE_QUESTIONS[0]],
    },
    {
      id: "11223344-5566-4777-8899-aabbccdde505",
      shortCode: "wrkcbd7s4t",
      localElectionId: "5",
      aliases: ["5"],
      title: "Workers’ cooperative board (annual)",
      jurisdiction: "Northbridge Food Cooperative",
      jurisdictionId: "nfc",
      state: 0,
      startTime: now + 86400 * 14,
      cutoffTime: now + 86400 * 21,
      participantCount: 40,
      maxParticipants: 0,
      questionCount: 2,
      rollFrozen: false,
      description: "Registration is open. The clerk has not frozen the roll.",
      questions: SAMPLE_QUESTIONS,
    },
  ].map((e) => normalizeElection(e, now));
}

export function readVoterStore() {
  try {
    const raw = localStorage.getItem(VOTER_STORE_KEY);
    if (!raw) return { registrations: {}, votes: {} };
    const parsed = JSON.parse(raw);
    return {
      registrations: parsed.registrations || {},
      votes: parsed.votes || {},
    };
  } catch {
    return { registrations: {}, votes: {} };
  }
}

export function writeVoterStore(next) {
  localStorage.setItem(VOTER_STORE_KEY, JSON.stringify(next));
}

export function recordRegistration(electionId, payload) {
  const store = readVoterStore();
  store.registrations[String(electionId)] = {
    at: new Date().toISOString(),
    identityCommitment: payload.identityCommitment,
    status: payload.status || "registered",
  };
  writeVoterStore(store);
}

export function recordVoteReceipt(electionId, payload) {
  const store = readVoterStore();
  store.votes[String(electionId)] = {
    at: payload.at || new Date().toISOString(),
    ballotHash: payload.ballotHash,
    nullifier: payload.nullifier,
    userOpHash: payload.userOpHash,
    token: payload.token || null,
    proofText: payload.proofText || null,
    published: payload.published,
    nextPublishAt: payload.nextPublishAt,
    choiceOmitted: true,
    // What this browser needs to check or replace its ballot after a reload. None of it says
    // how the ballot voted; `recastSecret` never leaves here except to replace that ballot.
    ...Object.fromEntries(RECEIPT_EXTRAS.filter((k) => payload[k] != null).map((k) => [k, payload[k]])),
  };
  writeVoterStore(store);
}

/** For a ballot that never arrived: its voter makes it once more. */
export function forgetVoteReceipt(electionId) {
  const store = readVoterStore();
  delete store.votes[String(electionId)];
  writeVoterStore(store);
}

const RECEIPT_EXTRAS = [
  "rollup",
  "l1ElectionId",
  "rollupAddress",
  "chainId",
  "commitment",
  "status",
  "batchNumber",
  "l1Tx",
  "reason",
  "mismatch",
  "passKeyHash",
  "votePass",
  "recastSecret",
  // A ballot that this device made and proved (device-vote.js).
  "device",
  "vote",
  "place",
  "election",
  "earlier",
];

export function announce(message) {
  const live = document.getElementById("live");
  if (live) live.textContent = message;
}

export function setTitle(page) {
  const named = page && page !== brandName();
  const clientHost = typeof document !== "undefined" && document.documentElement?.dataset?.clientHost === "1";
  document.title = named ? `${page} — ${brandName()}` : clientHost ? brandName() : t("chrome.titleHome");
  // Decorative top-bar breadcrumb (aria-hidden); the document title stays the accessible source.
  const crumb = typeof document.getElementById === "function" ? document.getElementById("topbar-crumb") : null;
  // From here on both name this page, so another language must not bring back the words of index.html.
  if (typeof document.querySelector === "function") document.querySelector("title")?.removeAttribute("data-i18n");
  if (crumb) {
    crumb.removeAttribute("data-i18n");
    crumb.textContent = named ? page : t("chrome.home", "Home");
  }
}

export function reasonLabel(code) {
  if (code == null || code === "") return null;
  return REASON_CODES[Number(code)] ? t(`reasons.${REASON_CODES[Number(code)]}`) : String(code);
}

function voterKeys(election) {
  const keys = [String(election.id)];
  if (election.shortCode) keys.push(String(election.shortCode));
  if (election.localElectionId != null) keys.push(String(election.localElectionId));
  for (const a of election.aliases || []) keys.push(String(a));
  return keys;
}

function voterStatusForElection(election, me, store) {
  const keys = voterKeys(election);
  if (keys.some((k) => store.votes[k])) return { key: "recorded", label: t("status.voter.recorded"), className: "status-recorded" };
  const remote = keys.map((k) => me?.elections?.[k] || me?.statuses?.[k]).find(Boolean);
  if (remote) {
    const status = String(remote.status || remote).toLowerCase();
    if (status.includes("disqual")) {
      return {
        key: "disqualified",
        label: remote.reasonCode
          ? t("status.voter.disqualifiedReason", { reason: reasonLabel(remote.reasonCode) })
          : t("status.voter.disqualified"),
        className: "status-disqualified",
      };
    }
    if (status.includes("pending")) return { key: "pending", label: t("status.voter.pending"), className: "status-pending" };
    if (status.includes("eligible")) return { key: "eligible", label: t("status.voter.eligible"), className: "status-eligible" };
    if (status.includes("register")) return { key: "registered", label: t("status.voter.registered"), className: "status-eligible" };
  }
  if (me?.disqualified || me?.isDisqualified) {
    return { key: "disqualified", label: t("status.voter.disqualified"), className: "status-disqualified" };
  }
  if (keys.some((k) => store.registrations[k])) {
    if (election.state === 2) return { key: "eligible", label: t("status.voter.eligibleDevice"), className: "status-eligible" };
    return { key: "registered", label: t("status.voter.registeredDevice"), className: "status-eligible" };
  }
  return { key: "not_registered", label: t("status.voter.notRegistered"), className: "status-created" };
}

export async function loadElections() {
  const named = !allowSampleRoll(chromeHostConfig);
  try {
    const data = await api("/api/elections");
    const list = asList(data).map((row) => normalizeElection(row)).filter(Boolean);
    if (list.length || named) return { elections: list, source: "api" };
  } catch {
    if (named) return { elections: [], source: "unavailable" };
  }
  return { elections: sampleElections(), source: "sample" };
}

export async function loadElection(id) {
  const named = !allowSampleRoll(chromeHostConfig);
  try {
    const data = await api(`/api/elections/${encodeURIComponent(id)}`);
    const raw = data?.election || data;
    const normalized = normalizeElection(raw);
    if (normalized?.id) {
      return { election: normalized, source: "api" };
    }
  } catch {
    if (named) return { election: null, source: "missing" };
  }
  if (named) return { election: null, source: "missing" };
  const sample = sampleElections().find((e) => electionRefEquals(e, id));
  if (sample) return { election: sample, source: "sample" };
  return { election: null, source: "missing" };
}

export async function loadMe() {
  try {
    const data = await api("/api/me");
    const user = data?.me || data?.user || (data?.id ? data : null);
    if (!data && !user) return null;
    return {
      ...data,
      user,
      status:
        data?.status ||
        (user ? `${user.role || "voter"}${user.handle ? ` · ${user.handle}` : ""}` : null),
      elections: data?.elections || user?.elections || {},
    };
  } catch {
    return null;
  }
}

let chromeMe = null;
let chromeExtra = [];
let chromePollsEnabled = false;

let chromeHostConfig;

export function bindHostConfig(config) {
  chromeHostConfig = config;
}

function applyHostChrome(config) {
  if (config !== undefined) bindHostConfig(config);
  const demo = showsDemoChrome(chromeHostConfig);
  const chip = document.getElementById("topbar-demo");
  if (chip) chip.hidden = !demo;
  const footerDemo = document.getElementById("footer-demo");
  if (footerDemo) footerDemo.hidden = !demo;
  const meta = document.getElementById("footer-meta");
  if (meta && !namedVotingHost(chromeHostConfig)) {
    const key = footerMetaKey(chromeHostConfig);
    meta.setAttribute("data-i18n", key);
    meta.textContent = t(key);
  }
  paintFooterAbout();
  paintClientHost(document, chromeHostConfig);
}

/**
 * "What ZK Voting is…" in the footer. The server finds these links by the exact words around them
 * in index.html, and may take one out (src/siteIdentity.mjs), so they cannot have marks there.
 */
function paintFooterAbout() {
  const about = document.getElementById("footer-about");
  if (!about) return;
  const links = [...about.querySelectorAll("a")];
  const forum = links.find((a) => a.getAttribute("href") === COMMUNITY_URL);
  const site = links.find((a) => a !== forum);
  if (forum) forum.textContent = t("chrome.forum", "community forum");
  fill(
    about,
    site ? parts(t("chrome.whatIsThis", "What ZK Voting is and why it matters: {site}"), { site }) : null,
    site && forum ? " · " : null,
    forum ? parts(t("chrome.discuss", "Discuss it on the {forum}"), { forum }) : null
  );
  about.removeAttribute("lang");
}

function updateNav(route, me, extraNav = [], pollsEnabled = false) {
  chromeMe = me;
  chromeExtra = extraNav;
  chromePollsEnabled = pollsEnabled;
  applyAudienceChrome(document, {
    audience: audienceOf(me),
    currentPath: route.path,
    routeName: route.name,
    spa: true,
    extraNav,
    pollsEnabled,
    clientHost: namedVotingHost(chromeHostConfig),
  });
  paintClientHost(document, chromeHostConfig);
}

function ctx() {
  return {
    h,
    api,
    fill,
    navigate,
    announce,
    wallet,
    formatTime,
    electionStateInfo,
    electionRefEquals,
    localElectionIdOf,
    normalizeElection,
    loadElections,
    loadElection,
    loadMe,
    sampleElections,
    readVoterStore,
    recordRegistration,
    recordVoteReceipt,
    forgetVoteReceipt,
    reasonLabel,
    setTitle,
    SAMPLE_QUESTIONS,
    mountSignInPanel,
    me: null,
  };
}

function electionCard(election, me, store) {
  const st = electionStateInfo(election.state, election.cancelled);
  const vs = voterStatusForElection(election, me, store);
  const canVote = election.state === 2 && vs.key !== "disqualified" && vs.key !== "recorded";
  // A poll's roll is closed once frozen. A civic vote's roll lives on L1, which accepts
  // new voters until startTime (ZkVotingRollup.registerVoters → _beforeStart).
  const rollOpen =
    election.state === 0 ||
    (election.state === 1 && election.electionTypeName === "vote" && Date.now() / 1000 < Number(election.startTime));
  const canRegister = rollOpen && vs.key === "not_registered";
  const roll = election.maxParticipants
    ? t("desk.rollCap", "{count} registered, at most {cap}", { count: election.participantCount, cap: election.maxParticipants })
    : t("desk.rollUnlimited", "{count} registered", { count: election.participantCount });
  const card = civicContestCard(h, election, {
    formatTime,
    state: st,
    typeLabel: `${electionTypeLabel(election)} · ${vs.label}`,
    href: `/vote/${encodeURIComponent(election.id)}`,
    sealedText: resultsAreSealed(election) ? sealedUntilLabel(election, formatTime) : "",
    roll,
    foot: canVote ? t("desk.openMark", "Open: you can vote") : vs.label,
    actions: [
      canVote
        ? h("a", { class: "btn", href: `/vote/${encodeURIComponent(election.id)}`, "data-nav": "", text: t("desk.markBallot", "Vote") })
        : vs.key === "recorded"
          ? h("a", { class: "btn btn-secondary", href: `/vote/${encodeURIComponent(election.id)}`, "data-nav": "", text: t("desk.viewReceipt", "See my receipt") })
          : h("a", { class: "btn btn-secondary", href: `/vote/${encodeURIComponent(election.id)}`, "data-nav": "", text: election.state === 2 ? t("desk.openBallot", "Open the ballot") : t("desk.electionDetail", "More about it") }),
      canRegister
        ? h("a", { class: "btn btn-secondary", href: `/register?election=${encodeURIComponent(election.id)}`, "data-nav": "", text: t("chrome.navRegister") })
        : null,
      h("a", {
        class: election.state >= 4 ? "btn" : "btn btn-secondary",
        href: `/elections/${encodeURIComponent(election.id)}/results`,
        "data-nav": "",
        text: resultsAreSealed(election) ? t("results.sealedStatus") : election.state >= 4 ? t("vote.results") : t("results.resultsStatus"),
      }),
      h("a", {
        class: "btn btn-secondary",
        href: `/elections/${encodeURIComponent(election.id)}/info`,
        "data-nav": "",
        text: t("elections.info", "Info"),
      }),
    ],
  });
  // The wrap owns the list item so the question preview is inside it, not a sibling of the list.
  card.removeAttribute("role");
  return h("div", { class: "contest-card-wrap", role: "listitem" }, card, aspectPreview(election, h));
}

function electionGrid(elections, me, store, emptyText) {
  if (!elections.length) {
    return h("div", { class: "notice" }, h("p", { text: emptyText }));
  }
  return contestGrid(h, elections.map((election) => electionCard(election, me, store)));
}

/** What this site offers (src/signInWays.mjs), and whether one of these votes asks for a PIN. */
const offers = (way) => chromeHostConfig?.auth?.[way] !== false;
const wantsPin = (elections) => elections.some((e) => Number(e.state) < 3 && !isDeviceVote(e));

/**
 * The voter's to-do list, in the order they do it. Each item is done or not, with
 * one link to where it gets done. Mirrors what the ballot page checks before casting.
 */
function readinessSteps({ me, walletRecord, yours, store }) {
  const identity = me?.identity || {};
  const emailOk = Boolean(identity.primaryEmail) || (identity.emails || []).some((e) => e.verified);
  const passkeyOk = Boolean(walletRecord && !walletRecord.staleWrap);
  const pinOk = Boolean(identity.pinBound);
  const onRoll = yours.length > 0;
  const openForMe = yours.filter((e) => e.state === 2 && !["disqualified", "recorded"].includes(voterStatusForElection(e, me, store).key));
  const steps = [
    offers("emailLogin") && {
      id: "email",
      done: emailOk,
      text: emailOk ? t("desk.emailVerified", "Your email address is confirmed ({email}).", { email: identity.primaryEmail || t("desk.onFile", "on file") }) : t("desk.verifyEmail", "Confirm your email address. Codes and receipts go there."),
      href: "/verify",
      cta: t("chrome.navVerify"),
    },
    {
      id: "passkey",
      done: passkeyOk,
      text: passkeyOk
        ? t("desk.passkeyReady", "This device has your passkey.")
        : walletRecord?.staleWrap
          ? t("desk.passkeyOld", "The passkey on this device is from an old version. Make a new one.")
          : t("desk.care.createPasskey", "Make a passkey on this device. It keeps your ballot secret and shows that it is valid."),
      href: "/register",
      cta: walletRecord?.staleWrap ? t("passkey.reset", "Make a new passkey") : t("register.createPasskey"),
    },
    wantsPin(yours) && {
      id: "pin",
      done: pinOk,
      text: pinOk ? t("desk.pinSet", "Your vote PIN is set.") : t("desk.setPin", "Set a vote PIN of 4 to 8 digits. For some polls you tap it when you hand in your ballot."),
      href: "#vote-pin",
      cta: t("desk.setPinButton", "Set a PIN"),
    },
    {
      id: "register",
      done: onRoll,
      text: onRoll
        ? (yours.length === 1
            ? t("desk.onOneRoll", "You are on the roll of one vote.")
            : t("desk.onRolls", "You are on the roll of {count} votes.", { count: yours.length }))
        : t("desk.registerFirst", "Register for a vote, so that you are on its roll."),
      href: "#more-heading",
      cta: t("desk.findElection", "Find a vote"),
    },
  ].filter(Boolean);
  const ready = steps.every((st) => st.done);
  let vote;
  if (openForMe.length) {
    const titles = openForMe.map((e) => e.title).join(", ");
    vote = {
      id: "vote",
      done: false,
      text: openForMe.length === 1
        ? t("desk.oneBallotOpen", "You can vote now: {titles}.", { titles })
        : t("desk.ballotsOpen", "You can vote now, in {count} votes: {titles}.", { count: openForMe.length, titles }),
      href: `/vote/${encodeURIComponent(openForMe[0].id)}`,
      cta: t("desk.voteNow", "Vote now"),
      primary: true,
    };
  } else {
    const upcoming = yours
      .filter((e) => e.state < 2)
      .sort((a, b) => Number(a.startTime) - Number(b.startTime))[0];
    vote = {
      id: "vote",
      done: false,
      text: upcoming
        ? t("desk.noneOpenNext", "You cannot vote on anything right now. Next: {title}, from {when}.", { title: upcoming.title, when: formatTime(upcoming.startTime) })
        : t("desk.noneOpen", "You cannot vote on anything right now."),
      href: null,
      cta: null,
    };
  }
  return { steps, vote, ready };
}

function renderReadiness(bundle, yours) {
  const { steps, vote, ready } = readinessSteps({ ...bundle, yours });
  const done = steps.filter((st) => st.done).length;
  const item = (st, n) =>
    h(
      "li",
      { class: `ready-step ${st.done ? "is-done" : st.href ? "is-todo" : "is-wait"}` },
      h("span", { class: "ready-mark", "aria-hidden": "true", text: st.done ? "✓" : String(n) }),
      h(
        "span",
        { class: "ready-text" },
        h("span", { class: "visually-hidden", text: `${st.done ? t("desk.stepDone", "Done:") : st.href ? t("desk.stepTodo", "To do:") : t("desk.stepStatus", "Status:")} ` }),
        st.text
      ),
      !st.done && st.href
        ? h("a", {
            class: st.primary ? "btn" : "btn btn-secondary",
            href: st.href,
            ...(st.href.startsWith("/")
              ? { "data-nav": "" }
              : {
                  // Same-page target: scroll there without a hash change (which re-renders the desk).
                  onClick: (event) => {
                    event.preventDefault();
                    const target = document.getElementById(st.href.slice(1));
                    if (!target) return;
                    if (target.closest("details")) target.closest("details").open = true;
                    target.scrollIntoView({ block: "start", behavior: "smooth" });
                    target.focus({ preventScroll: true });
                  },
                }),
            text: st.cta,
          })
        : null
    );
  return h(
    "section",
    { class: "panel ready-panel", "aria-labelledby": "ready-heading" },
    h("h2", { id: "ready-heading", text: ready ? t("desk.ready", "You are ready to vote") : t("desk.getReady", "Before you can vote") }),
    h("p", {
      class: "field-hint",
      text: ready ? t("desk.readyText", "Everything is set up on this device.") : t("desk.progress", "{done} of {total} done. You do this once; then voting takes about a minute.", { done, total: steps.length }),
    }),
    h("ol", { class: "ready-list" }, ...steps.map((st, i) => (ready ? null : item(st, i + 1))).filter(Boolean), item(vote, steps.length + 1))
  );
}

/** Whether the reader has unfolded their account; it stays so when the page is drawn anew. */
let accountOpen = false;

function renderDesk(main, route, bundle) {
  const { elections, source, me, walletRecord, store, outcomeSubscriptions } = bundle;
  const signedIn = Boolean(me?.user);
  const yours = elections.filter((election) => voterStatusForElection(election, me, store).key !== "not_registered");
  const others = elections.filter((election) => voterStatusForElection(election, me, store).key === "not_registered");
  const refresh = async () => {
    const next = await loadDeskBundle();
    renderDesk(main, route, next);
  };

  main.replaceChildren(
    ...[
    h(
      "div",
      { class: "page-head" },
      h("p", { class: "kicker", text: t("chrome.navDesk") }),
      h("h1", { text: signedIn ? t("desk.title", "Your votes") : t("desk.signInTitle", "Sign in to see your votes") }),
      h(
        "p",
        { class: "lede" },
        signedIn
          ? t("desk.care.lede", "You are signed in as {handle}. Nobody can see here, or on a receipt, how you voted.", { handle: me.user.handle })
          : t("desk.signInLede", "Then you see what you can vote on, and your receipts.")
      ),
      source === "sample"
        ? h(
            "div",
            { class: "notice", role: "status" },
            h("p", {
              text: t("desk.sampleRoll", "These votes are made up: this demo has none of its own right now."),
            })
          )
        : null,
      signedIn
        ? h(
            "div",
            { class: "cta-row" },
            h("a", { class: "btn btn-secondary", href: "/receipt", "data-nav": "", text: t("home.checkReceipt", "Check a receipt") }),
            h("a", { class: "btn btn-secondary", href: "/elections", "data-nav": "", text: t("desk.allResults", "All results") }),
            h("a", { class: "btn btn-secondary", href: "/outcomes", "data-nav": "", text: t("outcomes.monitor", "Results that were checked") }),
            audienceOf(me) === "officer"
              ? h("a", { class: "btn btn-secondary", href: "/office", "data-nav": "", text: t("home.adminHub", "Votes and polls") })
              : null,
            h("button", {
              class: "btn btn-secondary",
              type: "button",
              text: t("signin.signOut"),
              onClick: async () => {
                await logout();
                navigate("/");
              },
            })
          )
        : null
    ),
    signedIn ? null : h("div", { id: "sign-in-root" }),
    signedIn ? renderMessages(h, { api, notices: bundle.notices, prefs: bundle.messagePrefs, onRefresh: refresh }) : null,
    signedIn ? renderReadiness(bundle, yours) : null,
    h(
      "section",
      { "aria-labelledby": "yours-heading" },
      h("h2", { id: "yours-heading", text: t("desk.yours", "Votes that you are registered for") }),
      electionGrid(
        yours,
        me,
        store,
        signedIn
          ? t("desk.noneYours", "You are not registered for a vote yet. You can register for one below.")
          : t("desk.signInYours", "Sign in to see the votes that you are registered for.")
      )
    ),
    h(
      "section",
      { "aria-labelledby": "more-heading" },
      h("h2", { id: "more-heading", tabindex: "-1", text: t("desk.others", "Other votes that you can register for") }),
      electionGrid(others, me, store, t("desk.noOthers", "There are no other votes here."))
    ),
    signedIn
      ? h(
          "details",
          { class: "desk-advanced", id: "account", open: accountOpen, onToggle: (event) => (accountOpen = event.target.open) },
          h("summary", {}, h("h2", { text: t("desk.identity", "Your account and how you sign in") })),
          renderDeviceStatus(walletRecord, me, store, { api, onRefresh: refresh, pin: wantsPin(yours) })
        )
      : null,
    offers("emailLogin")
      ? h(
          "details",
          { class: "desk-advanced" },
          h("summary", {}, h("h2", { text: t("desk.reports", "Official results by email") })),
          h("p", {
            text: t("desk.reportsText", "If you want, you get the official result as a PDF when a vote is counted. Voting alone never signs you up for it."),
          }),
          renderOutcomeSubscriptions(outcomeSubscriptions, { h, api, onRefresh: refresh })
        )
      : null,
    signedIn
      ? h(
          "details",
          { class: "desk-advanced" },
          h("summary", {}, h("h2", { text: t("desk.advanced", "For programs: API keys") })),
          renderApiKeysSection(h, { api, keys: bundle.apiKeys, onRefresh: refresh })
        )
      : null,
    h("p", {
      class: "field-hint",
      text: t("desk.care.hourly", "How many have voted in a poll is published once an hour, when the hour is over. So nobody who sees you leave can tell which ballot is yours."),
    }),
    ].filter(Boolean)
  );
  const signInRoot = main.querySelector("#sign-in-root");
  if (signInRoot) {
    signInRoot.setAttribute(
      "data-lede",
      t("desk.signInPanel", "Use the way that you registered with.")
    );
    mountSignInPanel(signInRoot);
  }
}

function renderOutcomeSubscriptions(payload, { h, api, onRefresh } = {}) {
  const rows = Array.isArray(payload?.subscriptions)
    ? payload.subscriptions
    : Array.isArray(payload)
      ? payload
      : [];
  if (!payload) {
    return h("p", { class: "field-hint", text: t("desk.reportsSignIn", "Sign in to choose the votes whose official result you want.") });
  }
  if (!rows.length) {
    return h("p", {
      class: "field-hint",
      text: t("desk.noReports", "You have not asked for any result yet. Voting alone does not sign you up. You can check a PDF that you have at /outcomes/verify."),
    });
  }
  return h(
    "ul",
    { class: "stack" },
    ...rows.map((row) =>
      h(
        "li",
        { class: "panel" },
        h("p", { text: row.electionTitle || row.electionId }),
        h(
          "p",
          { class: "field-hint", text: row.subscribed ? t("desk.subscribed", "You get the result by email.") : t("desk.unsubscribed", "You do not get this result by email any more.") }
        ),
        h(
          "div",
          { class: "cluster" },
          h("button", {
            class: "btn btn-secondary",
            type: "button",
            text: row.subscribed ? t("desk.unsubscribe", "Do not send it") : t("desk.subscribe", "Send me the result"),
            onClick: async () => {
              try {
                await api(`/api/me/outcome-subscriptions/${encodeURIComponent(row.electionId)}`, {
                  method: "PUT",
                  body: { subscribed: !row.subscribed },
                });
                await onRefresh?.();
              } catch (err) {
                announce(err.message || t("desk.subscriptionFailed", "That could not be changed."));
              }
            },
          }),
          row.reportIssued
            ? h("a", {
                class: "btn",
                href: `/api/outcomes/reports/${encodeURIComponent(row.electionId)}/pdf`,
                text: t("outcomes.downloadPdf", "Download the official PDF"),
              })
            : null,
          h("a", {
            class: "btn btn-secondary",
            href: "/outcomes/verify",
            "data-nav": "",
            text: t("desk.verifyPdf", "Check a PDF"),
          })
        )
      )
    )
  );
}

function aspectPreview(election, h) {
  const questions = questionsOf(election);
  if (!questions.length) return null;
  return h(
    "ol",
    { class: "aspect-preview" },
    ...questions.slice(0, 4).map((q) =>
      h("li", {}, h("span", { class: "aspect-type", text: typeLabel(q.type) }), " ", h("span", { text: q.prompt }))
    )
  );
}

/** A way to sign in, as the person calls it. */
function methodName(m) {
  if (m.type === "email" && m.primary) return t("desk.emailPrimary", "email (main address)");
  const names = {
    email: () => t("desk.method.email", "email"),
    passkey: () => t("register.flow.passkeyTitle"),
    web3: () => t("desk.method.wallet", "wallet"),
    smart_card: () => t("desk.method.card", "smart card"),
    civic_id: () => t("desk.method.document", "ID document"),
  };
  return names[m.type]?.() ?? m.type;
}

function renderDeviceStatus(walletRecord, me, store, { api, onRefresh, pin = true } = {}) {
  const nReg = Object.keys(store.registrations).length;
  const nVote = Object.keys(store.votes).length;
  const identity = me?.identity;
  const signedIn = Boolean(me?.user);
  const used = identity?.passkeyCount || 0;
  const cap = identity?.caps?.passkeys || 5;
  const rows = [
    h("dt", { text: t("identity.passkeys", "Passkeys") }),
    h("dd", {
      text: identity
        ? walletRecord?.staleWrap
          ? t("desk.passkeysOldWrap", "{used} of {cap}; the one on this device is from an old version, make a new one", { used, cap })
          : walletRecord
            ? t("desk.passkeysWrap", "{used} of {cap}; one is on this device", { used, cap })
            : t("desk.passkeysUsed", "{used} of {cap}", { used, cap })
        : walletRecord?.staleWrap
          ? t("desk.oldWrap", "From an old version: make a new one")
          : walletRecord
            ? t("desk.wrapHere", "On this device")
            : t("desk.noWrap", "None"),
    }),
    h("dt", { "data-technical": "", text: t("register.identityCommitment") }),
    h("dd", { class: walletRecord ? "hex" : "", text: walletRecord?.identityCommitment || "—" }),
    h("dt", { "data-technical": "", text: t("desk.localAddress", "Address of this device") }),
    h(
      "dd",
      {},
      walletRecord
        ? [h("code", { text: walletRecord.address }), " ", h("span", { class: "field-hint", text: `(${walletRecord.addressScheme})` })]
        : "—"
    ),
    ...(offers("web3Login") || me?.identity?.activeEthAddress
      ? [h("dt", { text: t("register.activeEthTitle") }), h("dd", { class: me?.identity?.activeEthAddress ? "hex" : "", text: me?.identity?.activeEthAddress || "—" })]
      : []),
    h("dt", { text: t("verifyEmail.primary", "Main email address") }),
    h("dd", { text: identity?.primaryEmail || "—" }),
    ...(pin || identity?.pinBound ? [h("dt", { text: t("pin.title", "Vote PIN") }), h("dd", { text: identity?.pinBound ? t("desk.pinIsSet", "Set") : t("desk.pinNotSet", "Not set; some polls ask for it") })] : []),
    h("dt", { text: t("desk.methods", "Ways to sign in that are confirmed") }),
    h(
      "dd",
      {
        text: me?.identity?.authMethods?.length
          ? me.identity.authMethods.map(methodName).join(", ")
          : "—",
      }
    ),
    h("dt", { "data-technical": "", text: t("desk.rollReceipts", "Registrations kept on this device") }),
    h("dd", { text: String(nReg) }),
    h("dt", { "data-technical": "", text: t("desk.ballotReceipts", "Receipts kept on this device") }),
    h("dd", { text: String(nVote) }),
  ];
  if (me?.status) {
    rows.push(h("dt", { "data-technical": "", text: t("desk.nodeStatus", "Answer of the server (/api/me)") }), h("dd", { text: String(me.status) }));
  }

  const ui = deskIdentityUi;

  async function run(fn) {
    ui.error = "";
    ui.info = "";
    ui.busy = true;
    try {
      await fn();
    } catch (err) {
      ui.error = err.message || t("desk.requestFailed", "That did not work.");
    } finally {
      ui.busy = false;
      if (onRefresh) await onRefresh();
    }
  }

  // Everyday facts first; commitments, local addresses and counters (data-technical) are for the curious.
  const everyday = [];
  const technical = [];
  for (let i = 0; i < rows.length; i += 2) {
    (rows[i].hasAttribute("data-technical") ? technical : everyday).push(rows[i], rows[i + 1]);
  }
  return h(
    "div",
    { class: "panel" },
    h("dl", { class: "status-dl" }, ...everyday),
    h(
      "details",
      { class: "tech-details" },
      h("summary", { text: t("desk.technical", "Technical details") }),
      h("dl", { class: "status-dl" }, ...technical),
      h("p", { class: "field-hint", text: identityCapNote(identity) }),
      h("p", { class: "field-hint", text: wallet.productionAddressNote() })
    ),
    signedIn
      ? [
          h("h3", { text: t("identity.emails", "Email addresses") }),
          h("p", {
            class: "field-hint",
            text: t("desk.emailsHelp", "Green: confirmed. Red: not confirmed yet. You add an address under Profile and confirm it with a code."),
          }),
          renderEmailAccounts(h, identity, {
            busy: ui.busy,
            onPrimary: (row) => run(() => setPrimaryEmail(api, { id: row.id })),
            onRemove: (row) => run(() => removeBoundEmail(api, row.id)),
          }),
          h(
            "div",
            { class: "toolbar" },
            h("a", { class: "btn btn-secondary", href: "/profile", "data-nav": "", text: t("chrome.navProfile") }),
            h("a", { class: "btn", href: "/verify", "data-nav": "", text: t("chrome.navVerify") })
          ),
          h("h3", { text: t("identity.passkeys", "Passkeys") }),
          renderPasskeyAccounts(h, identity, {
            busy: ui.busy,
            onRemove: (row) => run(() => removePasskey(api, row.credentialId || row.id)),
          }),
          atPasskeyCap(identity)
            ? h("p", { class: "notice notice-warn", text: t("desk.passkeyCap", "You have 5 passkeys, and more are not possible. Remove one to add another.") })
            : h("p", { class: "field-hint", text: t("desk.addPasskey", "You can sign in with any of your passkeys. Add one on another device, so that you are not locked out when this one is lost.") }),
          // What the site does not offer is shown only to somebody who has it already.
          offers("web3Login") || identity?.ethAccounts?.length ? h("h3", { text: t("identity.addresses", "Ethereum addresses") }) : null,
          offers("web3Login") || identity?.ethAccounts?.length
            ? h("p", {
                class: "field-hint",
                text: t("desk.addressesHelp", "Each address was confirmed with a signature of its wallet. One of them is in use. None of them has anything to do with your ballot."),
              })
            : null,
          offers("web3Login") || identity?.ethAccounts?.length
            ? renderEthAccounts(h, identity, {
                busy: ui.busy,
                onActive: (row) => run(() => setActiveEthAddress(api, row.address)),
              })
            : null,
          offers("web3Login") && h(
            "div",
            { class: "toolbar" },
            h("button", {
              class: "btn btn-secondary",
              type: "button",
              disabled: Boolean(ui.busy),
              text: t("desk.verifyWallet", "Add a wallet"),
              onClick: () =>
                run(async () => {
                  await registerEthAccount(api, { source: "web3" });
                  ui.info = t("desk.walletVerified", "The wallet is on your account now.");
                }),
            })
          ),
          identity?.smartCardCount || identity?.civicIdCount ? h("h3", { text: t("identity.cardsHeading", "Cards, licences and passports") }) : null,
          identity?.smartCardCount || identity?.civicIdCount
            ? h("p", {
                class: "field-hint",
                text: t("desk.cardsHelp", "The election office can refuse a card or licence that has expired."),
              })
            : null,
          identity?.smartCardCount || identity?.civicIdCount ? renderCivicCredentials(h, identity, { busy: ui.busy }) : null,
          (pin || identity?.pinBound) && h(
            "div",
            { id: "vote-pin", tabindex: "-1" },
            renderPinManager(h, {
              api,
              identity,
              ui,
              announce: () => {},
              busy: ui.busy,
              onUpdated: async () => {
                if (onRefresh) await onRefresh();
              },
            })
          ),
        ]
      : null,
    ui.error ? h("p", { class: "error-inline", role: "alert", text: ui.error }) : null,
    ui.info ? h("p", { class: "field-hint", text: ui.info }) : null,
    h(
      "div",
      { class: "toolbar" },
      h("a", { class: "btn", href: "/register", "data-nav": "", text: walletRecord ? t("desk.reviewIdentity", "Look at my account") : t("register.title") })
    )
  );
}

const deskIdentityUi = { error: "", info: "", busy: false };

function renderNotFound(main, route, me) {
  const home = homeDestination(audienceOf(me));
  main.replaceChildren(
    h("div", { class: "page-head" }, h("h1", { text: t("common.pageNotFound") }), h("p", { text: t("common.noPageAt", { path: route.path }) })),
    h("p", {}, h("a", { class: "btn", href: home, "data-nav": "", text: t("common.returnHome", "To the front page") }))
  );
}

async function loadDeskBundle() {
  const [{ elections, source }, me, walletRecord] = await Promise.all([
    loadElections(),
    loadMe(),
    wallet.getPublicRecord().catch(() => null),
  ]);
  let outcomeSubscriptions = null;
  let apiKeys = { apiKeys: [] };
  let notices = [];
  let messagePrefs = null;
  if (me?.user) {
    [notices, messagePrefs] = await Promise.all([
      api("/api/notifications").then((r) => r.notifications || [], () => []),
      api("/api/me/notification-prefs").catch(() => null),
    ]);
    try {
      outcomeSubscriptions = await api("/api/me/outcome-subscriptions");
    } catch {
      outcomeSubscriptions = { subscriptions: [] };
    }
    try {
      apiKeys = await api("/api/me/api-keys");
    } catch {
      apiKeys = { apiKeys: [] };
    }
  }
  return {
    elections,
    source,
    me,
    walletRecord,
    outcomeSubscriptions,
    apiKeys,
    notices,
    messagePrefs,
    store: readVoterStore(),
  };
}

/**
 * "/" from the published landing sections (Site admin > Landing page, or the
 * fork's site/landing.json). Safe mode, or no landing data, shows the built-in home.
 */
async function renderHome(main, context, bundle) {
  const theme = await loadSiteTheme();
  if (theme?.landing?.sections) {
    await renderLandingPage(main, context, bundle, theme);
    return;
  }
  renderPublicHome(main, context, bundle);
}

/** Pages for whoever runs the site: in English only, and a screen reader has to know. */
const ENGLISH_ONLY = new Set(["setup", "officePages", "officePageNew", "officePageEdit", "officeSite"]);

let drawing = 0;

async function renderRoute(route) {
  const main = document.getElementById("main");
  if (!main) return;
  const mine = (drawing += 1);
  document.documentElement.dataset.route = route.name;
  if (ENGLISH_ONLY.has(route.name)) main.lang = "en";
  else main.removeAttribute("lang");
  main.replaceChildren(h("p", { class: "loading-msg", text: t("common.loading") }));
  try {
    const [meHint, setupStatus] = await Promise.all([loadMe(), loadSetupStatus(api)]);
    const setupTarget = setupRedirectFor(setupStatus, route.name);
    if (setupTarget) {
      navigate(setupTarget, { replace: true });
      return;
    }
    const cms = await loadPublicCms(api);
    let pollsEnabled = false;
    let hostConfig = null;
    try {
      hostConfig = await api("/api/config");
      pollsEnabled = Boolean(hostConfig && hostConfig.pollsReady);
    } catch {
      pollsEnabled = false;
    }
    // Somebody has gone on to another page meanwhile, or to another language.
    if (mine !== drawing) return;
    applyHostChrome(hostConfig);
    updateNav(route, meHint, cms.nav || [], pollsEnabled);
    const context = {
      ...ctx(),
      route,
      me: meHint,
      cms,
      pollsEnabled,
      hostConfig,
      namedHost: ownSite(hostConfig),
    };

    if (route.name === "setup") {
      setTitle("First-run setup");
      await renderSetup(main, { ...context, setupStatus, setupSteps: { ...siteSetupSteps, experts: entropySetupSteps } });
    } else if (route.name === "home") {
      const audience = audienceOf(meHint);
      // Someone signed in lands on their desk, unless they came to look at the home page itself.
      if (audience !== "public" && !isLandingPreview() && !isSafeMode()) {
        navigate("/me", { replace: true });
        return;
      }
      const bundle = await loadDeskBundle();
      await renderHome(main, { ...context, me: bundle.me }, { ...bundle, audience: "public", cms });
    } else if (route.name === "publicHome") {
      const bundle = await loadDeskBundle();
      await renderHome(main, { ...context, me: bundle.me }, { ...bundle, audience: audienceOf(bundle.me), cms });
    } else if (route.name === "desk") {
      setTitle(t("chrome.navDesk"));
      const bundle = await loadDeskBundle();
      renderDesk(main, route, bundle);
      // Emails lead to #messages.
      if (window.location.hash === "#messages") document.getElementById("messages")?.scrollIntoView();
    } else if (route.name === "profile") {
      setTitle(t("chrome.navProfile"));
      await renderProfilePage(main, {
        ...context,
        me: meHint,
        onRefresh: () => renderRoute(route),
      });
    } else if (route.name === "emailVerify") {
      setTitle(t("chrome.navVerify"));
      await renderEmailVerifyPage(main, {
        ...context,
        me: meHint,
        onRefresh: () => renderRoute(route),
      });
    } else if (route.name === "about") {
      renderAbout(main, context);
    } else if (route.name === "faq") {
      renderFaq(main, context);
    } else if (route.name === "terms") {
      setTitle(t("terms.title", "Terms of Use"));
      await renderTerms(main, context);
    } else if (route.name === "feedback") {
      await renderFeedback(main, context);
    } else if (route.name === "receipt") {
      await renderReceiptPortal(main, context);
    } else if (route.name === "outcomeVerify") {
      await renderOutcomeVerify(main, context);
    } else if (route.name === "outcomes") {
      await renderOutcomesIndex(main, context);
    } else if (route.name === "outcome") {
      setTitle(t("outcomes.oneTitle", "Result of a vote"));
      await renderOutcomesDetail(main, { ...context, electionId: route.params.id });
    } else if (route.name === "cmsPage") {
      let page = (cms.pages || []).find((p) => p.slug === route.params.slug) || null;
      if (!page) {
        try {
          const data = await api(`/api/pages/${encodeURIComponent(route.params.slug)}`);
          page = data.page;
        } catch {
          page = null;
        }
      }
      renderCmsPage(main, context, page);
    } else if (route.name === "signin") {
      await renderSignIn(main, context);
    } else if (route.name === "office") {
      setTitle(t("officeVotes.title", "Votes and polls"));
      await renderVotes(main, context);
    } else if (route.name === "officeNewVote" || route.name === "officeEditVote") {
      setTitle(route.params.id ? t("officeVotes.form.editTitle", "Change this vote") : t("officeVotes.new", "New vote"));
      await renderVoteForm(main, context, route.params.id || null);
    } else if (route.name === "officeVote") {
      setTitle(t("officeVotes.title", "Votes and polls"));
      await renderVoteDesk(main, context, route.params.id);
    } else if (route.name === "officePages") {
      await renderOfficePages(main, context, { me: meHint });
    } else if (route.name === "officePageNew") {
      await renderOfficePageEditor(main, context, { me: meHint }, { isNew: true });
    } else if (route.name === "officePageEdit") {
      await renderOfficePageEditor(main, context, { me: meHint }, { isNew: false });
    } else if (route.name === "officeSite") {
      await renderOfficeSite(main, context, { me: meHint });
    } else if (route.name === "register") {
      setTitle(t("chrome.titleRegister"));
      await renderRegister(main, context);
    } else if (route.name === "vote") {
      setTitle(t("chrome.titleBallot"));
      await renderVote(main, { ...context, electionId: route.params.id });
    } else if (route.name === "results") {
      setTitle(t("chrome.titleResults"));
      await renderResults(main, { ...context, electionId: route.params.id });
    } else if (route.name === "resultsIndex") {
      setTitle(t("chrome.titleResults"));
      await renderResultsIndex(main, context);
    } else if (route.name === "election-info") {
      setTitle(t("chrome.titleInfo"));
      await renderElectionInfo(main, { ...context, electionId: route.params.id });
    } else if (route.name === "option-info") {
      setTitle(t("chrome.titleOption"));
      await renderOptionInfo(main, {
        ...context,
        electionId: route.params.id,
        questionId: route.params.questionId,
        optionId: route.params.optionId,
      });
    } else if (route.name === "delegates" || route.name === "delegate") {
      if (!pollsEnabled) {
        setTitle(t("chrome.titleNotFound"));
        renderNotFound(main, route, meHint);
      } else if (route.name === "delegates") {
        await renderDelegatesIndex(main, context);
      } else {
        await renderDelegateDetail(main, context);
      }
    } else if (
      route.name === "polls" ||
      route.name === "poll" ||
      route.name === "pollVote" ||
      route.name === "pollResults" ||
      route.name === "pollPropose"
    ) {
      if (!pollsEnabled) {
        setTitle(t("chrome.titleNotFound"));
        renderNotFound(main, route, meHint);
      } else if (route.name === "polls") {
        await renderPollsIndex(main, context);
      } else if (route.name === "pollPropose") {
        await renderPollPropose(main, context);
      } else if (route.name === "poll") {
        await renderPollDetail(main, context);
      } else if (route.name === "pollVote") {
        await renderPollVote(main, context);
      } else {
        await renderPollResults(main, context);
      }
    } else {
      setTitle(t("chrome.titleNotFound"));
      renderNotFound(main, route, meHint);
    }
  } catch (err) {
    main.replaceChildren(
      h(
        "div",
        { class: "notice notice-error", role: "alert" },
        h("p", { text: err.message || t("common.loadError") })
      ),
      h("p", {}, h("a", { class: "btn", href: "/", "data-nav": "", text: t("common.returnHome", "To the front page") }))
    );
  }
  const active = document.activeElement;
  const tag = active && active.tagName;
  const editing = tag && /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(tag);
  const ceremony = document.documentElement?.dataset?.webauthn === "1";
  const focusIdle =
    !editing &&
    !ceremony &&
    (!active || active === document.body || active === document.documentElement || main.contains(active));
  if (focusIdle) main.focus({ preventScroll: true });
}

/** A ballot with marks on it, or on its way, or one that waits for the PIN: drawn anew it would be empty. */
function ballotInHand() {
  const main = document.getElementById("main");
  if (!main) return false;
  const marks = [".ballot input:checked", ".ballot .rank-list", ".ballot [aria-busy=true]", ".ballot-page [data-pin-pad]", "#poll-ballot input:checked", "#poll-ballot .rank-list"];
  return Boolean(main.querySelector(marks.join(", "))) || [...main.querySelectorAll("#poll-ballot .poll-share-input")].some((box) => Number(box.value) > 0);
}

if (typeof document !== "undefined") {
  startRouter(renderRoute);
  window.addEventListener(SESSION_EVENT, () => {
    renderRoute(currentRoute());
  });
  window.addEventListener(LOCALE_EVENT, () => {
    const route = currentRoute();
    applyHostChrome();
    updateNav(route, chromeMe, chromeExtra, chromePollsEnabled);
    // The feedback form draws itself anew and keeps what is typed in it.
    if (route.name !== "feedback" && !ENGLISH_ONLY.has(route.name) && !ballotInHand()) renderRoute(route);
  });
}
