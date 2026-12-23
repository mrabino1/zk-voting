/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * Shared list/remove UI for a person's emails (one primary) and passkeys (cap 5).
 */

import { t } from "./i18n.js";

export function identityCapsOf(identity) {
  return {
    emails: Number(identity?.caps?.emails || 5),
    passkeys: Number(identity?.caps?.passkeys || 5),
    smartCards: Number(identity?.caps?.smartCards || 5),
    civicIds: Number(identity?.caps?.civicIds || 5),
  };
}

export function identityCapNote(identity) {
  const caps = identityCapsOf(identity);
  const emails = identity?.emailCount ?? identity?.emails?.length ?? 0;
  const passkeys = identity?.passkeyCount ?? identity?.passkeys?.length ?? 0;
  const cards = identity?.smartCardCount ?? (identity?.credentials || []).filter((c) => c.type === "smart_card").length;
  const civic = identity?.civicIdCount ?? (identity?.credentials || []).filter((c) => c.type === "civic_id").length;
  const eth = identity?.verifiedEthAddressCount ?? identity?.ethAccounts?.length ?? 0;
  return t("identity.capNote", "Email addresses {emails} of {emailCap}, passkeys {passkeys} of {passkeyCap}, smart cards {cards} of {cardCap}, licences and passports {documents} of {documentCap}, Ethereum addresses {addresses}.", { emails, emailCap: caps.emails, passkeys, passkeyCap: caps.passkeys, cards, cardCap: caps.smartCards, documents: civic, documentCap: caps.civicIds, addresses: eth });
}

export function atEmailCap(identity) {
  const caps = identityCapsOf(identity);
  const n = identity?.emailCount ?? identity?.emails?.length ?? 0;
  return n >= caps.emails;
}

export function atPasskeyCap(identity) {
  const caps = identityCapsOf(identity);
  const n = identity?.passkeyCount ?? identity?.passkeys?.length ?? 0;
  return n >= caps.passkeys;
}

export function renderEmailAccounts(h, identity, { busy, onPrimary, onRemove } = {}) {
  const emails = identity?.emails || [];
  const caps = identityCapsOf(identity);
  if (!emails.length) {
    return h("p", { class: "field-hint", text: t("identity.noEmail", "No email address yet. You can add up to {cap}. The first is your main one: codes and messages go there.", { cap: caps.emails }) });
  }
  return h(
    "ul",
    { class: "identity-list", "aria-label": t("identity.emailsLabel", "Your email addresses") },
    ...emails.map((row) =>
      h(
        "li",
        {},
        h("span", { class: "identity-list-main", text: row.email }),
        row.primary
          ? h("span", { class: "pill-primary", text: t("identity.primary", "Main") })
          : h("span", { class: "field-hint", text: t("identity.additional", "Other") }),
        row.verified
          ? h("span", { class: "pill-status status-verified", text: t("register.verifiedLabel") })
          : h("span", { class: "pill-status status-unverified", text: t("identity.unverified", "Not confirmed") }),
        row.primary || !row.verified
          ? null
          : h("button", {
              class: "btn btn-secondary",
              type: "button",
              disabled: Boolean(busy),
              text: t("identity.makePrimary", "Make it the main one"),
              onClick: () => onPrimary && onPrimary(row),
            }),
        h("button", {
          class: "btn btn-secondary",
          type: "button",
          disabled: Boolean(busy) || Boolean(row.primary),
          title: row.primary
            ? emails.length === 1
              ? t("identity.addPrimaryFirst", "Add another address and make it the main one before you remove this")
              : t("identity.setPrimaryFirst", "Make another address the main one before you remove this")
            : t("identity.removeEmail", "Remove this address"),
          text: t("guardian.office.remove"),
          onClick: () => onRemove && onRemove(row),
        })
      )
    )
  );
}

export function renderPasskeyAccounts(h, identity, { busy, onRemove } = {}) {
  const passkeys = identity?.passkeys || [];
  const caps = identityCapsOf(identity);
  if (!passkeys.length) {
    return h("p", { class: "field-hint", text: t("identity.noPasskeys", "No passkeys yet. You can have up to {cap} and sign in with any of them.", { cap: caps.passkeys }) });
  }
  return h(
    "ul",
    { class: "identity-list", "aria-label": t("identity.passkeysLabel", "Your passkeys") },
    ...passkeys.map((row) =>
      h(
        "li",
        {},
        h("span", { class: "identity-list-main" }, h("code", { text: String(row.credentialId || row.id || "").slice(0, 18) + "…" })),
        h("span", { class: "field-hint", text: row.label || t("register.flow.passkeyTitle") }),
        row.createdAt ? h("span", { class: "field-hint", text: String(row.createdAt).slice(0, 10) }) : null,
        h("button", {
          class: "btn btn-secondary",
          type: "button",
          disabled: Boolean(busy),
          text: t("guardian.office.remove"),
          onClick: () => onRemove && onRemove(row),
        })
      )
    )
  );
}

export function renderEthAccounts(h, identity, { busy, onActive } = {}) {
  const accounts = identity?.ethAccounts || [];
  if (!accounts.length) {
    return h("p", {
      class: "field-hint",
      text: t("identity.noAddress", "No Ethereum address yet. You add one by signing a message with its wallet. One address is in use at a time."),
    });
  }
  return h(
    "ul",
    { class: "identity-list", "aria-label": t("identity.addressesLabel", "Your Ethereum addresses") },
    ...accounts.map((row) =>
      h(
        "li",
        {},
        h("span", { class: "identity-list-main" }, h("code", { text: row.address })),
        row.active
          ? h("span", { class: "pill-primary", text: t("register.activeLabel") })
          : h("span", { class: "field-hint", text: row.verified ? t("register.verifiedLabel") : t("identity.unverified", "Not confirmed") }),
        h("span", { class: "field-hint", text: row.verifiedBy ? t("identity.via", "via {method}", { method: row.verifiedBy }) : row.source || "" }),
        row.active
          ? null
          : h("button", {
              class: "btn btn-secondary",
              type: "button",
              disabled: Boolean(busy) || !row.verified,
              text: t("register.makeActive"),
              onClick: () => onActive && onActive(row),
            })
      )
    )
  );
}

function credentialTitle(row) {
  if (row.type === "civic_id") {
    return row.kind === "passport" ? t("identity.passport", "Passport") : t("identity.license", "Driver’s licence");
  }
  return row.label || t("identity.smartCard", "Smart card");
}

/** The state of a card or licence in words. src/credentials.mjs has the list. */
function credentialStatus(row) {
  const words = {
    active: t("identity.status.active", "active"),
    pending_review: t("identity.status.pendingReview", "pending_review"),
    expired: t("identity.status.expired", "expired"),
    revoked: t("identity.status.revoked", "revoked"),
  };
  return words[row.status || "active"] || row.status;
}

export function renderCivicCredentials(h, identity, { busy, officer, onRevoke, onReview } = {}) {
  const rows = identity?.credentials || [];
  const caps = identityCapsOf(identity);
  if (!rows.length) {
    return h("p", {
      class: "field-hint",
      text: t("identity.noCards", "No card or licence yet. You can add up to {cards} cards and {documents} licences or passports.", { cards: caps.smartCards, documents: caps.civicIds }),
    });
  }
  return h(
    "ul",
    { class: "identity-list", "aria-label": t("identity.cardsLabel", "Your cards and photo IDs") },
    ...rows.map((row) =>
      h(
        "li",
        {},
        h("span", { class: "identity-list-main", text: credentialTitle(row) }),
        h("span", { class: `pill-status status-${row.status || "active"}`, text: credentialStatus(row) }),
        row.issuer ? h("span", { class: "field-hint", text: t("identity.issuer", "Issued by {issuer}", { issuer: row.issuer }) }) : null,
        row.expiresAt
          ? h("span", { class: "field-hint", text: t("identity.expires", "Valid until {when}", { when: String(row.expiresAt).slice(0, 10) }) })
          : h("span", { class: "field-hint", text: t("identity.noExpiry", "No end date known") }),
        officer && row.civicIdHash
          ? h("code", { text: String(row.civicIdHash).slice(0, 18) + "…" })
          : null,
        officer && row.fingerprint
          ? h("code", { text: String(row.fingerprint).slice(0, 18) + "…" })
          : null,
        officer
          ? h("button", {
              class: "btn btn-secondary",
              type: "button",
              disabled: Boolean(busy) || row.status === "revoked",
              text: t("admin.revoke"),
              onClick: () => onRevoke && onRevoke(row),
            })
          : null,
        officer && row.status !== "active"
          ? h("button", {
              class: "btn btn-secondary",
              type: "button",
              disabled: Boolean(busy),
              text: t("identity.markActive", "Use this one"),
              onClick: () => onReview && onReview(row, { status: "active" }),
            })
          : null
      )
    )
  );
}
