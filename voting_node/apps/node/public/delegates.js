/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * Delegate directory for the host ERC-20 (/delegates, /delegates/:address).
 * Profiles are signed EIP-712 messages. Delegating is either a free signature
 * (delegateBySig, queued here and submitted by anyone who pays the gas) or the
 * holder's own delegate() transaction. The Node never sends a transaction.
 * Statements are rendered with markdown-lite (DOM nodes only, never innerHTML).
 */

import { contestFacts, contestPanel } from "./contests.js";
import { t } from "./i18n.js";
import { renderMarkdown } from "./markdown-lite.js";
import {
  connectWithPicker,
  ensurePollChain,
  sendDelegateTo,
  signGaslessDelegation,
  submitQueuedDelegation,
} from "./poll-voter-tools.js";
import { formatUnitsPlain, isAddressLike, isHexSignature, typedDataJson, walletTypedData } from "./poll-wallet.js";

const NAME_MAX = 80;
const STATEMENT_MAX = 8000;
const LINKS_MAX = 5;

function errorNote(h, err) {
  return h("p", { class: "notice notice-error", role: "alert", text: err?.message || String(err) });
}

function shortAddr(addr) {
  const text = String(addr || "");
  return text.length > 12 ? `${text.slice(0, 6)}…${text.slice(-4)}` : text;
}

function isOwner(me) {
  const role = me?.user?.role || me?.role;
  return role === "platform_super_admin";
}

/** The token this page acts on comes from the Node's public config, not from a queue entry. */
function hostToken(ctx) {
  const vt = ctx.hostConfig?.votingToken || {};
  return { token: vt.address || "", chainId: Number(vt.chainId || 1) };
}

function powerText(raw, meta) {
  if (raw == null) return "—";
  if (meta?.decimals == null) return String(raw);
  const shown = formatUnitsPlain(raw, meta.decimals);
  return meta.symbol ? `${shown} ${meta.symbol}` : shown;
}

const STATUS_KEY = {
  pending: "delegates.statusPending",
  done: "delegates.statusDone",
  stale: "delegates.statusStale",
  expired: "delegates.statusExpired",
  superseded: "delegates.statusSuperseded",
};

function page(h, children) {
  return h("div", { class: "poll-page contest-page delegates-page" }, ...children);
}

/** Connected wallet shared by every button on the page. */
function walletBar(h, session, onConnected) {
  const picker = h("div");
  const line = h("p", { class: "field-hint", "data-testid": "delegates-connected" });
  const button = h("button", {
    type: "button",
    class: "btn btn-secondary",
    "data-testid": "delegates-connect",
    text: t("delegates.connect"),
    onClick: async () => {
      try {
        await connectWithPicker(h, picker, session);
        line.textContent = t("delegates.connected", { address: session.address });
        onConnected?.();
      } catch (err) {
        line.replaceChildren(errorNote(h, err));
      }
    },
  });
  return {
    el: h("div", { class: "delegates-wallet" }, h("p", {}, button), picker, line),
    async ensure() {
      if (session.address) return session.address;
      await connectWithPicker(h, picker, session);
      line.textContent = t("delegates.connected", { address: session.address });
      onConnected?.();
      return session.address;
    },
  };
}

/* ---------- queue of signed delegations ---------- */

function queueList(h, ctx, rows, { session, wallet, onChange }) {
  const pending = rows.filter((row) => row.status === "pending");
  const done = rows.filter((row) => row.status !== "pending");
  const { token, chainId } = hostToken(ctx);
  const row = (entry) => {
    const status = h("div");
    return h(
      "li",
      { class: "delegates-queue-row", "data-testid": "delegates-queue-row" },
      contestFacts(h, [
        { label: t("delegates.holder"), value: entry.holder },
        { label: t("delegates.address"), value: entry.delegatee },
        { label: t("delegates.expires"), value: ctx.formatTime(entry.expiry) },
        { label: t("delegates.status"), value: t(STATUS_KEY[entry.status] || "delegates.statusPending") },
      ]),
      entry.status === "pending"
        ? h("button", {
            type: "button",
            class: "btn btn-secondary",
            "data-testid": "delegates-submit",
            text: t("delegates.submit"),
            onClick: async () => {
              try {
                await wallet.ensure();
                const hash = await submitQueuedDelegation(h, session, { chainId, token, entry }, status);
                status.replaceChildren(h("p", { role: "status", text: t("delegates.txDone", { hash }) }));
                onChange?.();
              } catch (err) {
                status.replaceChildren(errorNote(h, err));
              }
            },
          })
        : null,
      status
    );
  };
  return h(
    "div",
    { class: "delegates-queue", "data-testid": "delegates-queue" },
    h("h3", { text: t("delegates.queueTitle", { n: String(pending.length), count: pending.length }) }),
    h("p", { class: "field-hint", text: t("delegates.queueLede") }),
    pending.length ? h("ul", { class: "delegates-queue-list" }, ...pending.map(row)) : h("p", { text: t("delegates.queueEmpty") }),
    done.length
      ? h(
          "details",
          {},
          h("summary", { text: t("delegates.queueHistory", { n: String(done.length) }) }),
          h("ul", { class: "delegates-queue-list" }, ...done.map(row))
        )
      : null
  );
}

/* ---------- directory ---------- */

export async function renderDelegatesIndex(main, ctx) {
  const { h } = ctx;
  ctx.setTitle(t("delegates.title"));
  const [list, queue] = await Promise.all([
    ctx.api("/api/delegates"),
    ctx.api("/api/delegates/delegations?status=pending").catch(() => ({ delegations: [] })),
  ]);
  const session = {};
  // The link to "my delegate page" appears once a wallet is connected.
  const become = h("p");
  const wallet = walletBar(h, session, () => {
    become.replaceChildren(
      h("a", {
        class: "btn",
        href: `/delegates/${encodeURIComponent(session.address)}#profile`,
        "data-nav": "",
        "data-testid": "delegates-become",
        text: t("delegates.becomeOpen"),
      })
    );
  });
  const cards = (list.delegates || []).map((d) =>
    h(
      "article",
      { class: "contest-card", role: "listitem", "data-testid": "delegate-card" },
      h("h2", {}, h("a", { href: `/delegates/${encodeURIComponent(d.address)}`, "data-nav": "", text: d.name || shortAddr(d.address) })),
      h("p", { class: "contest-id", text: d.address }),
      contestFacts(h, [
        { label: t("delegates.power"), value: powerText(d.votingPower, list) },
        d.delegators != null ? { label: t("delegates.delegators"), value: String(d.delegators) } : null,
        d.pendingDelegations ? { label: t("delegates.pending"), value: String(d.pendingDelegations) } : null,
      ])
    )
  );
  main.replaceChildren(
    page(h, [
      h(
        "header",
        { class: "page-head" },
        h("h1", { text: t("delegates.title") }),
        h("p", { class: "lede", text: t("delegates.lede") }),
        list.block ? h("p", { class: "field-hint", text: t("delegates.atBlock", { block: String(list.block.number) }) }) : null
      ),
      cards.length
        ? h("div", { class: "contest-grid", role: "list", "data-testid": "delegates-list" }, ...cards)
        : h("p", { "data-testid": "delegates-empty", text: t("delegates.empty") }),
      contestPanel(h, t("delegates.becomeTitle"), h("p", { text: t("delegates.becomeLede") }), wallet.el, become),
      contestPanel(
        h,
        t("delegates.waitingAll"),
        queueList(h, ctx, queue.delegations || [], { session, wallet, onChange: () => renderDelegatesIndex(main, ctx) })
      ),
    ])
  );
}

/* ---------- one delegate ---------- */

function profileView(h, data) {
  const p = data.profile;
  if (!p) return h("p", { "data-testid": "delegate-no-profile", text: t("delegates.noProfile") });
  if (p.hidden && !p.name) {
    return h("p", { class: "notice notice-error", "data-testid": "delegate-hidden", text: t("delegates.hiddenNotice", { reason: p.hidden.reason }) });
  }
  if (p.withdrawn) return h("p", { class: "notice", "data-testid": "delegate-withdrawn", text: t("delegates.withdrawn") });
  return h(
    "div",
    { class: "delegate-profile", "data-testid": "delegate-profile" },
    p.hidden ? h("p", { class: "notice notice-error", text: t("delegates.hiddenNotice", { reason: p.hidden.reason }) }) : null,
    p.statement ? h("div", { class: "delegate-statement", "data-testid": "delegate-statement" }, renderMarkdown(h, p.statement)) : null,
    p.links?.length
      ? h(
          "ul",
          { class: "delegate-links" },
          ...p.links.map((href) => h("li", {}, h("a", { href, rel: "nofollow noopener noreferrer ugc", text: href })))
        )
      : null,
    contestFacts(h, [
      { label: t("delegates.revision"), value: String(p.revision) },
      { label: t("delegates.signedAt"), value: new Date(Number(p.issuedAt) * 1000).toISOString() },
      { label: "sig", value: p.sigKind || "—" },
    ])
  );
}

/** Ask the Node for the exact typed data, sign it with the connected wallet, post it. */
async function signAndPost(h, ctx, session, chainId, body, url, status) {
  const typed = await ctx.api("/api/delegates/typed-data", { method: "POST", body });
  await ensurePollChain(session, { tokenChainId: chainId }, (msg) => status.replaceChildren(h("p", { text: msg })));
  const signature = await session.provider.request({
    method: "eth_signTypedData_v4",
    params: [session.address, JSON.stringify(walletTypedData(typed.typedData))],
  });
  return ctx.api(url, { method: "POST", body: { ...body, ...(typed.normalized || {}), issuedAt: typed.issuedAt, signature } });
}

function profileForm(h, ctx, data, { session, wallet, reload }) {
  const { chainId } = hostToken(ctx);
  const p = data.profile && !data.profile.withdrawn ? data.profile : null;
  const name = h("input", { id: "delegate-name", maxlength: String(NAME_MAX), autocomplete: "off", value: p?.name || "" });
  const statement = h("textarea", { id: "delegate-statement", rows: "8", maxlength: String(STATEMENT_MAX) });
  statement.value = p?.statement || "";
  const links = h("textarea", { id: "delegate-links", rows: "3", spellcheck: "false" });
  links.value = (p?.links || []).join("\n");
  const status = h("div", { "data-testid": "delegate-profile-status" });
  const fields = () => ({
    delegate: data.address,
    name: name.value,
    statement: statement.value,
    links: links.value.split("\n").map((x) => x.trim()).filter(Boolean),
  });
  const mine = () => String(session.address || "").toLowerCase() === data.address.toLowerCase();
  async function guard() {
    await wallet.ensure();
    if (!mine()) throw new Error(t("delegates.wrongWallet", { address: data.address }));
  }

  // Another device, a Safe or a hardware wallet: show the JSON, paste the signature (ERC-1271 works here).
  const otherOut = h("div");
  const other = h(
    "details",
    { class: "poll-other" },
    h("summary", { text: t("delegates.otherTitle") }),
    h("p", { text: t("delegates.otherLede") }),
    h("button", {
      type: "button",
      class: "btn btn-secondary",
      text: t("delegates.prepare"),
      onClick: async () => {
        try {
          const typed = await ctx.api("/api/delegates/typed-data", { method: "POST", body: fields() });
          const sig = h("textarea", { id: "delegate-other-signature", rows: "3", spellcheck: "false", placeholder: "0x…" });
          const area = h("textarea", { class: "poll-typed-json", readonly: true, rows: "10", spellcheck: "false", "aria-label": "EIP-712" });
          area.value = typedDataJson(typed.typedData);
          otherOut.replaceChildren(
            area,
            contestFacts(h, [{ label: "digest", value: typed.digest }]),
            h("label", { class: "field-label", for: "delegate-other-signature", text: t("delegates.otherSignature") }),
            sig,
            h("button", {
              type: "button",
              class: "btn",
              text: t("delegates.otherSubmit"),
              onClick: async () => {
                try {
                  if (!isHexSignature(sig.value.trim())) throw new Error(t("polls.otherBadSig"));
                  const out = await ctx.api("/api/delegates", {
                    method: "POST",
                    body: { ...fields(), ...(typed.normalized || {}), issuedAt: typed.issuedAt, signature: sig.value.trim() },
                  });
                  status.replaceChildren(h("p", { role: "status", text: t("delegates.published", { n: String(out.profile.revision) }) }));
                  reload();
                } catch (err) {
                  status.replaceChildren(errorNote(h, err));
                }
              },
            })
          );
        } catch (err) {
          otherOut.replaceChildren(errorNote(h, err));
        }
      },
    }),
    otherOut
  );

  return h(
    "section",
    { class: "contest-panel", id: "profile", "data-testid": "delegate-profile-form" },
    h("h2", { text: t("delegates.becomeTitle") }),
    h("p", { text: t("delegates.becomeLede") }),
    h("label", { class: "field-label", for: "delegate-name", text: t("delegates.name") }),
    name,
    h("label", { class: "field-label", for: "delegate-statement", text: t("delegates.statement", { max: String(STATEMENT_MAX) }) }),
    statement,
    h("label", { class: "field-label", for: "delegate-links", text: t("delegates.links", { max: String(LINKS_MAX) }) }),
    links,
    h(
      "p",
      { class: "cluster" },
      h("button", {
        type: "button",
        class: "btn",
        "data-testid": "delegate-publish",
        text: t("delegates.signPublish"),
        onClick: async () => {
          try {
            await guard();
            const out = await signAndPost(h, ctx, session, chainId, fields(), "/api/delegates", status);
            status.replaceChildren(h("p", { role: "status", text: t("delegates.published", { n: String(out.profile.revision) }) }));
            reload();
          } catch (err) {
            status.replaceChildren(errorNote(h, err));
          }
        },
      }),
      p
        ? h("button", {
            type: "button",
            class: "btn btn-secondary",
            "data-testid": "delegate-withdraw",
            text: t("delegates.withdraw"),
            onClick: async () => {
              try {
                await guard();
                await signAndPost(
                  h,
                  ctx,
                  session,
                  chainId,
                  { delegate: data.address, withdraw: true },
                  `/api/delegates/${encodeURIComponent(data.address)}/withdraw`,
                  status
                );
                status.replaceChildren(h("p", { role: "status", text: t("delegates.withdrawDone") }));
                reload();
              } catch (err) {
                status.replaceChildren(errorNote(h, err));
              }
            },
          })
        : null
    ),
    other,
    status
  );
}

function delegatePanel(h, ctx, data, { session, wallet, reload }) {
  const { token, chainId } = hostToken(ctx);
  const status = h("div", { "data-testid": "delegate-action-status" });
  return contestPanel(
    h,
    t("delegates.delegateTitle"),
    h("p", { text: t("delegates.delegateLede") }),
    h(
      "p",
      { class: "cluster" },
      h("button", {
        type: "button",
        class: "btn",
        "data-testid": "delegate-gasless",
        text: t("delegates.signGasless"),
        onClick: async () => {
          try {
            await wallet.ensure();
            await signGaslessDelegation(h, ctx, session, { chainId, delegatee: data.address }, status);
            status.replaceChildren(h("p", { role: "status", text: t("delegates.gaslessDone") }));
            reload();
          } catch (err) {
            status.replaceChildren(errorNote(h, err));
          }
        },
      }),
      h("button", {
        type: "button",
        class: "btn btn-secondary",
        "data-testid": "delegate-pay-gas",
        text: t("delegates.payGas"),
        onClick: async () => {
          try {
            await wallet.ensure();
            const hash = await sendDelegateTo(h, session, { chainId, token, delegatee: data.address }, status);
            status.replaceChildren(h("p", { role: "status", text: t("delegates.txSent", { hash }) }));
          } catch (err) {
            status.replaceChildren(errorNote(h, err));
          }
        },
      })
    ),
    h("p", { class: "field-hint", text: t("delegates.contractNote") }),
    status
  );
}

function moderationPanel(h, ctx, data, reload) {
  const p = data.profile;
  if (!p || !isOwner(ctx.me)) return null;
  const reason = h("input", { id: "delegate-hide-reason", autocomplete: "off", maxlength: "500" });
  const status = h("div");
  const send = async (body) => {
    try {
      await ctx.api(`/api/delegates/${encodeURIComponent(data.address)}/moderation`, { method: "POST", body });
      reload();
    } catch (err) {
      status.replaceChildren(errorNote(h, err));
    }
  };
  return contestPanel(
    h,
    t("delegates.moderateTitle"),
    p.hidden
      ? h("button", { type: "button", class: "btn btn-secondary", text: t("delegates.unhide"), onClick: () => send({ hidden: false }) })
      : h(
          "div",
          {},
          h("label", { class: "field-label", for: "delegate-hide-reason", text: t("delegates.hideReason") }),
          reason,
          h("p", {}, h("button", { type: "button", class: "btn btn-secondary", text: t("delegates.hide"), onClick: () => send({ hidden: true, reason: reason.value }) }))
        ),
    status
  );
}

export async function renderDelegateDetail(main, ctx) {
  const { h } = ctx;
  const address = String(ctx.route.params.address || "");
  if (!isAddressLike(address)) throw new Error(t("polls.otherBadAddress"));
  const data = await ctx.api(`/api/delegates/${encodeURIComponent(address)}`);
  const p = data.profile;
  const title = p?.name || shortAddr(data.address);
  ctx.setTitle(title);
  const session = {};
  const reload = () => renderDelegateDetail(main, ctx).catch(() => {});
  const wallet = walletBar(h, session);
  main.replaceChildren(
    page(h, [
      h(
        "nav",
        { class: "crumbs", "aria-label": t("polls.trail", "Where you are") },
        h("a", { href: "/delegates", "data-nav": "", text: t("delegates.title") }),
        h("span", { "aria-hidden": "true", text: " / " }),
        h("span", { text: title })
      ),
      h(
        "header",
        { class: "page-head" },
        h("h1", { text: title }),
        h("p", { class: "contest-id", text: data.address }),
        contestFacts(h, [
          { label: t("delegates.power"), value: powerText(data.votingPower, data) },
          data.delegators != null ? { label: t("delegates.delegators"), value: String(data.delegators) } : null,
          data.block ? { label: t("delegates.block"), value: String(data.block.number) } : null,
        ])
      ),
      contestPanel(h, null, profileView(h, data)),
      wallet.el,
      delegatePanel(h, ctx, data, { session, wallet, reload }),
      contestPanel(h, null, queueList(h, ctx, data.delegations || [], { session, wallet, onChange: reload })),
      profileForm(h, ctx, data, { session, wallet, reload }),
      moderationPanel(h, ctx, data, reload),
    ])
  );
}
