// NOT FOR PROFIT — civic public good, not a commercial product.
// What the bodies are called that hold votes ("jurisdictions"). Every site begins with one of them.
// Until somebody gives it a name of its own, it is the site itself.

import { brandName } from './branding.mjs';
import { DEMO_JURISDICTION_ID } from './recordIds.mjs';

/** The name that the first body is stored under. */
export const FIRST_BODY_NAME = 'Demo jurisdiction';

export const isTheSiteItself = (body) => Boolean(body) && body.id === DEMO_JURISDICTION_ID && (!body.name || body.name === FIRST_BODY_NAME);

export const bodyName = (body) => (isTheSiteItself(body) ? brandName() : body?.name || null);

/** For the line above the name of a vote: which body holds it. Nothing where that is the site itself, whose name stands on every page. */
export function bodyOfVote(store, election) {
  const body = election?.jurisdictionId ? store?.getJurisdiction?.(election.jurisdictionId) : null;
  return !body || isTheSiteItself(body) ? null : body.name || null;
}
