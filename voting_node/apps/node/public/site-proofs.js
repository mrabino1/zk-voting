/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Site admin > Civic votes: proofs. Which machines make the proofs that Ethereum checks: this server,
 * others that are added here with one line to paste there, or both (src/provers.mjs).
 */

import { present } from "./nodes.js";

const LOOK_EVERY_MS = 5_000;

const ago = (iso) => {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 90 ? `${s} seconds ago` : s < 5400 ? `${Math.round(s / 60)} minutes ago` : s < 172800 ? `${Math.round(s / 3600)} hours ago` : `${Math.round(s / 86400)} days ago`;
};

/** What a machine is doing, in words. */
export function machineState(m) {
  switch (m.state) {
    case "working":
      return "Making a proof";
    case "waiting":
      return "Connected, nothing to do";
    case "away":
      return `Not here. Last heard of ${ago(m.seen)}`;
    case "never":
      return "Has not connected yet";
    case "other_version":
      return "Has another version than this site, and waits. Run ./prover.sh there once more";
    default:
      return "Unknown: the L2 operator of this site does not answer";
  }
}

/** The one line for the other machine. prover.sh gets the version that this site has, builds and starts. */
export const lineFor = ({ site, code, sourceUrl }) => `git clone ${sourceUrl} zk-voting-prover && cd zk-voting-prover/voting_node && ./prover.sh ${site} ${code}`;

/** @param {{ h: Function, view: Element, call: Function, say: Function, confirmDialog: Function, signInAgain: Function }} env */
export async function renderProofsView(env) {
  const { h, view, call, say, confirmDialog, signInAgain } = env;
  let data = await call("GET", "/api/site-admin/proofs");
  const box = { server: h("section", { class: "sa-card" }), machines: h("div", {}), line: h("div", {}), notes: h("div", {}) };
  const root = h("div", {});

  const act = async (work) => {
    say("");
    try {
      await work();
    } catch (err) {
      if (err.code === "REAUTH_REQUIRED") return signInAgain();
      say(err.message, true);
    }
    return undefined;
  };

  function notes() {
    const lines = [];
    if (!data.civicVotes) lines.push(["Civic votes are not set up on this site yet. Proofs are for them: choose a network first.", "/site-admin/network"]);
    else if (data.practice) lines.push(["This site votes on a practice contract, which believes everybody without a proof. So there is nothing to prove now. What you set up here is used as soon as the site votes on a contract that checks proofs."]);
    else if (!data.answers) lines.push(["The L2 operator of this site (the service \u201cl2\u201d) does not answer at the moment, so this page does not know how the machines are doing."]);
    else if (!data.here && !data.machines.some((m) => ["working", "waiting"].includes(m.state))) lines.push(["Nobody makes proofs now: this server does not, and no other machine is connected. People can vote, and no ballot is lost, but no result can be shown until a machine is back."]);
    if (data.waiting) lines.push([data.waiting === 1 ? "One batch is on Ethereum and waits for its proof." : `${data.waiting} batches are on Ethereum and wait for their proofs.`]);
    return lines.map(([text, href]) => h("p", { class: "notice" }, text, href ? h("a", { href, text: " Go there" }) : null));
  }

  function server() {
    const { memoryGb, processors, needsGb } = data.server;
    const small = memoryGb < needsGb;
    const here = h("input", {
      id: "sa-proofs-here",
      type: "checkbox",
      checked: data.here,
      disabled: !data.available,
      onchange: () =>
        act(async () => {
          const next = here.checked;
          here.checked = data.here;
          data = await call("PUT", "/api/site-admin/proofs", { here: next });
          paint();
          say(next ? "This server makes proofs from now on." : "This server makes no more proofs. The voting service starts anew, which takes some seconds.");
        }),
    });
    return [
      h("h2", { text: "This server" }),
      h("label", { class: "sa-row", for: "sa-proofs-here" }, here, " This server makes proofs"),
      h("p", {
        class: "sa-hint",
        text: `It has ${processors} processors and ${memoryGb} GB of memory. Making a proof takes about 10 GB of memory and every processor there is, for some seconds up to half an hour, depending on how many people vote.${small ? " That is more than this server has: add another machine below, and switch it off here." : ""}`,
      }),
    ];
  }

  function machines() {
    if (!data.machines.length) return h("p", { class: "sa-hint", text: "None yet." });
    return h(
      "div",
      { class: "sa-table-wrap" },
      h(
        "table",
        { class: "sa-table" },
        h("thead", {}, h("tr", {}, ["Machine", "What it does", "Processors, memory", "Jobs done", ""].map((text) => h("th", { scope: "col", text })))),
        h(
          "tbody",
          {},
          data.machines.map((m) =>
            h(
              "tr",
              {},
              h("th", { scope: "row", text: m.name }),
              h("td", { text: machineState(m) }),
              h("td", { text: m.processors ? `${m.processors}, ${m.memoryGb} GB` : "\u2014" }),
              h("td", { text: m.jobs ? `${m.jobs}${m.failed ? ` (${m.failed} without a proof)` : ""}, the last in ${m.seconds} s` : "\u2014" }),
              h(
                "td",
                {},
                h("button", {
                  type: "button",
                  class: "btn btn-secondary",
                  text: "Remove",
                  "aria-label": `Remove ${m.name}`,
                  onclick: async () => {
                    if (!(await confirmDialog("Remove this machine?", [h("p", { text: `${m.name} gets no more work from this site, from now on. What it is doing at the moment is done by another one.` })], "Remove"))) return;
                    await act(async () => {
                      data = await call("DELETE", `/api/site-admin/proofs/machines/${encodeURIComponent(m.id)}`);
                      paint();
                      say(`${m.name} is removed. To stop the program there: ./prover.sh --stop`);
                    });
                  },
                })
              )
            )
          )
        )
      )
    );
  }

  const name = h("input", { id: "sa-proofs-name", type: "text", maxlength: "60", placeholder: "box in the cellar", autocomplete: "off" });
  const adding = h(
    "form",
    {
      class: "sa-row sa-add",
      onsubmit: (event) => {
        event.preventDefault();
        return act(async () => {
          const { machine, code } = await call("POST", "/api/site-admin/proofs/machines", { name: name.value });
          name.value = "";
          data = await call("GET", "/api/site-admin/proofs");
          paint();
          const line = lineFor({ site: window.location.origin, code, sourceUrl: data.sourceUrl });
          const field = h("textarea", { id: "sa-proofs-line", rows: "3", readonly: "", class: "sa-field-wide sa-code sa-line", spellcheck: "false" });
          field.value = line;
          box.line.replaceChildren(
            h(
              "div",
              { class: "notice", role: "status" },
              h("label", { for: "sa-proofs-line" }, h("strong", { text: `Paste this into a terminal on \u201c${machine.name}\u201d. It is shown only now.` })),
              field,
              h("button", {
                type: "button",
                class: "btn",
                text: "Copy",
                onclick: async () => {
                  field.select();
                  await navigator.clipboard.writeText(line).then(() => say("Copied."), () => say("Copy it by hand: it is selected.", true));
                },
              }),
              h("p", { class: "sa-hint", text: "It builds the prover for that processor, which takes 5 to 15 minutes, and connects to this site by itself. Whoever has the line can offer this site their work, and nothing else." })
            )
          );
          field.focus();
        });
      },
    },
    h("label", { for: "sa-proofs-name", text: "Name" }),
    name,
    h("button", { type: "submit", class: "btn", text: "Add a machine", disabled: !data.available })
  );

  function paint() {
    box.notes.replaceChildren(...notes());
    box.server.replaceChildren(...present(...server()));
    box.machines.replaceChildren(machines());
  }
  paint();
  root.append(
    h("p", { text: "Every civic vote ends with a proof that Ethereum checks: every ballot came from somebody on the roll, nobody voted twice, and the total is right. Making it is hard work for a computer. Ballots are taken at once, however long this takes; only the result waits for it." }),
    box.notes,
    box.server,
    h(
      "section",
      { class: "sa-card" },
      h("h2", { text: "Other machines" }),
      h("p", { text: "A Linux computer with Docker, 4 processors (x86-64) and 16 GB of memory or more, anywhere: at your place, or rented for the days of a vote. It connects to this site, so it needs no address of its own and no open port. With 4 processors it proves about 10,000 ballots an hour. Two machines prove twice as many." }),
      h("p", { class: "sa-hint", text: "It sees encrypted ballots, never who voted or how. It cannot change a result, because Ethereum checks every proof; one that gives wrong answers only costs time. So add machines that you trust to do their work." }),
      box.machines,
      adding,
      box.line
    )
  );
  view.replaceChildren(root);

  const timer = setInterval(async () => {
    if (!root.isConnected) return clearInterval(timer);
    if (document.hidden || root.contains(document.activeElement)) return undefined;
    const fresh = await call("GET", "/api/site-admin/proofs").catch(() => null);
    if (fresh && root.isConnected) {
      data = fresh;
      paint();
    }
    return undefined;
  }, LOOK_EVERY_MS);
}
