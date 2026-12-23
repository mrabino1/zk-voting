/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * What the server refuses, in the reader's language. It answers in English for programs, with a code;
 * a page shows the text for that code, and the answer itself only when there is none.
 */

import { t } from "./i18n.js";

const TEXTS = {
  UNKNOWN_CREDENTIAL: () => t("errors.unknownPerson", "Nobody has registered here with that. If you have no account yet, register first."),
  METHOD_OWNED: () => t("errors.owned", "That belongs to another account already."),
  OTP_COOLDOWN: () => t("errors.codeSoon", "Wait a minute before you ask for another code."),
  OTP_INVALID: () => t("errors.codeWrong", "That code is not right, or it has expired."),
  OTP_LOCKED: () => t("errors.codeLocked", "Too many wrong codes. Ask for a new one."),
  OTP_TOO_MANY: () => t("errors.codeTooMany", "You have asked for too many codes. Wait an hour and try again."),
  NO_MFA: () => t("errors.tooLate", "That took too long. Start again."),
  EMAIL_REQUIRED: () => t("notify.prefsNoEmail"),
  WAY_OFF: () => t("errors.wayOff", "This site does not offer that way to sign in."),
  TERMS_REQUIRED: () => t("register.needTerms", "Without the Terms of Use you cannot make an account."),
  TERMS_CHANGED: () => t("errors.termsChanged", "The Terms of Use have changed since you opened this page. Load it again and read the new text."),
  RATE_LIMITED: () => t("errors.tooFast", "Too many tries in a short time. Wait a little and try again."),
  STANDBY: () => t("errors.standby", "The site is just starting anew. Try again in a minute."),
};

/** @param {{ message?: string, status?: number, data?: { code?: string }, code?: string }} err @param {string} [otherwise] when the server says nothing */
export function errorText(err, otherwise = "") {
  const own = TEXTS[err?.data?.code || err?.code] || (err?.status === 429 ? TEXTS.RATE_LIMITED : null);
  return own ? own() : err?.message || otherwise;
}
