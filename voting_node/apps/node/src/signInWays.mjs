// NOT FOR PROFIT — civic public good, not a commercial product.
// The ways to sign in and to register that a site offers (Site admin > Settings > Signing in).
// Passkeys always work. The others are there when the site wants them, and shown when they can work:
// a code by email needs a mail service, and cards and document numbers prove nothing by themselves.

import { HttpError } from './http.mjs';

export const SIGN_IN_WAYS = Object.freeze([
  ['passkey', 'Passkey (always there)'],
  ['email', 'Email address, with a code'],
  ['wallet', 'Ethereum wallet'],
  ['document', 'Number of a licence or passport that the office has checked, with a code by email'],
  ['card', 'Smart card (test sites only)'],
]);

/** What a new site starts with. A site from before this setting keeps every way. */
export const NEW_SITE_WAYS = Object.freeze(['passkey', 'email']);

/** Has the site this way? Nothing marked: all of them. */
export const wayOn = (config, way) => way === 'passkey' || !config.signInMethods?.length || config.signInMethods.includes(way);

/** What the pages show: only what can work here and now. */
export function offeredWays(config, { mail = false } = {}) {
  const codes = mail || !config.production;
  return {
    passkeyLogin: true,
    emailLogin: wayOn(config, 'email') && codes,
    web3Login: wayOn(config, 'wallet'),
    smartCardLogin: wayOn(config, 'card') && Boolean(config.allowSmartCardMock),
    civicIdLogin: wayOn(config, 'document') && codes,
    civicIdRegister: wayOn(config, 'document') && Boolean(config.allowCivicIdMock),
  };
}

/** For routes: refuses a way that the site does not have. `strangersOnly`: somebody who is signed in may add it to their account. */
export function needWay(config, way, { strangersOnly = false } = {}) {
  return (req, _res, next) => {
    if (wayOn(config, way) || (strangersOnly && req.user)) return next();
    return next(new HttpError(403, 'This site does not offer that way to sign in.', { code: 'WAY_OFF' }));
  };
}
