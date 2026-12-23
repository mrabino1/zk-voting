/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * What came out of a question, as a sentence in the reader's language. The server says the same in
 * English, for programs (src/results.mjs).
 */

import { localeTag, t } from "./i18n.js";

/** "Ada, Bo and Cam", as the language does it. */
export const listOf = (words) => new Intl.ListFormat(localeTag(), { type: "conjunction" }).format(words.map(String));

const names = (rows) => listOf(rows.map((r) => r.label));

/** @param {{ status: string, method?: string, seats?: number, winner?: object, winners?: object[], tied?: object[] }} outcome */
export function outcomeText({ status, method, seats, winner, winners = winner ? [winner] : [], tied = [] }) {
  if (status === "no_votes") return t("results.noVotes");
  if (status === "winner" && method === "irv") return t("results.irvWins", "{name} wins, counted by order of choice.", { name: names(winners) });
  if (status === "winner" && winners.length === 1) return t("results.winsWith", "{name} wins with {count} votes.", { name: winners[0].label, count: winners[0].count });
  if (status === "winner") return t("results.seatsWon", "The most votes, for {seats} seats: {names}.", { seats, names: names(winners) });
  if (status === "tie" && winners.length) {
    return t("results.seatsTie", "Seats for {names}. For what is left, these have the same number of votes, {count}: {tied}.", { names: names(winners), tied: names(tied), count: tied[0]?.count });
  }
  if (status === "tie") return t("results.tieWith", "A tie between {names}, with {count} votes each.", { names: names(tied), count: tied[0]?.count });
  return t("results.irvMissing");
}
