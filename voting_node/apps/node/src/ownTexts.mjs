// NOT FOR PROFIT — civic public good, not a commercial product.
// The site's own words, for everything that the server writes: emails and notices. siteTexts.mjs
// has them; it says here where to ask, so that nothing else has to know about it.

let ask = () => undefined;
/** @param {(locale: string, key: string) => string | undefined} f */
export function useOwnTexts(f) {
  ask = f;
}
/** The site's own words for a key in that language, or undefined. */
export const ownText = (locale, key) => ask(locale, key) || undefined;
