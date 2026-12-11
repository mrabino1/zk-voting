/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * First-run setup steps 5 and 6 (plugged into setup.js via ctx.setupExtraSteps):
 *   5. Website address: the host name, public URL and database this deployment
 *      runs with, and where each came from (the hosting platform, e.g. Coolify's
 *      domain, or an environment variable), plus the product name (saved in the app).
 *   6. How civic votes are counted: GET/PUT /api/setup/voting. Polls only, the
 *      built-in test chain, or the shared ZkVotingRollup on a public network from
 *      packages/chain-client/networks.json. Then GET /api/setup/rollup: the
 *      contract, the node account and its L1 balance, and whether the L2 answers.
 *      On a shared network it then waits for the contract's governor (polling
 *      GET /api/setup/voting/approval) and moves on by itself once approved.
 *   7. Token polls (ERC-20): GET/PUT /api/setup/polls, live checks and a
 *      "find the start block" lookup (src/pollsSetup.mjs).
 *   8. Email: GET/PUT /api/setup/mail and a test email (src/mailSetup.mjs).
 * Secrets (setup token, database URL, private keys, L2_BALLOT_TOKEN) never reach
 * this page. Generated keys stay on the server; only their public addresses show.
 */

const RERUN = "./setup.sh";

function row(h, label, value) {
  return [h("dt", { text: label }), h("dd", {}, value == null || value === "" ? h("span", { class: "muted", text: "not set" }) : value)];
}

function siteStep(ctx) {
  const { h, state, isSuper, run, api, stepBadge } = ctx;
  const s = state.status;
  const site = s?.site;
  const locked = !isSuper() || s?.setupComplete;
  const head = h("h2", { id: "setup-site-h" }, stepBadge(5, Boolean(site?.productNameSaved || s?.setupComplete)), " Website address");
  if (!site) {
    return h(
      "section",
      { class: "panel setup-step", "aria-labelledby": "setup-site-h" },
      head,
      h("p", { class: "field-hint", text: s?.setupComplete ? "Setup is finished." : "Create the super admin first." })
    );
  }
  if (state.productName == null) state.productName = site.productName;
  const save = (event) => {
    event.preventDefault();
    run(async () => {
      state.status = await api("/api/setup/site", { method: "PUT", body: { productName: state.productName } });
      state.productName = state.status.site.productName;
      state.info = `Product name ${state.productName} saved.`;
    });
  };
  return h(
    "section",
    { class: `panel setup-step${site.productNameSaved ? " is-done" : ""}`, "aria-labelledby": "setup-site-h" },
    head,
    site.insecureHttp
      ? h(
          "div",
          { class: "notice notice-warn", role: "alert", id: "setup-site-http" },
          h("p", {}, h("strong", { text: "This site is on plain http. " }), "Passkeys (how voters and officials sign in) only work over https. In Coolify, open the node service, set ", h("strong", { text: "Domains" }), " to your own address with https, for example ", h("code", { text: "https://vote.example.org" }), ", and redeploy. Do this before anyone registers: passkeys are tied to the address.")
        )
      : null,
    h("p", {}, addressHelp(h, site)),
    h(
      "dl",
      { class: "status-dl", id: "setup-site-env" },
      ...row(h, "Public hostname", site.voteFqdn ? [h("code", { text: site.voteFqdn }), sourceTag(h, site.sources?.voteFqdn)] : null),
      ...row(h, "Public URL", site.publicOrigin ? h("code", { text: site.publicOrigin }) : null),
      ...row(h, "Passkey RP ID", site.rpId ? h("code", { text: site.rpId }) : null),
      ...row(h, "Behind a proxy", site.trustProxy ? [`yes (TRUST_PROXY=${site.trustProxy})`, sourceTag(h, site.sources?.trustProxy)] : "no"),
      ...row(h, "App port (in the container)", String(site.port ?? "")),
      ...row(h, "Database", site.database === "postgres" ? ["Postgres (connection not shown)", sourceTag(h, site.sources?.database)] : "JSON files in the data volume"),
      ...row(h, "Setup token", site.setupTokenSet ? "set (not shown)" : "not set")
    ),
    locked
      ? h("p", {}, "Product name: ", h("strong", { text: site.productName }))
      : h(
          "form",
          { class: "stack", onSubmit: save },
          h(
            "label",
            { class: "field", for: "setup-product-name" },
            h("span", { class: "field-label", text: "Product name" }),
            h("input", {
              id: "setup-product-name",
              maxlength: "60",
              value: state.productName,
              placeholder: site.productNameDefault,
              onInput: (e) => {
                state.productName = e.target.value;
              },
            }),
            h("span", { class: "field-hint", text: `Shown in the header, emails and receipts. Empty = ${site.productNameDefault} (BRAND_NAME or the default). The header logo stays the built-in mark until Site admin > Layout & appearance > Branding sets another. Site admin can change the name later too.` })
          ),
          h("div", { class: "actions" }, h("button", { class: "btn", type: "submit", disabled: state.busy, text: "Save product name" }))
        ),
    identityForm(h, ctx)
  );
}

const SOURCE_TEXT = {
  platform: "from your hosting platform",
  environment: "set as an environment variable",
  setup: "chosen on this page",
};

function sourceTag(h, source) {
  const text = SOURCE_TEXT[source];
  return text ? h("span", { class: "muted", text: ` (${text})` }) : null;
}

/** Where to change the address, in the words of how this deployment is run. */
function addressHelp(h, site) {
  const fromPlatform = site.sources?.voteFqdn === "platform";
  if (fromPlatform) {
    return [
      "These follow the domain your hosting platform gives the site. To change the address, change the node service's domain in Coolify and redeploy; nothing else to edit. To pin a different one, set ",
      h("code", { text: "VOTE_FQDN" }),
      " in Coolify's Environment Variables.",
    ];
  }
  return [
    "These come from environment variables. In Coolify, edit them under Environment Variables and redeploy. On your own server, run ",
    h("code", { text: RERUN }),
    " (it rewrites ",
    h("code", { text: "voting_node/.env" }),
    ") and restart.",
  ];
}

/**
 * "Who runs this site": the footer contact and the source / project / forum links.
 * This repository is forked; a fork's footer must not send visitors to the upstream
 * project's inbox. Editable after setup finishes (PUT /api/setup/identity).
 */
function identityForm(h, { state, run, api, isSuper }) {
  const site = state.status?.site;
  const id = site?.identity;
  if (!id || !isSuper()) return null;
  if (!state.identity) {
    state.identity = {
      contactEmail: id.contactEmail || "",
      contractingCta: Boolean(id.contractingCta),
      sourceUrl: id.sourceUrl || "",
      projectUrl: id.projectUrl || "",
      forumUrl: id.forumUrl || "",
    };
  }
  const f = state.identity;
  const fixedNote = (field) =>
    id.sources?.[field] === "environment" ? h("span", { class: "field-hint", text: "Currently set by an environment variable; saving here overrides it." }) : null;
  const input = (field, label, hint, type = "url") =>
    h(
      "label",
      { class: "field", for: `setup-identity-${field}` },
      h("span", { class: "field-label", text: label }),
      h("input", {
        id: `setup-identity-${field}`,
        type,
        autocomplete: "off",
        spellcheck: "false",
        value: f[field],
        onInput: (e) => {
          f[field] = e.target.value;
        },
      }),
      h("span", { class: "field-hint", text: hint }),
      fixedNote(field)
    );
  const save = (event) => {
    event.preventDefault();
    run(async () => {
      state.status = await api("/api/setup/identity", {
        method: "PUT",
        body: {
          contactEmail: f.contactEmail,
          contractingCta: f.contractingCta,
          sourceUrl: f.sourceUrl,
          projectUrl: f.projectUrl || "none",
          forumUrl: f.forumUrl || "none",
        },
      });
      state.identity = null;
      state.info = "Saved. Every page's footer now shows these.";
    });
  };
  return h(
    "form",
    { class: "stack", onSubmit: save, id: "setup-identity" },
    h("h3", { text: "Who runs this site" }),
    h("p", { class: "field-hint", text: "Shown in every page's footer. Leave the contact empty to show none; the upstream project's address is never used on your site." }),
    input("contactEmail", "Public contact email", "Where visitors can reach the people who run this site.", "email"),
    h(
      "label",
      { class: "check-row", for: "setup-identity-contractingCta" },
      h("input", {
        id: "setup-identity-contractingCta",
        type: "checkbox",
        checked: f.contractingCta,
        onChange: (e) => {
          f.contractingCta = Boolean(e.target.checked);
        },
      }),
      h("span", { text: "Offer implementation help to other organisations in the footer (needs a contact email)." })
    ),
    input(
      "sourceUrl",
      "Source code of this site",
      "Your fork's repository, for example https://github.com/your-org/zk-voting. The AGPL licence requires a site running modified code to offer its own source."
    ),
    input("projectUrl", "About the project", "Where the About link points. Empty hides it."),
    input("forumUrl", "Community forum", "Your own Discourse, the project's forum, or empty to hide it."),
    h("div", { class: "actions" }, h("button", { class: "btn", type: "submit", disabled: state.busy, text: "Save site details" }))
  );
}

function formatEth(wei) {
  const w = BigInt(wei || 0);
  const whole = w / 10n ** 18n;
  const frac = (w % 10n ** 18n).toString().padStart(18, "0").slice(0, 6);
  return `${whole}.${frac} ETH`;
}

function fundingNotice(h, f) {
  if (!f) return null;
  const warn = f.level === "low" || f.level === "empty";
  const text =
    f.level === "ok"
      ? `Node account funded: ${formatEth(f.balanceWei)} (about ${f.callsLeft} L1 calls).`
      : f.level === "low"
        ? `Node account balance is low: ${formatEth(f.balanceWei)} covers about ${f.callsLeft} L1 calls. Top it up before publishing votes.`
        : `Node account cannot pay for an L1 call: ${formatEth(f.balanceWei)}. Publishing and finalizing votes will fail until it is funded.`;
  return h(
    "div",
    { class: warn ? "notice notice-warn" : "notice notice-ok", role: warn ? "alert" : "status", id: "setup-rollup-funding" },
    h("p", {}, warn ? h("strong", { text: `Warning: L1 balance ${f.level}. ` }) : null, text)
  );
}

const MODE_TEXT = {
  polls: {
    title: "Polls only",
    body: "Civic votes stay switched off. Polls are counted on this server, with nothing to pay. Token polls (ERC-20) still read token balances from Ethereum mainnet; set that up in step 7.",
  },
  "local-test": {
    title: "Built-in test chain",
    body: "Civic votes run on a private practice Ethereum chain inside this deployment. Free, nothing of value at stake. Use it to learn the system and run rehearsals; switch to a public network before a real election.",
  },
  shared: {
    title: "A public Ethereum network",
    body: "Civic votes settle on the one shared, audited ZkVotingRollup contract that every zk-voting site uses. This server gets its own accounts, and you fund them with ETH for gas. Voters never pay.",
  },
  environment: {
    title: "Set in the environment",
    body: "The rollup settings are fixed by environment variables, so this page shows them but leaves them alone.",
  },
};

function explorerLink(h, network, address) {
  if (!network?.explorer || !address) return h("code", { text: address || "" });
  return h("a", { href: `${network.explorer}/address/${address}`, target: "_blank", rel: "noopener noreferrer" }, h("code", { text: address }));
}

/** After a save the node and l2 restart. Wait until /health answers again, then reload state. */
async function waitForRestart(timeoutMs = 90_000) {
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

const APPROVAL_POLL_MS = 20_000;

/**
 * Shared network: wait for the contract's governor. Polls L1 through the server until the
 * operator account is approved and the node account is a clerk of a jurisdiction; the
 * server then saves the jurisdiction id and the site restarts by itself.
 */
function approvalPanel(ctx) {
  const { h, state, paint } = ctx;
  const a = state.approval;
  const check = async () => {
    clearTimeout(state.approvalTimer);
    state.approvalBusy = true;
    paint();
    try {
      const res = await fetch("/api/setup/voting/approval", { headers: { accept: "application/json" }, credentials: "same-origin", cache: "no-store" });
      state.approval = res.ok ? await res.json() : { error: `HTTP ${res.status}` };
    } catch (err) {
      state.approval = { error: err?.message || "Could not reach the setup API." };
    } finally {
      state.approvalBusy = false;
    }
    if (state.approval?.restarting) {
      state.info = "The governor approved this site. Its jurisdiction id is saved; the site is restarting to use it.";
      paint();
      const back = await waitForRestart();
      state.info = back ? "Approved and connected. Civic votes can now be published." : "Approved. The site has not come back yet; reload this page in a minute.";
      state.approval = undefined;
      state.rollup = undefined;
      state.voting = undefined;
      paint();
      return;
    }
    paint();
    if (!state.approval?.ready && document.getElementById("setup-voting-approval")) {
      state.approvalTimer = setTimeout(check, APPROVAL_POLL_MS);
    }
  };
  if (a === undefined && !state.approvalBusy) {
    state.approval = null;
    queueMicrotask(check);
  }
  const tick = (ok, text) => h("li", { class: ok ? "is-done" : "" }, h("span", { "aria-hidden": "true", text: ok ? "✓ " : "… " }), text);
  if (a?.ready) {
    return h(
      "div",
      { class: "notice notice-ok", role: "status", id: "setup-voting-approval" },
      h("p", {}, h("strong", { text: "Approved. " }), "This site is an approved operator and a clerk of jurisdiction ", h("code", { text: a.jurisdictionId }), ". Civic votes can be published.")
    );
  }
  return h(
    "div",
    { class: "notice", role: "status", "aria-live": "polite", id: "setup-voting-approval" },
    h("p", {}, h("strong", { text: "Waiting for approval. " }), "The shared contract's governor must approve this site before it can publish civic votes. Send them the two addresses above and ask them to:"),
    h(
      "ul",
      {},
      tick(a?.operatorApproved, "approve the L2 operator account (setOperator), and"),
      tick(a?.nodeIsClerk, "create a jurisdiction for your organisation and make the node account its clerk (createJurisdiction, then setClerk).")
    ),
    a?.adminOf?.length
      ? h("p", {}, "The node account is already the admin of jurisdiction ", h("code", { text: a.adminOf[0] }), ". It still needs to be added as a clerk (setClerk).")
      : null,
    h("p", { class: "field-hint", text: "You can leave this page open: it checks Ethereum every 20 seconds and carries on by itself once both are done. Nothing to copy or type. The planned per-L2 contract (docs/proposals/PER-L2-ROLLUP.md) removes this step." }),
    a?.error ? h("p", { class: "field-hint", text: a.error }) : null,
    h(
      "div",
      { class: "actions" },
      h("button", { class: "btn btn-secondary", type: "button", disabled: state.approvalBusy, onClick: check, text: state.approvalBusy ? "Checking…" : "Check now" }),
      a?.checkedAt ? h("span", { class: "muted", text: ` Last checked ${new Date(a.checkedAt).toLocaleTimeString()}.` }) : null
    )
  );
}

function rollupStep(ctx) {
  const { h, state, isSuper, run, api, paint, stepBadge } = ctx;
  const s = state.status;
  const v = state.voting;
  const r = state.rollup;
  const mode = v?.mode || null;
  const done = Boolean(mode && mode !== "environment" ? true : r?.configured && !r?.problems?.length);
  const head = h("h2", { id: "setup-rollup-h" }, stepBadge(6, done), " How civic votes are counted");

  const load = async () => {
    state.rollupBusy = true;
    paint();
    try {
      const [vr, rr] = await Promise.all([
        fetch("/api/setup/voting", { headers: { accept: "application/json" }, credentials: "same-origin" }),
        fetch("/api/setup/rollup", { headers: { accept: "application/json" }, credentials: "same-origin" }),
      ]);
      state.voting = vr.ok ? await vr.json() : null;
      state.rollup = await rr.json();
      state.rollupError = rr.ok ? "" : state.rollup?.error || `HTTP ${rr.status}`;
      if (state.votingChoice == null) state.votingChoice = state.voting?.mode && state.voting.mode !== "environment" ? state.voting.mode : "polls";
      if (state.votingNetwork == null) state.votingNetwork = state.voting?.network && state.voting.network !== "local-test" ? state.voting.network : "";
    } catch (err) {
      state.rollupError = err?.message || "Could not reach the setup API.";
    } finally {
      state.rollupBusy = false;
      paint();
    }
  };
  if (isSuper() && state.rollup === undefined && !state.rollupBusy) {
    state.rollup = null;
    queueMicrotask(load);
  }
  if (!isSuper()) {
    return h("section", { class: "panel setup-step", "aria-labelledby": "setup-rollup-h" }, head, h("p", { class: "field-hint", text: s?.setupComplete ? "Setup is finished." : "Create the super admin first." }));
  }

  const networks = v?.networks || [];
  const publicNets = networks.filter((n) => !n.builtIn);
  const chosenNet = publicNets.find((n) => n.id === state.votingNetwork) || null;
  const locked = v?.lockedByEnvironment?.length > 0;
  const stranded = v?.published?.length > 0;

  const save = (event) => {
    event.preventDefault();
    const body = { mode: state.votingChoice };
    if (body.mode === "shared") {
      body.network = state.votingNetwork;
      body.l1Rpc = state.votingRpc || "";
    }
    run(async () => {
      const saved = await api("/api/setup/voting", { method: "PUT", body });
      state.voting = saved;
      if (saved.restarting) {
        state.info = "Saved. The site is restarting to apply it; this page reconnects by itself in about 20 seconds.";
        paint();
        const back = await waitForRestart();
        state.info = back ? `Saved: ${MODE_TEXT[saved.saved.mode].title}.` : "Saved, but the site has not come back yet. Reload this page in a minute.";
      } else {
        state.info = `Saved: ${MODE_TEXT[saved.saved.mode].title}. Restart the app (node and l2) to apply it.`;
      }
      state.rollup = undefined;
      state.voting = undefined;
    });
  };

  const choice = (id) => {
    const t = MODE_TEXT[id];
    return h(
      "label",
      { class: `choice choice-card${state.votingChoice === id ? " is-selected" : ""}`, for: `setup-voting-${id}` },
      h("input", {
        id: `setup-voting-${id}`,
        type: "radio",
        name: "votingMode",
        value: id,
        checked: state.votingChoice === id,
        disabled: locked || state.busy,
        onChange: () => {
          state.votingChoice = id;
          paint();
        },
      }),
      h("span", {}, h("strong", { text: t.title }), h("span", { class: "field-hint", text: t.body }))
    );
  };

  const sharedFields =
    state.votingChoice === "shared"
      ? h(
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
                disabled: locked || state.busy,
                onChange: (e) => {
                  state.votingNetwork = e.target.value;
                  paint();
                },
              },
              h("option", { value: "", text: "Choose a network…", selected: !state.votingNetwork }),
              ...publicNets.map((n) =>
                h("option", { value: n.id, selected: state.votingNetwork === n.id, text: `${n.name}${n.available ? "" : " (not available yet)"}` })
              )
            ),
            chosenNet ? h("span", { class: "field-hint", text: `${chosenNet.summary} Chain id ${chosenNet.chainId}, filled in for you.` }) : null
          ),
          chosenNet && !chosenNet.available
            ? h("div", { class: "notice notice-warn", role: "status", id: "setup-voting-unavailable" }, h("p", { text: chosenNet.availabilityNote }))
            : null,
          chosenNet && chosenNet.available
            ? h(
                "label",
                { class: "field", for: "setup-voting-rpc" },
                h("span", { class: "field-label", text: `RPC address for ${chosenNet.name}` }),
                h("input", {
                  id: "setup-voting-rpc",
                  type: "url",
                  inputmode: "url",
                  autocomplete: "off",
                  spellcheck: "false",
                  placeholder: "https://…",
                  value: state.votingRpc || "",
                  required: true,
                  onInput: (e) => {
                    state.votingRpc = e.target.value;
                  },
                }),
                h(
                  "span",
                  { class: "field-hint" },
                  "How this server talks to Ethereum. We check it is really on ",
                  chosenNet.name,
                  " before saving. ",
                  ...(chosenNet.rpcHints || []).map((hint) => `${hint} `)
                )
              )
            : null
        )
      : null;

  const canSave =
    !locked &&
    !(stranded && state.votingChoice !== v?.mode) &&
    (state.votingChoice !== "shared" || (chosenNet && chosenNet.available));

  const keys = v?.keys || {};
  const fundNet = networks.find((n) => n.id === v?.network);
  const fundPanel =
    v?.mode === "shared" && (keys.nodeAddress || keys.operatorAddress)
      ? h(
          "div",
          { class: "notice", role: "status", id: "setup-voting-fund" },
          h("p", {}, h("strong", { text: "Fund this server's two accounts. " }), "They pay Ethereum gas; voters never pay. The private keys were generated on this server and are never shown here."),
          h(
            "dl",
            { class: "status-dl" },
            ...row(h, "Node account (publishes and finalizes votes)", explorerLink(h, fundNet, keys.nodeAddress)),
            ...row(h, "L2 operator account (submits vote batches)", explorerLink(h, fundNet, keys.operatorAddress))
          ),
          fundNet?.faucet ? h("p", {}, "Test ETH for this network is free: ", h("a", { href: fundNet.faucet, target: "_blank", rel: "noopener noreferrer", text: "faucet" }), ".") : null,
          fundNet?.joinPolicy === "governor-approval" ? approvalPanel(ctx) : null
        )
      : null;

  return h(
    "section",
    { class: `panel setup-step${done ? " is-done" : ""}`, "aria-labelledby": "setup-rollup-h" },
    head,
    h(
      "p",
      {},
      "Polls are always counted on this server. Civic votes, the strongest privacy this system offers, are counted on Ethereum: only the final total is ever decrypted, and Ethereum checks it. Choose where. You can change this later, until the first civic vote is published."
    ),
    state.rollupError ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: state.rollupError })) : null,
    !v && !r
      ? h("p", { class: "muted", text: "Loading…" })
      : h(
          "div",
          { class: "stack" },
          v && !v.available
            ? h("div", { class: "notice", role: "status" }, h("p", { text: "This deployment has no shared settings volume, so the choice below cannot be saved from here. Use docker-compose.coolify.yml, or set the rollup variables in the environment (./setup.sh)." }))
            : null,
          locked
            ? h("div", { class: "notice", role: "status", id: "setup-voting-locked" }, h("p", {}, "Fixed by environment variables: ", h("code", { text: v.lockedByEnvironment.join(", ") }), ". Remove them in your hosting settings to choose here instead."))
            : null,
          stranded
            ? h("div", { class: "notice notice-warn", role: "status" }, h("p", { text: `Civic votes are already on the current chain (${v.published.map((e) => e.title).join(", ")}), so the choice is locked to keep them countable.` }))
            : null,
          v?.available
            ? h(
                "form",
                { class: "stack", onSubmit: save, id: "setup-voting-form" },
                h("fieldset", { class: "choice-list" }, h("legend", { class: "field-label", text: "Where civic votes are counted" }), choice("polls"), choice("local-test"), choice("shared")),
                sharedFields,
                h(
                  "div",
                  { class: "actions" },
                  h("button", { class: "btn", type: "submit", disabled: state.busy || !canSave, text: state.busy ? "Saving…" : "Save and apply" })
                )
              )
            : null,
          fundPanel,
          r
            ? h(
                "details",
                { class: "setup-connection", open: Boolean(r.problems?.length && mode && mode !== "polls") },
                h("summary", { text: "Connection check" }),
                h(
                  "dl",
                  { class: "status-dl", id: "setup-rollup-status" },
                  ...row(h, "Rollup contract", r.address ? h("code", { text: r.address }) : null),
                  ...row(h, "Ethereum chain id", r.chainId != null ? String(r.chainId) : null),
                  ...row(h, "Jurisdiction id", r.jurisdictionId ? h("code", { text: r.jurisdictionId }) : null),
                  ...row(h, "Node account", r.nodeAccount ? h("code", { text: r.nodeAccount }) : null),
                  ...row(h, "L2 operator", r.l2 ? r.l2.status : r.l2Reachable == null ? null : r.l2Reachable ? "ok" : "not reachable")
                ),
                mode === "polls"
                  ? h("p", { class: "field-hint", text: "Polls only: civic votes need no Ethereum connection. Token polls read Ethereum mainnet through the RPC address in step 7." })
                  : r.problems?.length
                    ? h("div", { class: "notice notice-warn", role: "status" }, h("p", { text: "Not connected yet:" }), h("ul", {}, ...r.problems.map((p) => h("li", { text: p }))))
                    : null,
                fundingNotice(h, r.funding),
                h("div", { class: "actions" }, h("button", { class: "btn btn-secondary", type: "button", disabled: state.rollupBusy, onClick: load, text: state.rollupBusy ? "Checking…" : "Check again" }))
              )
            : null
        )
  );
}

/** Load a step's GET endpoint once into state[key]. */
function loadOnce(ctx, key, url) {
  const { state, paint, isSuper } = ctx;
  if (!isSuper() || state[key] !== undefined || state[`${key}Busy`]) return;
  state[key] = null;
  state[`${key}Busy`] = true;
  queueMicrotask(async () => {
    try {
      const res = await fetch(url, { headers: { accept: "application/json" }, credentials: "same-origin", cache: "no-store" });
      state[key] = res.ok ? await res.json() : { loadError: `HTTP ${res.status}` };
    } catch (err) {
      state[key] = { loadError: err?.message || "Could not reach the setup API." };
    } finally {
      state[`${key}Busy`] = false;
      paint();
    }
  });
}

/** After saving a node-only setting: wait for the restart, then reload the step. */
async function afterSave(ctx, saved, key, what) {
  const { state, paint } = ctx;
  if (saved.restarting) {
    state.info = `${what} saved. The site is restarting to apply it; this page reconnects by itself in about 20 seconds.`;
    paint();
    const back = await waitForRestart();
    state.info = back ? `${what} saved and applied.` : `${what} saved, but the site has not come back yet. Reload this page in a minute.`;
  } else {
    state.info = `${what} saved. Restart the app to apply it.`;
  }
  state[key] = undefined;
}

function field(h, { id, label, hint, value, onInput, type = "text", placeholder = "", disabled = false, inputmode, autocomplete = "off" }) {
  return h(
    "label",
    { class: "field", for: id },
    h("span", { class: "field-label", text: label }),
    h("input", { id, type, value: value ?? "", placeholder, disabled, autocomplete, spellcheck: "false", ...(inputmode ? { inputmode } : {}), onInput: (e) => onInput(e.target.value) }),
    hint ? h("span", { class: "field-hint", text: hint }) : null
  );
}

function lockedNotice(h, view, what) {
  if (!view) return null;
  if (!view.available) {
    return h("div", { class: "notice", role: "status" }, h("p", { text: `This deployment has no shared settings volume, so ${what} cannot be saved from here. Use docker-compose.coolify.yml, or set the variables in the environment (docs/self-hosting/configuration.md).` }));
  }
  if (view.lockedByEnvironment?.length) {
    return h("div", { class: "notice", role: "status" }, h("p", {}, "Fixed by environment variables: ", h("code", { text: view.lockedByEnvironment.join(", ") }), ". Remove them in your hosting settings to choose here instead."));
  }
  return null;
}

function formatUnits(raw, decimals) {
  try {
    const v = BigInt(raw || 0);
    const d = 10n ** BigInt(decimals || 0);
    return `${(v / d).toLocaleString("en")}`;
  } catch {
    return String(raw);
  }
}

/** Step 7: token polls on one ERC-20 (docs/POLLS.md). */
function pollsStep(ctx) {
  const { h, state, isSuper, run, api, paint, stepBadge } = ctx;
  loadOnce(ctx, "pollsSetup", "/api/setup/polls");
  const v = state.pollsSetup;
  const done = Boolean(v?.active?.pollsReady || v?.saved);
  const head = h("h2", { id: "setup-polls-h" }, stepBadge(7, done), " Token polls (ERC-20)");
  if (!isSuper()) {
    return h("section", { class: "panel setup-step", "aria-labelledby": "setup-polls-h" }, head, h("p", { class: "field-hint", text: "Create the super admin first." }));
  }
  if (v && !v.loadError && !state.pollsForm) {
    const saved = v.saved || {};
    state.pollsForm = {
      enabled: saved.enabled ?? Boolean(v.active?.pollsEnabled),
      tokenAddress: saved.tokenAddress || v.active?.token || "",
      rpc1: "",
      rpc2: "",
      startBlock: saved.startBlock && saved.startBlock !== "0" ? String(saved.startBlock) : "",
    };
  }
  const f = state.pollsForm || {};
  const locked = Boolean(v && (!v.available || v.lockedByEnvironment?.length));
  const body = () => ({ enabled: f.enabled, tokenAddress: f.tokenAddress, rpc1: f.rpc1, rpc2: f.rpc2, startBlock: f.startBlock });
  const inline = async (key, fn) => {
    state[`${key}Error`] = "";
    state[`${key}Busy`] = true;
    paint();
    try {
      await fn();
    } catch (err) {
      state[`${key}Error`] = err?.message || "That did not work.";
    } finally {
      state[`${key}Busy`] = false;
      paint();
    }
  };
  const check = () =>
    inline("pollsCheck", async () => {
      state.pollsCheck = null;
      state.pollsCheck = await api("/api/setup/polls/check", { method: "POST", body: body() });
    });
  const findStart = () =>
    inline("pollsStart", async () => {
      const r = await api("/api/setup/polls/start-block", { method: "POST", body: body() });
      f.startBlock = String(r.startBlock);
    });
  const save = (event) => {
    event.preventDefault();
    run(async () => {
      const saved = await api("/api/setup/polls", { method: "PUT", body: body() });
      state.pollsForm = null;
      await afterSave(ctx, saved, "pollsSetup", saved.saved.enabled ? "Token polls" : "Token polls (off)");
    });
  };
  const c = state.pollsCheck;
  const ok = (good, text) => h("li", {}, h("span", { "aria-hidden": "true", text: good ? "✓ " : "⚠ " }), text);
  const report = c
    ? h(
        "div",
        { class: `notice ${c.warnings?.length ? "notice-warn" : "notice-ok"}`, role: "status", id: "setup-polls-report" },
        h(
          "ul",
          {},
          ok(true, `The RPC is on ${c.chainId === 1 ? "Ethereum mainnet" : `chain ${c.chainId}`} (block ${c.latestBlock})${c.secondRpc ? "; both RPC addresses agree" : ""}.`),
          ok(true, `Token: ${c.token.symbol || "(no symbol)"}, ${c.token.decimals} decimals, total supply ${formatUnits(c.token.totalSupply, c.token.decimals)}.`),
          ok(c.votes.supported, c.votes.supported ? "Delegated-vote polls (erc20_votes) are possible: the token has block-number checkpoints." : "Only \"balance held\" polls: no block-number vote checkpoints."),
          ok(c.archive.ok, c.archive.ok ? `The RPC still serves old state (read block ${c.archive.block}): it is an archive node.` : "The RPC does not serve old state.")
        ),
        c.warnings?.length ? h("ul", {}, ...c.warnings.map((w) => h("li", { text: w }))) : null
      )
    : null;
  const savedRpc = v?.saved?.rpc1;
  const fields = f.enabled
    ? h(
        "div",
        { class: "stack", id: "setup-polls-fields" },
        field(h, {
          id: "setup-polls-token",
          label: "Token contract address",
          hint: "The one ERC-20 on Ethereum mainnet that every poll on this site weighs votes by. Copy it from the token's page on etherscan.io.",
          value: f.tokenAddress,
          placeholder: "0x…",
          disabled: locked,
          onInput: (x) => (f.tokenAddress = x.trim()),
        }),
        field(h, {
          id: "setup-polls-rpc1",
          label: "Ethereum mainnet RPC address",
          hint: `How this server reads token balances. It must be an archive node (most providers offer one; ask for "archive" access): polls are counted at a past block, and anyone can audit them later.${savedRpc ? ` Saved: ${savedRpc}. Leave empty to keep it.` : ""}`,
          value: f.rpc1,
          type: "url",
          inputmode: "url",
          placeholder: savedRpc ? "(saved, leave empty to keep)" : "https://…",
          disabled: locked,
          onInput: (x) => (f.rpc1 = x),
        }),
        field(h, {
          id: "setup-polls-rpc2",
          label: "Second RPC address (optional)",
          hint: `From a different provider. When set, every read is made from both and must agree, so one bad provider cannot change a result.${v?.saved?.rpc2 ? ` Saved: ${v.saved.rpc2}. Type - to remove it.` : ""}`,
          value: f.rpc2,
          type: "url",
          inputmode: "url",
          placeholder: v?.saved?.rpc2 ? "(saved, leave empty to keep)" : "https://… (optional)",
          disabled: locked,
          onInput: (x) => (f.rpc2 = x),
        }),
        h(
          "div",
          { class: "stack" },
          field(h, {
            id: "setup-polls-start",
            label: "Start block",
            hint: "The Ethereum block the token was created in. Delegated-vote polls read the token's history from here. \"Find it for me\" looks it up; or copy it from etherscan.io (\"Contract Creation\").",
            value: f.startBlock,
            inputmode: "numeric",
            placeholder: "for example 12345678",
            disabled: locked,
            onInput: (x) => (f.startBlock = x.trim()),
          }),
          h(
            "div",
            { class: "actions" },
            h("button", { class: "btn btn-secondary", type: "button", id: "setup-polls-find-start", disabled: locked || state.pollsStartBusy || !f.tokenAddress, onClick: findStart, text: state.pollsStartBusy ? "Searching…" : "Find it for me" }),
            h("button", { class: "btn btn-secondary", type: "button", id: "setup-polls-check", disabled: locked || state.pollsCheckBusy || !f.tokenAddress, onClick: check, text: state.pollsCheckBusy ? "Checking…" : "Check token and RPC" })
          ),
          state.pollsStartError ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: state.pollsStartError })) : null,
          state.pollsCheckError ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: state.pollsCheckError })) : null,
          report
        )
      )
    : null;
  return h(
    "section",
    { class: `panel setup-step${done ? " is-done" : ""}`, "aria-labelledby": "setup-polls-h" },
    head,
    h(
      "p",
      {},
      "Token polls let holders of one ERC-20 token vote, weighted by what they hold. The votes are counted on this server, but token balances are read from Ethereum mainnet, so this needs an Ethereum RPC address. This server only reads; it never sends a transaction or moves tokens."
    ),
    !v ? h("p", { class: "muted", text: "Loading…" }) : v.loadError ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: v.loadError })) : null,
    lockedNotice(h, v, "token poll settings"),
    v && !v.loadError
      ? h(
          "form",
          { class: "stack", onSubmit: save, id: "setup-polls-form" },
          h(
            "fieldset",
            { class: "choice-list" },
            h("legend", { class: "field-label", text: "Token polls on this site" }),
            ...[
              [false, "No token polls", "Organisations, surveys and civic votes only."],
              [true, "Yes, polls weighted by one ERC-20 token", "For a DAO or token community. Needs the token address and an Ethereum mainnet RPC."],
            ].map(([value, title, hint]) =>
              h(
                "label",
                { class: `choice choice-card${f.enabled === value ? " is-selected" : ""}`, for: `setup-polls-${value ? "on" : "off"}` },
                h("input", {
                  id: `setup-polls-${value ? "on" : "off"}`,
                  type: "radio",
                  name: "pollsEnabled",
                  checked: f.enabled === value,
                  disabled: locked || state.busy,
                  onChange: () => {
                    f.enabled = value;
                    paint();
                  },
                }),
                h("span", {}, h("strong", { text: title }), h("span", { class: "field-hint", text: hint }))
              )
            )
          ),
          fields,
          h("div", { class: "actions" }, h("button", { class: "btn", type: "submit", disabled: locked || state.busy, text: state.busy ? "Saving…" : "Save and apply" }))
        )
      : null
  );
}

/** Step 8: how this site sends email (sign-in codes, receipts, notices). */
function mailStep(ctx) {
  const { h, state, isSuper, run, api, paint, stepBadge } = ctx;
  loadOnce(ctx, "mailSetup", "/api/setup/mail");
  const v = state.mailSetup;
  const done = Boolean(v?.active || v?.saved);
  const head = h("h2", { id: "setup-mail-h" }, stepBadge(8, done), " Email");
  if (!isSuper()) {
    return h("section", { class: "panel setup-step", "aria-labelledby": "setup-mail-h" }, head, h("p", { class: "field-hint", text: "Create the super admin first." }));
  }
  if (v && !v.loadError && !state.mailForm) {
    const saved = v.saved || {};
    state.mailForm = {
      transport: saved.transport || "none",
      from: saved.from || "",
      ses: { region: saved.ses?.region || "", accessKeyId: saved.ses?.accessKeyId || "", secretAccessKey: "" },
      smtp: { host: saved.smtp?.host || "", port: String(saved.smtp?.port || 587), user: saved.smtp?.user || "", password: "" },
      to: v.superAdminEmail || "",
    };
  }
  const f = state.mailForm || { ses: {}, smtp: {} };
  const locked = Boolean(v && (!v.available || v.lockedByEnvironment?.length));
  const body = () => ({ transport: f.transport, from: f.from, ses: f.ses, smtp: { ...f.smtp, port: Number(f.smtp.port) || 587 } });
  const test = async () => {
    state.mailTestError = "";
    state.mailTestOk = "";
    state.mailTestBusy = true;
    paint();
    try {
      const r = await api("/api/setup/mail/test", { method: "POST", body: { ...body(), to: f.to } });
      state.mailTestOk = `Sent to ${r.to}. Check that inbox (and its spam folder).`;
    } catch (err) {
      state.mailTestError = err?.message || "The test email could not be sent.";
    } finally {
      state.mailTestBusy = false;
      paint();
    }
  };
  const save = (event) => {
    event.preventDefault();
    run(async () => {
      const saved = await api("/api/setup/mail", { method: "PUT", body: body() });
      state.mailForm = null;
      await afterSave(ctx, saved, "mailSetup", "Email settings");
    });
  };
  const choice = (id, title, hint) =>
    h(
      "label",
      { class: `choice choice-card${f.transport === id ? " is-selected" : ""}`, for: `setup-mail-${id}` },
      h("input", {
        id: `setup-mail-${id}`,
        type: "radio",
        name: "mailTransport",
        checked: f.transport === id,
        disabled: locked || state.busy,
        onChange: () => {
          f.transport = id;
          paint();
        },
      }),
      h("span", {}, h("strong", { text: title }), h("span", { class: "field-hint", text: hint }))
    );
  const savedSecret = v?.saved?.ses?.secretSet;
  const savedPassword = v?.saved?.smtp?.passwordSet;
  const details =
    f.transport === "ses"
      ? h(
          "div",
          { class: "stack", id: "setup-mail-ses" },
          field(h, { id: "setup-mail-region", label: "AWS region", hint: "Where your SES account is, for example eu-west-1.", value: f.ses.region, disabled: locked, onInput: (x) => (f.ses.region = x.trim()) }),
          field(h, { id: "setup-mail-key-id", label: "AWS access key id", hint: "An IAM user allowed to send with SES only. Leave both key fields empty if this server already has an AWS role.", value: f.ses.accessKeyId, disabled: locked, onInput: (x) => (f.ses.accessKeyId = x.trim()) }),
          field(h, { id: "setup-mail-key-secret", label: "AWS secret access key", type: "password", autocomplete: "new-password", hint: savedSecret ? "Saved on this server and never shown. Leave empty to keep it." : "Stored only on this server, never shown again.", placeholder: savedSecret ? "(saved)" : "", value: f.ses.secretAccessKey, disabled: locked, onInput: (x) => (f.ses.secretAccessKey = x) })
        )
      : f.transport === "smtp"
        ? h(
            "div",
            { class: "stack", id: "setup-mail-smtp" },
            field(h, { id: "setup-mail-host", label: "SMTP server", hint: "From your email provider, for example smtp.example.org.", value: f.smtp.host, disabled: locked, onInput: (x) => (f.smtp.host = x.trim()) }),
            field(h, { id: "setup-mail-port", label: "Port", hint: "587 (STARTTLS) or 465 (TLS). The password is never sent unencrypted.", value: f.smtp.port, inputmode: "numeric", disabled: locked, onInput: (x) => (f.smtp.port = x.trim()) }),
            field(h, { id: "setup-mail-user", label: "User name", value: f.smtp.user, disabled: locked, onInput: (x) => (f.smtp.user = x.trim()) }),
            field(h, { id: "setup-mail-password", label: "Password", type: "password", autocomplete: "new-password", hint: savedPassword ? "Saved on this server and never shown. Leave empty to keep it." : "Stored only on this server, never shown again.", placeholder: savedPassword ? "(saved)" : "", value: f.smtp.password, disabled: locked, onInput: (x) => (f.smtp.password = x) })
          )
        : null;
  return h(
    "section",
    { class: `panel setup-step${done ? " is-done" : ""}`, "aria-labelledby": "setup-mail-h" },
    head,
    h("p", { text: "This site emails sign-in codes, vote receipts and notices. Without email, people can still sign in with passkeys, but nobody can get a code or a receipt by email. Once email works, every sign-in also asks for a code sent by email, so make sure your own account has an email address." }),
    !v ? h("p", { class: "muted", text: "Loading…" }) : v.loadError ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: v.loadError })) : null,
    v?.active ? h("p", { class: "field-hint", text: `Email is working now through ${v.active === "ses" ? "Amazon SES" : "SMTP"}.` }) : null,
    lockedNotice(h, v, "email settings"),
    v && !v.loadError
      ? h(
          "form",
          { class: "stack", onSubmit: save, id: "setup-mail-form" },
          h(
            "fieldset",
            { class: "choice-list" },
            h("legend", { class: "field-label", text: "How email is sent" }),
            choice("smtp", "An SMTP server", "Your organisation's email provider, or a sending service such as Postmark, Mailgun or Brevo."),
            choice("ses", "Amazon SES", "Amazon's email service. Needs an AWS account with SES set up for your domain."),
            choice("none", "No email for now", "Passkeys only. You can come back to this page later.")
          ),
          f.transport !== "none"
            ? field(h, { id: "setup-mail-from", label: "Send from", hint: "The sender address people see, on a domain your provider lets you send from.", value: f.from, type: "email", placeholder: "no-reply@vote.example.org", disabled: locked, onInput: (x) => (f.from = x.trim()) })
            : null,
          details,
          f.transport !== "none"
            ? h(
                "div",
                { class: "stack" },
                field(h, { id: "setup-mail-to", label: "Send a test email to", value: f.to, type: "email", disabled: locked, onInput: (x) => (f.to = x.trim()) }),
                h("div", { class: "actions" }, h("button", { class: "btn btn-secondary", type: "button", id: "setup-mail-test", disabled: locked || state.mailTestBusy || !f.to, onClick: test, text: state.mailTestBusy ? "Sending…" : "Send test email" })),
                state.mailTestOk ? h("div", { class: "notice notice-ok", role: "status" }, h("p", { text: state.mailTestOk })) : null,
                state.mailTestError ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: state.mailTestError })) : null
              )
            : null,
          h("div", { class: "actions" }, h("button", { class: "btn", type: "submit", disabled: locked || state.busy, text: state.busy ? "Saving…" : "Save and apply" }))
        )
      : null
  );
}

export const siteSetupSteps = [siteStep, rollupStep, pollsStep, mailStep];
