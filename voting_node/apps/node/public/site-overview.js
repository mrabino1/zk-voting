/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * What is still to do before a site is open to people (src/siteOverview.mjs): the last step of
 * /setup and the first page of Site admin.
 */

const MARK = { true: ["\u2713", "Done"], false: ["\u2022", "To do"], null: ["i", "Good to know"] };

/** @param {Function} h makes elements @param {{ todo: Array<{id: string, ok: boolean | null, text: string, href: string | null}> }} data */
export function todoList(h, data) {
  const order = { false: 0, null: 1, true: 2 };
  return h(
    "ul",
    { class: "todo-list" },
    ...[...data.todo]
      .sort((a, b) => order[a.ok] - order[b.ok])
      .map((t) => {
        const [sign, word] = MARK[t.ok];
        return h(
          "li",
          { class: `todo${t.ok === true ? " is-done" : t.ok === false ? " is-open" : ""}`, id: `todo-${t.id}` },
          h("span", { class: "todo-mark", "aria-hidden": "true", text: sign }),
          h("span", {}, h("span", { class: "visually-hidden", text: `${word}: ` }), t.text, " ", t.href ? h("a", { href: t.href, text: t.ok === true ? "Change" : "Go there" }) : null)
        );
      })
  );
}
