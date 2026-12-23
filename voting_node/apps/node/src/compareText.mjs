// NOT FOR PROFIT — civic public good, not a commercial product.

/**
 * Order two strings by their characters, the same on every machine. localeCompare follows
 * the language of whoever runs it ("aa" sorts last in Danish), and a tie-break or a hash
 * that depends on order must not.
 */
export function compareText(a, b) {
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}
