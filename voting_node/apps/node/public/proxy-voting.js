/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Proxy voting for member elections (src/proxyVoting.mjs), the member's side:
 *   - the "not secret from the proxy" notice;
 *   - appoint a proxy (handle or email of another member on the roll), see its status, revoke;
 *   - as a proxy: accept or decline, and "vote on behalf of" a member, which opens the normal
 *     ballot with ?onBehalfOf=<appointment id>. That ballot takes the member's vote pass.
 * Nothing here reads or shows a choice.
 */

import { errorText } from "./errors.js";
import { t } from "./i18n.js";

const STATUSES = ["pending", "accepted", "used", "declined", "revoked"];
const ERROR_CODES = [
  "PROXY_VOTING_OFF",
  "PROXY_NOT_ON_ROLL",
  "NOT_ON_ROLL",
  "PROXY_SELF",
  "PROXY_CHAIN",
  "PROXY_LIMIT",
  "PROXY_ALREADY_APPOINTED",
  "PROXY_DEADLINE_PASSED",
  "PROXY_PASS_TAKEN",
  "PROXY_DISQUALIFIED",
  "PROXY_NOT_SUPPORTED",
  "VOTE_PASS_ALREADY_ISSUED",
];

export function proxyStatusText(status) {
  return STATUSES.includes(status) ? t(`proxy.status.${status}`) : String(status || "");
}

/** A known error code in the member's language; otherwise the node's message. */
export function proxyErrorText(err) {
  const code = err?.data?.code || err?.code;
  if (code && ERROR_CODES.includes(code)) return t(`proxy.errors.${code}`);
  return errorText(err, t("proxy.errors.generic"));
}

/** The ballot page for a proxy voting on a member's behalf. */
export function proxyVoteHref(electionId, appointmentId) {
  return `/vote/${encodeURIComponent(electionId)}?onBehalfOf=${encodeURIComponent(appointmentId)}`;
}

const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

/**
 * The election scope a proxy ballot's nullifier is made under:
 * SHA-256("zk-voting.proxy-ballot.v1" | localElectionId | appointmentId) mod the BN254 field,
 * as a decimal string. The proxy's passkey secret makes the nullifier, so it differs from the
 * proxy's own ballot and stays the same for a retry. Nothing public ties it to the member.
 */
export async function proxyNullifierScope(localElectionId, appointmentId) {
  const msg = new TextEncoder().encode(`zk-voting.proxy-ballot.v1\u0000${String(localElectionId)}\u0000${String(appointmentId)}`);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", msg));
  let n = 0n;
  for (const b of digest) n = (n << 8n) + BigInt(b);
  return (n % FIELD).toString();
}

/** The notice every proxy screen shows. */
export function proxyNoticeText(settings) {
  return t(settings?.disclosure === "officers" ? "proxy.notSecretOfficers" : "proxy.notSecretPublic");
}

/** Banner on a ballot cast on behalf of a member. */
export function proxyBallotBanner(member) {
  return member ? t("proxy.ballotBanner", { member }) : t("proxy.ballotBannerUnknown");
}

/**
 * The "Proxy voting" panel on the register page, under the roll status. `me` is the
 * election's `me` (with `me.proxy`), `election` the election DTO. Returns null when the
 * election has proxy voting off or the member has no roll entry.
 */
export function renderProxyPanel(h, { api, electionId, election, me, formatTime, announce, onChange }) {
  const settings = election?.proxyVoting;
  const mine = me?.proxy;
  if (!settings?.enabled || !mine) return null;
  const ui = { busy: false, message: "", error: "" };
  const host = h("section", { class: "panel proxy-voting", "aria-labelledby": "proxy-heading", "data-proxy-panel": "" });
  const base = `/api/elections/${encodeURIComponent(electionId)}/proxies`;
  let proxyInput;

  async function run(fn, okKey) {
    if (ui.busy) return;
    ui.busy = true;
    ui.error = "";
    ui.message = "";
    paint();
    try {
      await fn();
      ui.message = t(okKey);
      announce?.(ui.message);
      await onChange?.();
    } catch (err) {
      ui.error = proxyErrorText(err);
      announce?.(ui.error);
    } finally {
      ui.busy = false;
      paint();
    }
  }

  const post = (path, body = {}) => api(`${base}${path}`, { method: "POST", body });
  const active = () => (mine.asGrantor || []).find((a) => ["pending", "accepted", "used"].includes(a.status)) || null;
  const button = (text, onClick, cls = "btn btn-secondary") => h("button", { class: cls, type: "button", disabled: ui.busy, text, onClick });

  function grantorPart() {
    const current = active();
    if (current) {
      return h(
        "div",
        { class: "proxy-grantor", "data-proxy-status": current.status },
        h("p", { text: t("proxy.yourProxy", { proxy: current.proxy, status: proxyStatusText(current.status) }) }),
        current.status !== "used" ? button(t("proxy.revoke"), () => run(() => post(`/${encodeURIComponent(current.id)}/revoke`), "proxy.revoked")) : null
      );
    }
    if (mine.passTaken) return h("p", { class: "field-hint", text: t("proxy.passTaken") });
    if (!mine.open || !me?.registered || me?.disqualified) return null;
    if ((mine.asProxy || []).some((a) => ["pending", "accepted", "used"].includes(a.status))) return null;
    const id = `proxy-appoint-${electionId}`;
    return h(
      "div",
      { class: "proxy-appoint" },
      h(
        "label",
        { class: "field", for: id },
        t("proxy.appointLabel"),
        (proxyInput = h("input", { id, type: "text", autocomplete: "off", maxlength: "254" }))
      ),
      button(
        t("proxy.appoint"),
        () => run(() => post("", { proxy: String(proxyInput?.value || "").trim() }), "proxy.appointed"),
        "btn"
      )
    );
  }

  function proxyPart() {
    const rows = (mine.asProxy || []).filter((a) => a.status !== "revoked" && a.status !== "declined");
    if (!rows.length) return null;
    return h(
      "div",
      { class: "proxy-represent" },
      h("h3", { text: t("proxy.representHeading") }),
      h(
        "ul",
        {},
        ...rows.map((a) =>
          h(
            "li",
            { "data-proxy-status": a.status },
            h("span", { text: t("proxy.represents", { member: a.grantor, status: proxyStatusText(a.status) }) }),
            " ",
            a.status === "pending" && mine.open
              ? [
                  button(t("proxy.accept"), () => run(() => post(`/${encodeURIComponent(a.id)}/accept`), "proxy.accepted"), "btn"),
                  " ",
                  button(t("proxy.decline"), () => run(() => post(`/${encodeURIComponent(a.id)}/decline`), "proxy.declined")),
                ]
              : null,
            a.status === "accepted"
              ? h("a", { class: "btn", href: proxyVoteHref(electionId, a.id), "data-nav": "", text: t("proxy.voteFor", { member: a.grantor }) })
              : null
          )
        )
      )
    );
  }

  function paint() {
    const parts = [
      h("h2", { id: "proxy-heading", text: t("proxy.heading") }),
      h("p", { class: "notice notice-warn", role: "note", text: proxyNoticeText(settings) }),
      mine.open
        ? settings.deadline
          ? h("p", { class: "field-hint", text: t("proxy.closesAt", { when: formatTime ? formatTime(settings.deadline) : String(settings.deadline) }) })
          : null
        : h("p", { class: "field-hint", text: t("proxy.closed") }),
      settings.maxPerProxy > 1 ? h("p", { class: "field-hint", text: t("proxy.maxPerProxy", { count: settings.maxPerProxy }) }) : null,
      grantorPart(),
      proxyPart(),
      ui.message ? h("p", { class: "notice", role: "status", text: ui.message }) : null,
      ui.error ? h("p", { class: "notice notice-error", role: "alert", text: ui.error }) : null,
    ].filter(Boolean);
    host.replaceChildren(...parts);
  }

  paint();
  return host;
}
