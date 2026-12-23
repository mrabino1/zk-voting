/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * Public /terms page: canonical copy, SHA-256 of PDF bytes, accept + email PDF.
 */

import { parts, t } from "./i18n.js";

function blockNodes(h, block, i) {
  if (!block) return null;
  if (block.type === "h1") return h("h1", { id: `t-${i}`, text: block.text });
  if (block.type === "h2") return h("h2", { id: `t-${i}`, text: block.text });
  if (block.type === "list") {
    return h(
      "ul",
      {},
      ...(block.items || []).map((item) => h("li", { text: item }))
    );
  }
  return h("p", { text: block.text || "" });
}

export async function renderTerms(main, ctx) {
  const { h, api, announce, me } = ctx;
  let data = null;
  let error = "";
  let info = "";
  let busy = false;

  try {
    data = await api("/api/terms");
  } catch (err) {
    error = err.message || t("terms.notLoaded", "The Terms of Use could not be loaded.");
  }

  if (me?.user) {
    api("/api/terms/view", { method: "POST", body: {} }).catch(() => {});
  }

  function paint() {
    const hash = data?.pdfSha256 || "";
    const accepted = Boolean(data?.accepted);
    const signedIn = Boolean(me?.user);
    main.replaceChildren(
      ...[
        h(
          "div",
          { class: "page-head" },
          h("p", { class: "kicker", text: t("terms.kicker", "The rules of this site") }),
          h("h1", { text: data?.title || t("terms.titleOf", "{brand} Terms of Use") }),
          h(
            "p",
            { class: "lede" },
            t("terms.lede", "What you agree to when you make an account.")
          )
        ),
        error ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: error })) : null,
        info ? h("div", { class: "notice notice-ok", role: "status" }, h("p", { text: info })) : null,
        data
          ? h(
              "section",
              { class: "panel terms-meta", "aria-labelledby": "terms-hash-heading" },
              h("h2", { id: "terms-hash-heading", text: t("terms.hashes", "This version") }),
              h("p", { class: "field-hint", text: t("terms.version", "Version {version} of {when}", { version: data.version, when: data.lastUpdated }) }),
              h("p", {}, h("strong", { text: `${t("terms.pdfHash", "Fingerprint of the file (SHA-256), kept when you agree:")} ` }), h("code", { class: "hex", text: hash })),
              h(
                "p",
                {},
                h("strong", { text: `${t("terms.markdownHash", "Fingerprint of the text (SHA-256):")} ` }),
                h("code", { class: "hex", text: data.markdownSha256 || "—" })
              ),
              h(
                "div",
                { class: "toolbar" },
                h("a", { class: "btn", href: "/terms.pdf", text: t("terms.download", "Download the file") }),
                signedIn && !accepted
                  ? h(
                      "button",
                      {
                        class: "btn btn-secondary",
                        type: "button",
                        disabled: busy,
                        text: busy ? t("terms.recording", "Saving…") : t("terms.agree", "I agree"),
                        onClick: onAccept,
                      }
                    )
                  : null
              ),
              accepted
                ? h(
                    "p",
                    {
                      class: "field-hint",
                      text: data.acceptance?.createdAt
                        ? t("terms.acceptedAt", "You agreed to this version {when}.", { when: data.acceptance.createdAt })
                        : t("terms.accepted", "You have agreed to this version."),
                    }
                  )
                : signedIn
                  ? h("p", { class: "field-hint", text: t("terms.acceptWhat", "The site writes down that you agree to this very text. If it sends email, you get a copy.") })
                  : h(
                      "p",
                      { class: "field-hint" },
                      parts(t("terms.registerOrSignIn", "You agree to them when you {register}. If you have an account, {signIn}."), {
                        register: h("a", { href: "/register", "data-nav": "", text: t("chrome.navRegister") }),
                        signIn: h("a", { href: "/signin", "data-nav": "", text: t("terms.signIn", "sign in") }),
                      })
                    )
            )
          : null,
        data
          ? h(
              "article",
              { class: "panel terms-doc prose", "aria-label": t("terms.title", "Terms of Use") },
              ...(data.blocks || []).map((block, i) => blockNodes(h, block, i))
            )
          : h("p", { class: "loading-msg", text: t("terms.loading", "Loading…") }),
      ].filter((node) => node != null)
    );
  }

  async function onAccept() {
    if (busy) return;
    busy = true;
    error = "";
    info = "";
    paint();
    try {
      const result = await api("/api/terms/accept", {
        method: "POST",
        body: { acceptedTerms: true, source: "page", plainTextSha256: data.plainTextSha256 },
      });
      data = { ...data, accepted: true, acceptance: result.acceptance };
      info = result.emailed
        ? t("terms.acceptedEmailed", "Thank you. A copy is on its way by email.")
        : result.emailSkipped === "already_sent_this_hash"
          ? t("terms.acceptedBefore", "Thank you. You have a copy of this version already.")
          : result.emailSkipped === "no_email"
            ? t("terms.acceptedNoEmail", "Thank you. Add an email address to your account if you want a copy.")
            : t("terms.acceptedNoMailer", "Thank you. This site cannot send email yet; you can download the file above.");
      announce(info);
    } catch (err) {
      error = err.message || t("terms.acceptFailed", "That could not be saved. Try again.");
      announce(error);
    } finally {
      busy = false;
      paint();
    }
  }

  paint();
}
