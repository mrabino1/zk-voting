/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * What a page says when something does not work, in the reader's language. The server answers in
 * English for programs, with a code; the operator, a relay and the program on the voter's device
 * answer without one. Here each of them has a sentence that says what to do. For the rest there is
 * a general one, with the answer itself behind it, for whoever has to look into it.
 */

import { getLocale, t } from "./i18n.js";

const signIn = () => t("errors.signIn", "You are not signed in, or not any more. Sign in first.");
const voted = () => t("errors.voted", "You have voted already. Everybody votes once.");
const over = () => t("errors.over", "This vote is over.");
const notYet = () => t("errors.notYet", "This vote has not started yet.");
const calledOff = () => t("errors.calledOff", "This vote was called off.");
const oldPage = () => t("errors.oldPage", "This page no longer fits what the site has. Load it again and try once more. If it goes on, tell the election office.");
const lookAgain = () => t("errors.ballotIncomplete", "Something on your ballot is missing or does not fit. Look at every question again.");
const pinAgain = () => t("errors.pinAgain", "Type your vote PIN once more.");
const owned = () => t("errors.owned", "That belongs to another account already.");
const noMail = () => t("errors.noMail", "This site does not send email.");
const notReady = () => t("errors.notReady", "The part of the site that takes ballots is not ready. Try again in a few minutes.");
const mayNot = () => t("errors.mayNot", "You may not do that here. If you should, ask the people who run this site.");
const gone = () => t("errors.gone", "That is not here, or not any more.");
const tooFast = () => t("errors.tooFast", "Too many tries in a short time. Wait a little and try again.");
const tooLarge = () => t("errors.tooLarge", "That is too large.");
const invited = () => t("errors.inviteOver", "This invitation does not work any more. Ask the election office for a new one.");
const wentOn = () => t("errors.wentOn", "The other guardians have gone on in the meantime. Load the page again.");
const fixed = () => t("errors.onEthereum", "This vote is on Ethereum. Nothing about it can change any more.");
const signAgain = () => t("errors.signAgain", "The signature is too old, or the clock of this device is wrong. Sign once more.");
const noEthereum = () => t("errors.noEthereum", "Ethereum cannot be asked at the moment. Try again in some minutes.");
const reason = () => t("errors.reason", "Write a reason. Everybody can read it.");
const elsewhere = () => t("errors.elsewhere", "Another body has to confirm first that you may vote.");
const badReceipt = () => t("errors.badReceipt", "That is not a receipt, or a part of it is missing. Paste all of it.");
const badPdf = () => t("receipt.pdfUnreadable", "Could not read that PDF.");

const CODES = {
  // Signing in, and the account
  UNKNOWN_CREDENTIAL: () => t("errors.unknownPerson", "Nobody has registered here with that. If you have no account yet, register first."),
  METHOD_OWNED: owned,
  ADDRESS_OWNED: owned,
  IDENTITY_CONFLICT: owned,
  PERSON_KEY_OWNED: owned,
  SUSPENDED: () => t("errors.suspended", "Your account is blocked. Ask the people who run this site."),
  AUTH_REQUIRED: signIn,
  SIGN_IN_REQUIRED: signIn,
  REAUTH_REQUIRED: signIn,
  OTP_COOLDOWN: () => t("errors.codeSoon", "Wait a minute before you ask for another code."),
  OTP_INVALID: () => t("errors.codeWrong", "That code is not right, or it has expired."),
  OTP_LOCKED: () => t("errors.codeLocked", "Too many wrong codes. Ask for a new one."),
  OTP_TOO_MANY: () => t("errors.codeTooMany", "You have asked for too many codes. Wait an hour and try again."),
  NO_MFA: () => t("errors.tooLate", "That took too long. Start again."),
  EMAIL_REQUIRED: () => t("notify.prefsNoEmail"),
  EMAIL_CAP: () => t("errors.emailsFull", "You have as many email addresses as an account can have. Remove one first."),
  PASSKEY_CAP: () => t("errors.passkeysFull", "You have as many passkeys as an account can have. Remove one first."),
  PRIMARY_REQUIRED: () => t("errors.primaryFirst", "This is your main address. Add another one and make it the main one first."),
  BAD_EMAIL: () => t("errors.badEmail", "That is not an email address."),
  HANDLE_NOT_ALLOWED: () => t("errors.otherName", "Take another name, please."),
  MAIL_NOT_CONFIGURED: noMail,
  MAIL_DISABLED: noMail,
  WAY_OFF: () => t("errors.wayOff", "This site does not offer that way to sign in."),
  TERMS_REQUIRED: () => t("register.needTerms", "Without the Terms of Use you cannot make an account."),
  TERMS_CHANGED: () => t("errors.termsChanged", "The Terms of Use have changed since you opened this page. Load it again and read the new text."),
  PIN_LENGTH: () => t("errors.pinLength", "A vote PIN has 4 to 8 digits."),
  PIN_WEAK: () => t("errors.pinWeak", "That PIN is too easy to guess. Take another one."),
  PIN_MISMATCH: () => t("errors.pinMismatch", "The two PINs are not the same."),
  PIN_INVALID: () => t("vote.wrongPin", "That is not your PIN."),
  PIN_LOCKED: () => t("errors.pinLocked", "Too many wrong PINs. Wait a while and try again."),
  PIN_REQUIRED: pinAgain,
  PIN_TOKEN_REQUIRED: pinAgain,
  PIN_TOKEN_INVALID: pinAgain,
  CURRENT_PIN_REQUIRED: pinAgain,
  // The roll
  ROLL_CLOSED: () => t("civicRoll.errors.ROLL_CLOSED"),
  ROLL_FROZEN: () => t("civicRoll.errors.ROLL_FROZEN"),
  ALREADY_REGISTERED: () => t("errors.registered", "You are registered for this vote already."),
  DUPLICATE_COMMITMENT: () => t("errors.registered", "You are registered for this vote already."),
  REQUEST_PENDING: () => t("civicRoll.errors.REQUEST_PENDING"),
  SAME_COMMITMENT: () => t("civicRoll.errors.SAME_COMMITMENT"),
  NOT_ON_ROLL: () => t("errors.notOnRoll", "You are not on the roll of this vote."),
  NOT_REGISTERED: () => t("errors.notOnRoll", "You are not on the roll of this vote."),
  DISQUALIFIED: () => t("errors.takenOff", "You were taken off the roll of this vote. Ask the election office why."),
  CAP: () => t("errors.full", "This vote has as many people as it can take."),
  BAD_ENTRY: oldPage,
  // Voting
  ELECTION_CANCELLED: calledOff,
  ALREADY_CANCELLED: calledOff,
  ELECTION_PAUSED: () => t("errors.paused", "This vote is paused. Try again later."),
  NOT_OPEN: notYet,
  ROLL_NOT_FROZEN: notYet,
  CLOSED: over,
  VOTING_ENDED: over,
  TALLIED: over,
  NULLIFIER_USED: voted,
  ALREADY_VOTED: voted,
  VOTE_PASS_SPENT: voted,
  VOTE_PASS_ALREADY_ISSUED: () => t("civicRoll.errors.VOTE_PASS_ALREADY_ISSUED"),
  TOO_MANY_REFUSED_BALLOTS: tooFast,
  BALLOT_INCOMPLETE: lookAgain,
  BALLOT_OPTION: lookAgain,
  CHOICE_INVALID: lookAgain,
  INVALID_CHOICES: lookAgain,
  RANKING_INVALID: lookAgain,
  RANKING_REQUIRED: lookAgain,
  VOTE_ON_YOUR_DEVICE: oldPage,
  BALLOT_HASH_MISMATCH: oldPage,
  BALLOT_PROOF_REQUIRED: oldPage,
  BALLOT_INVALID: oldPage,
  INVALID_PUBLIC_INPUTS: oldPage,
  ELIGIBLE_ROOT_MISMATCH: oldPage,
  DISQUALIFICATION_ROOT_MISMATCH: oldPage,
  SPEC_HASH_MISMATCH: oldPage,
  PROOF_INVALID: oldPage,
  VOTE_PASS_BAD: oldPage,
  VOTE_PASS_INVALID: oldPage,
  VOTE_PASS_REQUIRED: oldPage,
  CSRF: oldPage,
  VOTE_NOT_ON_L1: () => t("errors.notOnEthereum", "This vote is not on Ethereum yet. Try again later."),
  NOT_PUBLISHED: () => t("errors.notOnEthereum", "This vote is not on Ethereum yet. Try again later."),
  L2_DEGRADED: notReady,
  L2_REJECTED: notReady,
  VOTE_PASS_KEY: notReady,
  ROLLUP_DISABLED: () => t("errors.noCivicVotes", "This site cannot hold civic votes yet. An administrator can set that up in Site admin > Civic votes."),
  EXTERNAL_PARTY_REJECTED: elsewhere,
  EXTERNAL_ATTESTATION_REQUIRED: elsewhere,
  EXTERNAL_PARTY_UNREACHABLE: elsewhere,
  // Receipts and reports
  RECEIPT_NOT_FOUND: () => t("receipt.unknown", "There is no such receipt."),
  RECEIPT_PROOF: badReceipt,
  RECEIPT_TOKEN_REQUIRED: badReceipt,
  RECEIPT_PDF: badPdf,
  OUTCOME_PDF: badPdf,
  OUTCOME_NOT_READY: () => t("outcomes.awaiting", "Voting has ended. It is not counted yet."),
  OUTCOME_REPORT_NOT_FOUND: () => t("outcomeVerify.unknown", "There is no such report."),
  // Guardians
  INVITE_INVALID: invited,
  INVITE_EXPIRED: invited,
  ALREADY_GUARDIAN: () => t("errors.oneSeat", "You are a guardian of this vote already. One person has one seat."),
  DUPLICATE_GUARDIAN: () => t("errors.oneSeat", "You are a guardian of this vote already. One person has one seat."),
  NOT_YOUR_GUARDIAN_SLOT: mayNot,
  ALREADY_SIGNED: wentOn,
  NOT_DEALT: wentOn,
  BAD_SIGNATURE: () => t("errors.signature", "The signature does not fit. Load the page again, and sign once more."),
  // Polls among token holders
  POLL_NOT_OPEN: () => t("errors.notNow", "That is not possible with this poll at the moment."),
  NO_POWER: () => t("errors.noPower", "This address has no voting power in this poll."),
  NO_BALANCE: () => t("errors.noPower", "This address has no voting power in this poll."),
  STALE_BALLOT: signAgain,
  EXPIRED: signAgain,
  BAD_ISSUED_AT: signAgain,
  STALE_PROPOSAL: signAgain,
  ALREADY_DELEGATED: () => t("errors.delegated", "Your votes are with that address already."),
  RPC_UNAVAILABLE: noEthereum,
  // Whoever runs votes
  NOT_AN_OFFICER: () => t("officeVotes.forOfficers", "This page is for people who run votes on this site."),
  NOT_YOUR_VOTE: mayNot,
  CAPABILITY_REQUIRED: mayNot,
  FORBIDDEN: mayNot,
  ALREADY_PUBLISHED: fixed,
  BALLOT_LOCKED: fixed,
  ON_CHAIN: fixed,
  ROLL_FINAL: fixed,
  STARTED_ON_L1: () => t("errors.started", "This vote has started on Ethereum. Nobody can call it off any more."),
  ROSTER_CLOSED: () => t("errors.signing", "The guardians are signing this vote. Stop that first if something has to change."),
  NO_GUARDIANS: () => t("errors.twoGuardians", "Invite at least two guardians first. Nobody may open a result alone."),
  GUARDIAN_KEY_MISSING: () => t("errors.keysMissing", "Every guardian has to make a key first, or be removed."),
  START_PASSED: () => t("errors.startPassed", "The start is over already. Choose a later one first."),
  PLAN_CHANGED: () => t("errors.changed", "Somebody has changed this vote in the meantime. Load the page again."),
  WINDOW: () => t("errors.endBeforeStart", "The end has to come after the start."),
  CONFIRM_TITLE: () => t("errors.typeTitle", "Type the title of the vote exactly as it is."),
  NOT_EMPTY: () => t("errors.notEmpty", "There are people on the roll already, or ballots."),
  CANCEL_REASON_REQUIRED: reason,
  REASON_REQUIRED: reason,
  LIST_EMPTY: () => t("errors.emptyList", "There is nobody on that list."),
  LIST_TOO_LARGE: tooLarge,
  TOO_LARGE: tooLarge,
  // The site as a whole
  RATE_LIMITED: tooFast,
  RATE_LIMIT: tooFast,
  STANDBY: () => t("errors.standby", "The site is just starting anew. Try again in a minute."),
  STALE_FENCE: () => t("errors.standby", "The site is just starting anew. Try again in a minute."),
};

/** Answers without a code: from the operator, from a relay, from the program on the voter's device. */
const WORDS = [
  [/has voted/, voted],
  [/not on the roll/, CODES.NOT_ON_ROLL],
  [/has not started/, notYet],
  [/election is over|election \d+ is closed/, over],
  [/not on Ethereum yet/, CODES.NOT_PUBLISHED],
  [/roll was changed|made for another roll/, () => t("errors.rollMoves", "The roll of this vote is changing at the moment. Try again in some minutes.")],
  [/not the questions that the guardians have signed/, () => t("vote.device.otherQuestions")],
  [/Ethereum could not be asked|servers say different things|not final on Ethereum/, noEthereum],
  [/answered 5\d\d|does not answer|^busy|this relay is full|^no answer/, notReady],
  [/too many ballots from this address/, tooFast],
];

const STATUS = {
  401: signIn,
  403: mayNot,
  404: gone,
  413: tooLarge,
  429: tooFast,
  500: () => t("errors.broken", "The site has a problem. Try again in some minutes, and tell the people who run it if it goes on."),
  502: notReady,
  503: notReady,
  504: notReady,
};

/** Behind a sentence that everybody can read: what a program said, for whoever has to look into it. */
const details = (said) => (getLocale() === "en" ? said : t("errors.details", "That did not work. Details, in English: {message}", { message: said }));

const isNetwork = (err) => err instanceof TypeError && /fetch|network|load failed|connection/i.test(err.message);

/**
 * @param {{ status?: number, data?: { code?: string, error?: string, message?: string } | null, said?: string }} answer
 * @param {string} [otherwise] when there is no answer
 */
function words({ status, data, said = data?.error || data?.message || "" }, otherwise) {
  const known = CODES[data?.code] || WORDS.find(([pattern]) => pattern.test(said))?.[1];
  if (known) return known();
  // Somebody who reads English is told exactly what the server says, if it says something.
  if (said && getLocale() === "en" && !/^(internal( server)? error|unauthenticated|forbidden)$/i.test(said)) return said;
  if (STATUS[status]) return STATUS[status]();
  if (said) return details(said);
  return otherwise || t("common.requestFailed");
}

/** The error for an answer of the server that is not a good one. Its message is for the reader. */
export function serverError(status, data, otherwise = "") {
  return Object.assign(new Error(words({ status, data }, otherwise)), { status, data, code: data?.code, forReader: true });
}

/** The error for a request that never got an answer. */
export function noAnswer(cause) {
  if (!isNetwork(cause)) return cause;
  return Object.assign(new Error(t("errors.noConnection", "The site cannot be reached. Check your connection and try again.")), { cause, forReader: true });
}

/** The error for one from the program that makes ballots and keys (packages/ballot): it speaks English. */
export function programError(err) {
  if (err?.forReader || err?.final) return err;
  if (isNetwork(err)) return noAnswer(err);
  const said = err?.message || "";
  const known = WORDS.find(([pattern]) => pattern.test(said))?.[1];
  return Object.assign(new Error(known ? known() : details(said)), { cause: err, code: err?.code, forReader: true });
}

/**
 * What a page shows for any error. Errors that a page made itself have their words already.
 * @param {{ message?: string, status?: number, data?: object, code?: string, forReader?: boolean }} err
 * @param {string} [otherwise] when it says nothing
 */
export function errorText(err, otherwise = "") {
  if (err?.forReader) return err.message || otherwise;
  if (isNetwork(err)) return noAnswer(err).message;
  if (err?.status || err?.data || CODES[err?.code]) return words({ status: err.status, data: err.data || { code: err.code, error: err.message } }, otherwise);
  const known = WORDS.find(([pattern]) => pattern.test(err?.message || ""))?.[1];
  return known ? known() : err?.message || otherwise;
}
