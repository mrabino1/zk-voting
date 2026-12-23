/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Steps of the first-run setup (setup.js); what stays changeable is in Site admin as well.
 *   Your site: name, contact, logo, main colour and first language; folded away, the host name,
 *      public URL and database it runs with, and where each came from (the hosting platform,
 *      e.g. Coolify's domain, or an environment variable).
 *   Civic votes: setup-voting.js.
 *   Token polls (ERC-20): GET/PUT /api/setup/polls, live checks and a
 *      "find the start block" lookup (src/pollsSetup.mjs).
 *   Email: GET/PUT /api/setup/mail and a test email (src/mailSetup.mjs).
 * Secrets (setup token, database URL, private keys, L2_BALLOT_TOKEN) never reach
 * this page. Generated keys stay on the server; only their public addresses show.
 */

import { votingStep, waitForRestart } from "./setup-voting.js";
import { uploadPicture } from "./site-files.js";

const RERUN = "./setup.sh";

function row(h, label, value) {
  return [h("dt", { text: label }), h("dd", {}, value == null || value === "" ? h("span", { class: "muted", text: "not set" }) : value)];
}

/** Uploads for this step go where Site admin's do, which wants a token with every change. */
async function siteAdminCall(method, url, body, headers = {}) {
  const me = await (await fetch("/api/site-admin/me", { credentials: "same-origin" })).json();
  const res = await fetch(url, { method, body, credentials: "same-origin", headers: { ...headers, "x-csrf-token": me.csrfToken || "" } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function siteStep(ctx) {
  const { h, state, isSuper, run, api, paint, goTo, stepBadge } = ctx;
  const s = state.status;
  const site = s?.site;
  const locked = !isSuper() || s?.setupComplete;
  const head = h("h2", { id: "setup-site-h" }, stepBadge(Boolean(site?.productNameSaved || s?.setupComplete)), " Your site");
  if (!site || locked) {
    return h("section", { class: "panel setup-step", "aria-labelledby": "setup-site-h" }, head, h("p", { class: "field-hint", text: s?.setupComplete ? "Setup is finished. All of this is in Site admin now." : "Create the super admin first." }));
  }
  const f = (state.siteForm ??= {
    name: site.productNameSaved ? site.productName : "",
    contact: site.identity?.contactEmail || "",
    colour: site.colour || "",
    language: site.language?.value || "en",
    logoUrl: site.logoUrl,
  });
  const save = (event) => {
    event.preventDefault();
    run(async () => {
      const body = { productName: f.name, contactEmail: f.contact, colour: f.colour };
      if (f.logo !== undefined) body.logo = f.logo;
      if (site.language && !site.language.fixed) body.language = f.language;
      await api("/api/setup/site", { method: "PUT", body });
      goTo("mail");
      // The new name, logo and colour are on the page from here on.
      location.reload();
    });
  };
  const logo = h("input", {
    id: "setup-logo",
    type: "file",
    accept: "image/*",
    disabled: state.busy,
    onChange: (event) => {
      const [file] = event.target.files;
      if (!file) return;
      run(async () => {
        const up = await uploadPicture({ call: siteAdminCall }, file, { max: 512 });
        Object.assign(f, { logo: up.sha, logoUrl: up.url });
      });
    },
  });
  const pick = h("input", { type: "color", "aria-label": "Pick the main colour", value: f.colour || "#6034fd", onInput: (e) => (text.value = f.colour = e.target.value) });
  const text = h("input", { id: "setup-colour", type: "text", value: f.colour, placeholder: "as it is", maxlength: "7", onInput: (e) => ((f.colour = e.target.value.trim()), /^#[0-9a-f]{6}$/i.test(f.colour) && (pick.value = f.colour)) });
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
    h(
      "form",
      { class: "stack", onSubmit: save, id: "setup-site-form" },
      field(h, { id: "setup-product-name", label: "Name of your site", hint: `On top of every page, in emails and on receipts. Empty: ${site.productNameDefault}.`, value: f.name, placeholder: "Springfield votes", onInput: (v) => (f.name = v) }),
      field(h, { id: "setup-contact", label: "Email address for questions", type: "email", hint: "At the bottom of every page, so that people know whom to ask. Empty: none.", value: f.contact, placeholder: "clerk@example.org", onInput: (v) => (f.contact = v) }),
      h(
        "div",
        { class: "field" },
        h("label", { class: "field-label", for: "setup-logo", text: "Logo" }),
        f.logoUrl
          ? h("div", { class: "actions" }, h("img", { src: f.logoUrl, alt: "Your logo", class: "setup-logo-now" }), h("button", { type: "button", class: "btn btn-secondary btn-inline", text: "Remove", onClick: () => (Object.assign(f, { logo: "", logoUrl: null }), paint()) }))
          : null,
        logo,
        h("span", { class: "field-hint", text: "SVG, PNG or JPEG. It is shown small, next to the name." })
      ),
      h("div", { class: "field" }, h("label", { class: "field-label", for: "setup-colour", text: "Main colour" }), h("div", { class: "actions setup-colour" }, pick, text), h("span", { class: "field-hint", text: "For buttons and links. The rest is matched to it so that everything stays readable. Site admin has every colour, fonts, and your own CSS." })),
      site.language
        ? h(
            "div",
            { class: "field" },
            h("label", { class: "field-label", for: "setup-language", text: "First language" }),
            h("select", { id: "setup-language", disabled: site.language.fixed, onChange: (e) => (f.language = e.target.value) }, ...site.language.options.map(([code, name]) => h("option", { value: code, selected: code === f.language, text: name }))),
            h("span", { class: "field-hint", text: "What visitors see first. They can choose another." })
          )
        : null,
      h("div", { class: "actions" }, h("button", { class: "btn", type: "submit", disabled: state.busy, text: state.busy ? "Saving\u2026" : "Save and go on" }))
    ),
    h(
      "details",
      { class: "setup-advanced" },
      h("summary", { text: "How people reach this site" }),
      h("p", {}, addressHelp(h, site)),
      h(
        "dl",
        { class: "status-dl", id: "setup-site-env" },
        ...row(h, "Public hostname", site.voteFqdn ? [h("code", { text: site.voteFqdn }), sourceTag(h, site.sources?.voteFqdn)] : null),
        ...row(h, "Public URL", site.publicOrigin ? h("code", { text: site.publicOrigin }) : null),
        ...row(h, "Passkeys belong to", site.rpId ? h("code", { text: site.rpId }) : null),
        ...row(h, "Behind a proxy", site.trustProxy ? [`yes (TRUST_PROXY=${site.trustProxy})`, sourceTag(h, site.sources?.trustProxy)] : "no"),
        ...row(h, "Database", site.database === "postgres" ? "Postgres (connection not shown)" : "JSON files in the data volume"),
        ...row(h, "Setup token", site.setupTokenSet ? "set (not shown)" : "not set")
      )
    )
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
  return ["To give this site another address, run ", h("code", { text: RERUN }), " again on the server. In Coolify: the domain of the node service. Everybody who has registered by then has to do it again, because passkeys belong to the address."];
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

/** token polls on one ERC-20 (docs/POLLS.md). */
function pollsStep(ctx) {
  const { h, state, isSuper, run, api, paint, stepBadge } = ctx;
  loadOnce(ctx, "pollsSetup", "/api/setup/polls");
  const v = state.pollsSetup;
  const done = Boolean(v?.active?.pollsReady || v?.saved);
  const head = h("h2", { id: "setup-polls-h" }, stepBadge(done), " Token polls (ERC-20)");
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

/** How this site sends email (sign-in codes, receipts, notices). */
function mailStep(ctx) {
  const { h, state, isSuper, run, api, paint, stepBadge } = ctx;
  loadOnce(ctx, "mailSetup", "/api/setup/mail");
  const v = state.mailSetup;
  const done = Boolean(v?.active || v?.saved);
  const head = h("h2", { id: "setup-mail-h" }, stepBadge(done), " Email");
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

/** Also pages of Site admin (site-admin.js). */
export const siteSetupSteps = { site: siteStep, mail: mailStep, votes: votingStep, tokens: pollsStep };
export { identityForm };
