/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 */

/**
 * The parts of a page that are there. `replaceChildren` and `append` write the word "null" for one
 * that is not, so: `main.replaceChildren(...present(title, notice, list))`.
 */
export const present = (...nodes) => nodes.flat(Infinity).filter((node) => node != null && node !== false);
