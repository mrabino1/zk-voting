/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * "How civic votes are counted" (/setup, and later the same place for the super admin): polls
 * only, the practice chain inside this installation, or a public Ethereum network where this site
 * starts an L2 of its own. For a public network the page names one account to send ETH to, watches
 * its balance, and starts the L2 with one button (src/votingSetup.mjs). Private keys stay on the
 * server; only their public addresses show.
 */

const LOOK_MS = 10_000;
const WORK_MS = 2_000;

const get = async (url) => {
  const res = await fetch(url, { headers: { accept: "application/json" }, credentials: "same-origin", cache: "no-store" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
};

/** "0.083 ETH", rounded up: somebody is about to send that much. */
export function ethUp(wei) {
  const w = BigInt(wei || 0);
  if (w === 0n) return "0 ETH";
  const unit = 10n ** BigInt(Math.max(0, w.toString().length - 2));
  const up = ((w + unit - 1n) / unit) * unit;
  const text = up.toString().padStart(19, "0");
  return `${`${text.slice(0, -18)}.${text.slice(-18)}`.replace(/\.?0+$/, "")} ETH`;
}

/** A balance, rounded down. */
export function ethDown(wei) {
  const text = BigInt(wei || 0).toString().padStart(19, "0");
  const short = `${text.slice(0, -18)}.${text.slice(-18).slice(0, 5)}`.replace(/\.?0+$/, "");
  return `${short === "0" && BigInt(wei || 0) > 0n ? "less than 0.00001" : short} ETH`;
}

/** After a save the containers start anew. True once the site answers again. */
export async function waitForRestart(timeoutMs = 90_000) {
  const t0 = Date.now();
  let sawDown = false;
  await new Promise((r) => setTimeout(r, 1500));
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch("/health", { cache: "no-store" });
      if (res.ok && (sawDown || Date.now() - t0 > 8000)) return true;
      if (!res.ok) sawDown = true;
    } catch {
      sawDown = true;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

const CHOICES = {
  polls: {
    title: "Polls only",
    body: "No civic votes. Polls are counted on this server, and there is nothing to pay. You can add civic votes later.",
  },
  "local-test": {
    title: "Practice chain on this server",
    body: "Civic votes work completely, on a private Ethereum chain inside this installation. Free, and good for trying everything out and for rehearsals. Nobody outside can check the count, so it is not for a vote that matters.",
  },
  shared: {
    title: "A public Ethereum network",
    body: "This site gets an L2 of its own, and Ethereum checks every count. You send some ETH to this site's account for the fees; voters never pay.",
  },
};

const address = (h, network, value) =>
  network?.explorer && value
    ? h("a", { href: `${network.explorer}/address/${value}`, target: "_blank", rel: "noopener noreferrer" }, h("code", { text: value }))
    : h("code", { text: value || "" });

const field = (h, { id, label, hint, ...input }) =>
  h("label", { class: "field", for: id }, h("span", { class: "field-label", text: label }), h("input", { id, autocomplete: "off", spellcheck: "false", ...input }), hint ? h("span", { class: "field-hint" }, ...[].concat(hint)) : null);

/** What the button does now, in words. `doing`: "contract 2", "l2" (src/votingSetup.mjs). */
function doingText(n) {
  const [what, number] = String(n.doing || "").split(" ");
  if (what === "contract") return `Putting the voting contract on ${n.name}: part ${number} of 4…`;
  if (what === "l2") return `Starting your L2 on ${n.name}…`;
  return "Finishing…";
}

/** Everything of it that the page shows. */
const seen = (n) => JSON.stringify([n.working, n.done, n.doing, n.problem, n.enough, ethUp(n.neededWei), ethUp(n.startWei), ethDown(n.balanceWei)]);

export function votingStep(ctx) {
  const { h, state, isSuper, run, api, paint, stepBadge } = ctx;
  const v = state.voting;
  const mine = (state.votingForm ??= { choice: null, network: "", l1Rpc: "", practice: true, relay: "", browserRpcs: null });

  const load = async () => {
    state.votingBusy = true;
    try {
      const [voting, rollup] = await Promise.all([get("/api/setup/voting"), get("/api/setup/rollup")]);
      Object.assign(state, { voting, rollup, votingError: "" });
      // On a new site the practice chain is chosen: nobody has to decide anything to hold a first vote.
      mine.choice ??= voting.next ? "shared" : voting.mode && voting.mode !== "environment" ? voting.mode : voting.networks?.some((n) => n.builtIn) ? "local-test" : "polls";
      mine.network ||= voting.next?.network || (voting.mode === "shared" ? voting.network : "");
      if (voting.mode === "shared") {
        mine.relay ||= voting.relay || "";
        mine.browserRpcs ??= voting.browserRpcs?.join("\n") || null;
      }
      if (voting.next) await look();
    } catch (err) {
      state.votingError = err.message || "Could not reach the setup API.";
    } finally {
      state.votingBusy = false;
      paint();
    }
  };

  /** The account's balance, and how starting the L2 goes. Looks again while the panel is there. */
  const look = async () => {
    clearTimeout(state.nextTimer);
    const before = state.next;
    try {
      state.next = await get("/api/setup/voting/next");
    } catch (err) {
      // When the L2 is there, the site forgets this step and starts anew.
      if (before?.working) return void (await applied("Your L2 is there. The site starts anew to use it; this page goes on by itself."));
      state.next = { problem: err.message };
    }
    // Somebody may be typing somewhere else on this page.
    if (!before || seen(before) !== seen(state.next)) paint();
    state.nextTimer = setTimeout(() => document.getElementById("setup-voting-next") && look(), state.next.working ? WORK_MS : LOOK_MS);
  };

  const applied = async (text) => {
    Object.assign(state, { info: text, next: null });
    paint();
    const back = await waitForRestart();
    Object.assign(state, { rollupLooks: 0, info: back ? "Saved, and in use." : "Saved, but the site has not come back yet. Load this page again in a minute.", voting: undefined, rollup: undefined, votingForm: null });
    paint();
  };

  if (isSuper() && v === undefined && !state.votingBusy) {
    state.voting = null;
    queueMicrotask(load);
  }

  const r = state.rollup;
  // The L2 operator starts a little later than the site: the page looks again by itself.
  if (r?.problems?.length && v?.mode && v.mode !== "polls" && !v.next && !(state.rollupLooks > 40)) {
    clearTimeout(state.rollupTimer);
    const again = async () => {
      if (!document.getElementById("setup-rollup-status")) return;
      state.rollupLooks = (state.rollupLooks || 0) + 1;
      const seenNow = await get("/api/setup/rollup").catch(() => null);
      if (seenNow && JSON.stringify(seenNow.problems) !== JSON.stringify(state.rollup?.problems)) {
        state.rollup = seenNow;
        paint();
      } else if (state.rollupLooks <= 40) state.rollupTimer = setTimeout(again, WORK_MS);
    };
    state.rollupTimer = setTimeout(again, WORK_MS);
  }
  const done = Boolean(v?.mode && (v.mode !== "environment" || (r?.configured && !r.problems?.length)));
  const head = h("h2", { id: "setup-rollup-h" }, stepBadge(done), " How civic votes are counted");
  const section = (...body) => h("section", { class: `panel setup-step${done ? " is-done" : ""}`, "aria-labelledby": "setup-rollup-h" }, head, ...body);
  if (!isSuper()) return section(h("p", { class: "field-hint", text: state.status?.setupComplete ? "Setup is finished." : "Create the super admin first." }));

  const networks = v?.networks || [];
  const chosen = networks.find((n) => !n.builtIn && n.id === mine.network) || null;
  const locked = Boolean(v?.lockedByEnvironment?.length);
  const moves = v && (mine.choice !== v.mode || (mine.choice === "shared" && mine.network !== v.network));
  const waits = Boolean(v?.unfinished?.length && v.mode !== null && moves);
  const off = locked || state.busy;

  const save = (event) => {
    event.preventDefault();
    const body = { mode: mine.choice };
    if (body.mode === "shared") {
      Object.assign(body, { network: mine.network, l1Rpc: mine.l1Rpc, practice: mine.practice, relay: mine.relay });
      if (mine.browserRpcs != null) body.browserRpcs = mine.browserRpcs;
    }
    run(async () => {
      const saved = await api("/api/setup/voting", { method: "PUT", body });
      state.voting = saved;
      mine.l1Rpc = "";
      if (!saved.saved.applied) return void (await look());
      if (saved.restarting) return void (await applied("Saved. The site restarts to use it; this page goes on by itself in about 20 seconds."));
      state.info = "Saved. Restart the site to use it.";
    });
  };

  const choice = (id) =>
    h(
      "label",
      { class: `choice choice-card${mine.choice === id ? " is-selected" : ""}`, for: `setup-voting-${id}` },
      h("input", {
        id: `setup-voting-${id}`,
        type: "radio",
        name: "votingMode",
        value: id,
        checked: mine.choice === id,
        disabled: off,
        onChange: () => {
          mine.choice = id;
          paint();
        },
      }),
      h("span", {}, h("strong", { text: CHOICES[id].title }), h("span", { class: "field-hint", text: CHOICES[id].body }))
    );

  const running = v?.mode === "shared" && v.network === chosen?.id;
  const weak = v?.machine && v.machine.memoryGb < v.machine.proofsNeedGb;
  const publicFields = () =>
    h(
      "div",
      { class: "stack", id: "setup-voting-shared" },
      h(
        "label",
        { class: "field", for: "setup-voting-network" },
        h("span", { class: "field-label", text: "Network" }),
        h(
          "select",
          {
            id: "setup-voting-network",
            disabled: off,
            onChange: (e) => {
              mine.network = e.target.value;
              mine.browserRpcs = null;
              paint();
            },
          },
          h("option", { value: "", text: "Choose a network…", selected: !mine.network }),
          ...networks.filter((n) => !n.builtIn).map((n) => h("option", { value: n.id, selected: mine.network === n.id, text: `${n.name}${n.available ? "" : " (not available yet)"}` }))
        ),
        chosen ? h("span", { class: "field-hint", text: chosen.summary }) : null
      ),
      chosen && !chosen.available ? h("div", { class: "notice notice-warn", role: "status", id: "setup-voting-unavailable" }, h("p", { text: chosen.availabilityNote })) : null,
      chosen?.available
        ? field(h, {
            id: "setup-voting-rpc",
            label: `RPC address for ${chosen.name}`,
            hint: [
              "How this server talks to Ethereum. ",
              running && v.l1Rpc ? `In use: ${v.l1Rpc}. Leave this empty to keep it. ` : "",
              ...(chosen.rpcHints || []).map((hint) => `${hint} `),
            ],
            type: "url",
            inputmode: "url",
            placeholder: running && v.l1Rpc ? v.l1Rpc : "https://…",
            value: mine.l1Rpc,
            disabled: off,
            required: !(running && v.l1Rpc) && v?.next?.network !== chosen.id,
            onInput: (e) => {
              mine.l1Rpc = e.target.value;
            },
          })
        : null,
      chosen?.available && chosen.ownContract && !running
        ? h(
            "fieldset",
            { class: "choice-list" },
            h("legend", { class: "field-label", text: `There is no shared voting contract on ${chosen.name} yet, so this site puts one there. How should it check the count?` }),
            ...[
              [true, "It takes this server's word", "For practice. Works on any server."],
              [false, "It checks proofs, as in a real election", weak
                  ? `Making the proofs takes about ${v.machine.proofsNeedGb} GB of memory, and this server has ${v.machine.memoryGb} GB. So you need a second Linux computer for them. Site admin gives you one line to paste there (Civic votes: proofs).`
                  : "This server makes the proofs, up to 10,000 ballots an hour for every 4 processors. You can add other machines for that in Site admin (Civic votes: proofs)."],
            ].map(([value, title, hint]) =>
              h(
                "label",
                { class: "choice", for: `setup-voting-practice-${value}` },
                h("input", {
                  id: `setup-voting-practice-${value}`,
                  type: "radio",
                  name: "practice",
                  checked: mine.practice === value,
                  disabled: off,
                  onChange: () => {
                    mine.practice = value;
                    paint();
                  },
                }),
                h("span", {}, h("strong", { text: title }), h("span", { class: "field-hint", text: hint }))
              )
            )
          )
        : null,
      chosen?.available && !chosen.ownContract && weak
        ? h(
            "div",
            { class: "notice notice-warn", role: "status" },
            h("p", { text: `Making the proofs takes about ${v.machine.proofsNeedGb} GB of memory, and this server has ${v.machine.memoryGb} GB. So you need a second Linux computer for them; until it is there, ballots are taken, but no result can be shown. Site admin gives you one line to paste there (Civic votes: proofs).` })
          )
        : null,
      chosen?.available
        ? h(
            "details",
            { class: "setup-advanced" },
            h("summary", { text: "More: voters' browsers and a relay" }),
            h(
              "div",
              { class: "stack" },
              h(
                "label",
                { class: "field", for: "setup-voting-browser-rpcs" },
                h("span", { class: "field-label", text: "Ethereum servers that voters' browsers ask" }),
                h("textarea", {
                  id: "setup-voting-browser-rpcs",
                  rows: "3",
                  spellcheck: "false",
                  disabled: off,
                  value: mine.browserRpcs ?? (chosen.browserRpcs || []).join("\n"),
                  onInput: (e) => {
                    mine.browserRpcs = e.target.value;
                  },
                }),
                h("span", { class: "field-hint", text: "Each voter's device asks these whether the vote is real, so it does not have to believe this site. One address per line, best from different organisations. They must be open to everybody: do not put your own key here." })
              ),
              field(h, {
                id: "setup-voting-relay",
                label: "Relay (optional)",
                hint: "A relay passes closed ballots on, so that this server never sees which internet address a ballot came from. Somebody else has to run it, otherwise it protects nobody: l2/relay in the source code is all they need.",
                type: "url",
                placeholder: "https://…",
                value: mine.relay,
                disabled: off,
                onInput: (e) => {
                  mine.relay = e.target.value;
                },
              })
            )
          )
        : null
    );

  const canSave = !off && !waits && (mine.choice !== "shared" || chosen?.available);
  const form = () =>
    h(
      "form",
      { class: "stack", onSubmit: save, id: "setup-voting-form" },
      h("fieldset", { class: "choice-list" }, h("legend", { class: "field-label", text: "Where civic votes are counted" }), choice("polls"), choice("local-test"), choice("shared")),
      mine.choice === "shared" ? publicFields() : null,
      waits
        ? h("div", { class: "notice notice-warn", role: "status", id: "setup-voting-unfinished" }, h("p", { text: `Still going on where votes are counted now: ${v.unfinished.map((e) => e.title).join(", ")}. You can change this once that is counted or cancelled.` }))
        : null,
      h("div", { class: "actions" }, h("button", { class: "btn", type: "submit", disabled: !canSave, text: state.busy ? "Saving…" : mine.choice === "shared" && !running ? "Continue" : "Save and use" }))
    );

  return section(
    h("p", { text: "Polls are always counted on this server. In a civic vote nobody, not even you, sees a single ballot: only the total is ever opened, by several guardians together. Choose where such votes are counted. You can change this whenever no civic vote is going on." }),
    state.votingError ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: state.votingError })) : null,
    !v
      ? h("p", { class: "muted", text: state.votingError ? "" : "Loading…" })
      : h(
          "div",
          { class: "stack" },
          v.available ? null : h("div", { class: "notice", role: "status" }, h("p", { text: "This installation has no shared settings volume, so the choice cannot be saved here. Use one of the compose files that come with it, or set the rollup variables in the environment." })),
          locked
            ? h("div", { class: "notice", role: "status", id: "setup-voting-locked" }, h("p", {}, "Fixed by environment variables: ", h("code", { text: v.lockedByEnvironment.join(", ") }), ". Remove them in your hosting settings to choose here instead."))
            : null,
          v.next && !locked ? nextPanel({ ...ctx, look, networks }) : null,
          v.available && !v.next ? form() : null,
          stateOf(ctx, networks, load)
        )
  );
}

/** A public network that is chosen, until this site's L2 is there. */
function nextPanel({ h, state, run, api, paint, look, networks }) {
  const n = state.next;
  const network = networks.find((x) => x.id === n?.network) || null;
  const start = () =>
    run(async () => {
      await api("/api/setup/voting/next/start", { method: "POST", body: {} });
      await look();
    });
  const forget = () =>
    run(async () => {
      state.voting = await api("/api/setup/voting/next", { method: "DELETE" });
      state.next = null;
    });
  const body = !n
    ? [h("p", { class: "muted", text: "Loading…" })]
    : n.working
      ? [
          h("p", { role: "status", "aria-live": "polite", text: doingText(n) }),
          h("progress", { max: String(n.of || 1), value: String(n.done || 0), "aria-label": "Progress" }),
          h("p", { class: "field-hint", text: "This takes a few minutes. You can close this page; the work goes on." }),
        ]
      : [
          n.neededWei
            ? h("p", {}, "Send ", h("strong", { text: ethUp(n.neededWei) }), ` on ${n.name} to this site's account. It pays the fees on Ethereum; voters never pay. ${ethUp(n.startWei)} is enough to start, the rest is for your first vote.`)
            : null,
          h(
            "dl",
            { class: "status-dl" },
            h("dt", { text: "This site's account" }),
            h("dd", {}, address(h, network, n.account)),
            h("dt", { text: "On it now" }),
            h("dd", { id: "setup-voting-balance", text: n.balanceWei == null ? "unknown" : ethDown(n.balanceWei) })
          ),
          n.faucet ? h("p", {}, "On this network ETH is free and has no value: ", h("a", { href: n.faucet, target: "_blank", rel: "noopener noreferrer", text: "get some from a faucet" }), ".") : null,
          h("p", { class: "field-hint", text: "The key of this account was made on this server and stays there. Make a backup of the server's volumes: without them nobody can use the account, or the L2." }),
          n.problem ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: `${n.problem} You can try again; it goes on where it stopped.` })) : null,
          h(
            "div",
            { class: "actions" },
            h("button", { class: "btn", type: "button", id: "setup-voting-start", disabled: state.busy || !n.enough, onClick: start, text: n.enough ? "Start our L2" : "Waiting for ETH…" }),
            h("button", { class: "btn btn-secondary", type: "button", disabled: state.busy, onClick: forget, text: "Choose something else" })
          ),
        ];
  return h("div", { class: "notice stack", id: "setup-voting-next" }, h("h3", { text: `Your L2 on ${n?.name || "a public network"}` }), ...body);
}

/** Is it in order, and how long does the money last? */
function stateOf({ h, state }, networks, load) {
  const { rollup: r, voting: v } = state;
  if (!r || !v.mode || v.mode === "polls") return null;
  const network = networks.find((n) => n.chainId === r.chainId) || null;
  const f = r.funding;
  const problems = r.problems || [];
  const row = (label, value) => (value ? [h("dt", { text: label }), h("dd", {}, value)] : []);
  const money = f && v.mode !== "local-test" ? `${ethDown(f.balanceWei)}: enough for about ${f.electionsLeft} vote${f.electionsLeft === 1 ? "" : "s"}` : null;
  return h(
    "div",
    { class: "stack", id: "setup-rollup-status" },
    h("h3", { text: "In use now" }),
    h(
      "dl",
      { class: "status-dl" },
      ...row("Network", network?.name || (r.chainId != null ? `chain ${r.chainId}` : null)),
      ...row("Voting contract", r.address ? address(h, network, r.address) : null),
      ...row("Your L2", r.l2Id ? `number ${r.l2Id}` : null),
      ...row("This site's account", r.nodeAccount && v.mode !== "local-test" ? address(h, network, r.nodeAccount) : null),
      ...row("On its accounts", money),
      ...row("L2 operator", r.l2 ? (r.l2.status === "ok" ? "running" : r.l2.reason || r.l2.status) : null)
    ),
    problems.length
      ? h("div", { class: "notice notice-warn", role: "status" }, h("p", { text: "Not ready yet. After a start this takes a minute." }), h("ul", {}, ...problems.map((p) => h("li", { text: p }))))
      : null,
    f && f.level !== "ok" && v.mode !== "local-test"
      ? h("div", { class: "notice notice-warn", role: "alert", id: "setup-rollup-funding" }, h("p", { text: `Send more ETH to this site's account before the next vote: one takes about ${ethUp(f.electionWei)} at today's prices. With more than that, ballots get to Ethereum sooner after people have voted.` }))
      : null,
    h("div", { class: "actions" }, h("button", { class: "btn btn-secondary", type: "button", disabled: state.votingBusy, onClick: load, text: "Check again" }))
  );
}
