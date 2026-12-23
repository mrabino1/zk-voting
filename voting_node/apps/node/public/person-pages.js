/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * /profile lists addresses with verification color. /verify is where the code is entered.
 */

import { parts, regionTag, t } from "./i18n.js";
import { mountSignInPanel } from "./signin.js";
import {
  provideMfaEmail,
  resendMfaCode,
  setPrimaryEmail,
  startEmailRegister,
  verifyMfaCode,
  removeBoundEmail,
} from "./identity-methods.js";
import { emailVerificationStatus } from "./email-verify-status.js";

function formatWhen(ms) {
  if (!ms) return "";
  try {
    return new Date(ms).toLocaleString(regionTag());
  } catch {
    return "";
  }
}

function looksLikeEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || "").trim());
}

async function loadEmailChallenge(api) {
  try {
    return await api("/api/auth/mfa/status");
  } catch {
    return { mfaRequired: false };
  }
}

function statusBadge(h, kind) {
  if (kind === "verified") {
    return h("span", { class: "pill-status status-verified", text: t("register.verifiedLabel") });
  }
  if (kind === "sent") {
    return h("span", { class: "pill-status status-code-sent", text: t("profile.codeSent", "Code sent") });
  }
  return h("span", { class: "pill-status status-unverified", text: t("identity.unverified", "Not confirmed") });
}

function renderProgress(h, view) {
  return h(
    "div",
    { class: "verify-progress-block" },
    h(
      "div",
      { class: "verify-progress-meta" },
      h("span", { "aria-live": "polite", text: t("profile.progress", "{done} of {total} confirmed", { done: view.done, total: view.total }) }),
      h("span", {
        class: `verify-pct ${view.complete ? "is-complete" : "is-incomplete"}`,
        text: `${view.pct}%`,
      })
    ),
    h(
      "div",
      {
        class: "verify-progress",
        role: "progressbar",
        "aria-valuenow": String(view.pct),
        "aria-valuemin": "0",
        "aria-valuemax": "100",
        "aria-label": t("profile.progressLabel", "Confirmed addresses"),
      },
      h("span", { style: { width: `${view.pct}%` } })
    )
  );
}

function renderHub(h, view, { ctaHref, ctaLabel } = {}) {
  const complete = view.complete;
  return h(
    "section",
    {
      class: `panel verify-hub ${complete ? "is-complete" : "is-incomplete"}`,
      "aria-labelledby": "verify-hub-title",
    },
    h(
      "div",
      { class: "verify-hub-row" },
      h("div", {
        class: `verify-hub-mark ${complete ? "is-complete" : "is-incomplete"}`,
        "aria-hidden": "true",
        text: complete ? "✓" : "!",
      }),
      h(
        "div",
        { class: "verify-hub-copy" },
        h("h2", {
          id: "verify-hub-title",
          text: complete ? t("profile.verified", "Confirmed") : t("profile.required", "Not all are confirmed yet"),
        }),
        h("p", {
          text: complete
            ? t("profile.verifiedText", "Every address of yours is confirmed. Codes and messages go to the main one.")
            : t("profile.requiredText", "Green addresses are confirmed. Red ones still wait for the code that we send to them."),
        })
      ),
      !complete && ctaHref
        ? h("a", { class: "btn", href: ctaHref, "data-nav": "", text: ctaLabel || t("profile.toVerification", "Enter a code") })
        : null
    ),
    renderProgress(h, view)
  );
}

function renderSentNotice(h, view) {
  const pending = view.pending;
  const label = pending?.label || view.openOnBound;
  if (!view.outstanding || !label) return null;
  const sent = pending ? pending.codeSent : true;
  if (!sent && pending?.needsEmail) return null;
  return h(
    "div",
    { class: "notice notice-sent", role: "status" },
    h("p", {}, parts(t("profile.codeSentTo", "{address}: the code is on its way. Enter it to confirm the address."), { address: h("strong", { text: label }) })),
    h(
      "p",
      { class: "toolbar" },
      h("a", { class: "btn", href: "/verify", "data-nav": "", text: t("profile.toVerification", "Enter a code") })
    )
  );
}

function gateSignedOut(main, h, { title, lede }) {
  main.replaceChildren(
    h(
      "div",
      { class: "page-head" },
      h("p", { class: "kicker", text: t("profile.kicker", "Your account") }),
      h("h1", { text: title }),
      h("p", { class: "lede", text: lede })
    ),
    h("div", { id: "sign-in-root" })
  );
  mountSignInPanel(document.getElementById("sign-in-root"));
}

export async function renderProfilePage(main, { h, api, me, onRefresh }) {
  if (!me?.user) {
    gateSignedOut(main, h, {
      title: t("chrome.navProfile"),
      lede: t("profile.signedOut", "Sign in to see your email addresses."),
    });
    return;
  }

  const challenge = await loadEmailChallenge(api);
  const view = emailVerificationStatus(me.identity, challenge);
  const ui = { error: "", busy: false, showAdd: false, draft: "" };

  function paint() {
    const rows = view.emails.map((row) => {
      const waiting = view.openOnBound && row.email && row.email.toLowerCase() === view.openOnBound.toLowerCase();
      return h(
        "li",
        { class: waiting ? "email-row is-waiting" : "email-row" },
        h("span", { class: "identity-list-main", text: row.email }),
        row.primary ? h("span", { class: "pill-primary", text: t("identity.primary", "Main") }) : null,
        statusBadge(h, row.verified ? "verified" : "unverified"),
        waiting ? statusBadge(h, "sent") : null,
        !row.primary && row.verified
          ? h("button", {
              class: "btn btn-secondary",
              type: "button",
              disabled: ui.busy,
              text: t("identity.makePrimary", "Make it the main one"),
              onClick: () => run(() => setPrimaryEmail(api, { id: row.id })),
            })
          : null,
        h("button", {
          class: "btn btn-secondary",
          type: "button",
          disabled: ui.busy || Boolean(row.primary),
          title: row.primary ? t("profile.primaryFirst", "Make another confirmed address the main one before you remove this") : t("identity.removeEmail", "Remove this address"),
          text: t("guardian.office.remove"),
          onClick: () => run(() => removeBoundEmail(api, row.id)),
        })
      );
    });

    if (view.pending) {
      rows.push(
        h(
          "li",
          { class: "email-row is-waiting" },
          h("span", { class: "identity-list-main", text: view.pending.label }),
          statusBadge(h, "unverified"),
          view.pending.codeSent ? statusBadge(h, "sent") : null,
          h("a", { class: "btn", href: "/verify", "data-nav": "", text: t("profile.enterCode", "Enter code") })
        )
      );
    }

    main.replaceChildren(
      h(
        "div",
        { class: "page-head" },
        h("p", { class: "kicker", text: t("profile.kicker", "Your account") }),
        h("h1", { text: t("chrome.navProfile") }),
        h("p", {
          class: "lede",
          text: t("profile.lede", "Your email addresses. Green ones are confirmed, red ones are not. Blue: a code is on its way."),
        })
      ),
      renderHub(h, view, { ctaHref: "/verify", ctaLabel: t("profile.toVerification", "Enter a code") }),
      h(
        "section",
        { class: "panel", "aria-labelledby": "profile-email-title" },
        h(
          "div",
          { class: "verify-section-head" },
          h("h2", { id: "profile-email-title", text: t("identity.emails", "Email addresses") }),
          h("span", { class: "pill-count", text: `${view.count}/${view.cap}` })
        ),
        h("p", {
          class: "field-hint",
          text: t("profile.emailsHelp", "Codes and messages go to the main address. You can have up to 5."),
        }),
        renderSentNotice(h, view),
        rows.length
          ? h("ul", { class: "identity-list", "aria-label": t("profile.emailsLabel", "Email addresses") }, ...rows)
          : h("p", { class: "field-hint", text: t("profile.noEmail", "No email address yet. Add one, and confirm it with the code that we send to it.") }),
        view.atCap
          ? h("p", {
              class: "notice notice-warn",
              text: t("profile.cap", "You have {cap} addresses, and more are not possible. Remove one to add another.", { cap: view.cap }),
            })
          : view.outstanding
            ? h("p", {
                class: "field-hint",
                text: t("profile.finishFirst", "Enter the code that was just sent before you add another address."),
              })
            : ui.showAdd
              ? h(
                  "form",
                  {
                    class: "stack",
                    onSubmit: (event) => {
                      event.preventDefault();
                      const email = event.target.email?.value?.trim();
                      run(async () => {
                        await startEmailRegister(api, { email });
                        ui.showAdd = false;
                        ui.draft = "";
                      });
                    },
                  },
                  h("label", { class: "field", for: "profile-add-email" }, t("profile.addEmail", "Add an email address"), h("input", {
                    id: "profile-add-email",
                    name: "email",
                    type: "email",
                    autocomplete: "email",
                    required: true,
                    value: ui.draft,
                    onInput: (event) => {
                      ui.draft = event.target.value;
                    },
                  })),
                  h(
                    "div",
                    { class: "toolbar" },
                    h("button", {
                      class: "btn",
                      type: "submit",
                      disabled: ui.busy,
                      text: ui.busy ? t("feedback.submitting") : t("profile.sendCode", "Send a code"),
                    }),
                    h("button", {
                      class: "btn btn-secondary",
                      type: "button",
                      disabled: ui.busy,
                      text: t("common.cancel"),
                      onClick: () => {
                        ui.showAdd = false;
                        ui.draft = "";
                        paint();
                      },
                    })
                  )
                )
              : h("button", {
                  class: "btn btn-secondary",
                  type: "button",
                  text: t("profile.addEmail", "Add an email address"),
                  onClick: () => {
                    ui.showAdd = true;
                    paint();
                  },
                }),
        ui.error ? h("p", { class: "error-inline", role: "alert", text: ui.error }) : null
      )
    );
  }

  async function run(fn) {
    ui.error = "";
    ui.busy = true;
    paint();
    try {
      await fn();
      if (onRefresh) await onRefresh();
    } catch (err) {
      ui.busy = false;
      ui.error = err.message || t("desk.requestFailed", "That did not work.");
      paint();
    }
  }

  paint();
}

function renderOpenCard(h, { title, address, badge, body }) {
  return h(
    "section",
    { class: "panel verify-open" },
    h(
      "div",
      { class: "verify-section-head" },
      h("h2", { text: title }),
      badge
    ),
    address ? h("p", { class: "verify-address", text: address }) : null,
    body
  );
}

export async function renderEmailVerifyPage(main, { h, api, me, onRefresh }) {
  if (!me?.user) {
    gateSignedOut(main, h, {
      title: t("chrome.navVerify"),
      lede: t("verifyEmail.signedOut", "Sign in, then enter the code that we sent you."),
    });
    return;
  }

  const challenge = await loadEmailChallenge(api);
  const view = emailVerificationStatus(me.identity, challenge);
  const ui = { error: "", busy: false, info: "" };

  function codeForm(address) {
    const sentAt = view.pending?.sentAt || challenge.sentAt;
    const expiresAt = view.pending?.expiresAt || challenge.expiresAt;
    return h(
      "div",
      { class: "stack" },
      h(
        "div",
        { class: "notice notice-sent" },
        h("p", {}, parts(t("profile.weEmailed", "We have sent a code of 6 digits to {address}."), { address: h("strong", { text: address || t("profile.yourEmail", "Your email") }) })),
        h("p", {
          text: expiresAt
            ? t("verifyEmail.expires", "Enter it below. It works until {when}.", { when: formatWhen(expiresAt) })
            : t("verifyEmail.expiresSoon", "Enter it below. A code works for 10 minutes."),
        }),
        sentAt ? h("p", { class: "field-hint", text: t("verifyEmail.sentAt", "Sent {when}.", { when: formatWhen(sentAt) }) }) : null
      ),
      h(
        "form",
        {
          class: "stack",
          onSubmit: (event) => {
            event.preventDefault();
            const code = event.target.code?.value?.trim();
            run(async () => {
              await verifyMfaCode(api, code);
              ui.info = t("verifyEmail.done", "The address is confirmed.");
            });
          },
        },
        h("label", { class: "field", for: "verify-otp" }, t("signin.oneTimeCode", "One-time code"), h("input", {
          id: "verify-otp",
          name: "code",
          class: "otp-input",
          inputmode: "numeric",
          maxlength: "6",
          autocomplete: "one-time-code",
          required: true,
          autofocus: true,
        })),
        h(
          "div",
          { class: "toolbar" },
          h("button", { class: "btn", type: "submit", disabled: ui.busy, text: ui.busy ? t("common.checking") : t("verifyEmail.verify", "Confirm") }),
          h("button", {
            class: "btn btn-secondary",
            type: "button",
            disabled: ui.busy,
            text: t("signin.resendCode", "Send the code again"),
            onClick: () =>
              run(async () => {
                await resendMfaCode(api);
                ui.info = t("verifyEmail.resent", "A new code is on its way. The one before does not work any more.");
              }),
          })
        )
      )
    );
  }

  function sendForm({ label, existing }) {
    return h(
      "form",
      {
        class: "stack",
        onSubmit: (event) => {
          event.preventDefault();
          const email = existing || event.target.email?.value?.trim();
          if (!looksLikeEmail(email)) {
            ui.error = t("verifyEmail.badEmail", "That is not an email address.");
            paint();
            return;
          }
          run(() => startEmailRegister(api, { email }));
        },
      },
      existing
        ? h("p", { text: t("verifyEmail.notYet", "This address is not confirmed yet. Send a code to it, then enter it here.") })
        : h("label", { class: "field", for: "verify-email" }, t("guardian.office.guardianEmail"), h("input", {
            id: "verify-email",
            name: "email",
            type: "email",
            autocomplete: "email",
            required: true,
          })),
      h("div", { class: "toolbar" }, h("button", {
        class: "btn",
        type: "submit",
        disabled: ui.busy,
        text: ui.busy ? t("feedback.submitting") : label,
      }))
    );
  }

  function paint() {
    const tiles = [];
    for (const row of view.emails) {
      const waiting = view.openOnBound && row.email && row.email.toLowerCase() === view.openOnBound.toLowerCase();
      if (waiting) {
        tiles.push(
          renderOpenCard(h, {
            title: t("verifyEmail.confirm", "Confirm this address"),
            address: row.email,
            badge: statusBadge(h, "unverified"),
            body: codeForm(row.email),
          })
        );
      } else if (row.verified) {
        tiles.push(
          h(
            "section",
            { class: "panel verify-done" },
            h(
              "div",
              { class: "verify-section-head" },
              h("h2", { text: row.primary ? t("verifyEmail.primary", "Main email address") : t("guardian.office.guardianEmail") }),
              statusBadge(h, "verified")
            ),
            h("p", { class: "verify-address", text: row.email }),
            h("p", { class: "field-hint", text: t("verifyEmail.canReceive", "Confirmed. Codes and messages can go here.") })
          )
        );
      } else {
        tiles.push(
          renderOpenCard(h, {
            title: t("verifyEmail.unverified", "Not confirmed yet"),
            address: row.email,
            badge: statusBadge(h, "unverified"),
            body: sendForm({ label: t("profile.sendCode", "Send a code"), existing: row.email }),
          })
        );
      }
    }

    if (view.pending) {
      tiles.push(
        renderOpenCard(h, {
          title: view.pending.needsEmail ? t("verifyEmail.needed", "An email address is needed") : t("verifyEmail.confirm", "Confirm this address"),
          address: view.pending.needsEmail ? "" : view.pending.label,
          badge: statusBadge(h, view.pending.codeSent ? "unverified" : "unverified"),
          body: view.pending.needsEmail
            ? h(
                "form",
                {
                  class: "stack",
                  onSubmit: (event) => {
                    event.preventDefault();
                    const email = event.target.email?.value?.trim();
                    run(() => provideMfaEmail(api, email));
                  },
                },
                h("label", { class: "field", for: "verify-need-email" }, t("guardian.office.guardianEmail"), h("input", {
                  id: "verify-need-email",
                  name: "email",
                  type: "email",
                  autocomplete: "email",
                  required: true,
                })),
                h("button", { class: "btn", type: "submit", disabled: ui.busy, text: t("signin.sendCode", "Send code") })
              )
            : view.pending.codeSent
              ? codeForm(view.pending.label)
              : sendForm({ label: t("profile.sendCode", "Send a code"), existing: view.pending.email || "" })
        })
      );
    } else if (!view.emails.length) {
      tiles.push(
        renderOpenCard(h, {
          title: t("verifyEmail.first", "Confirm your email address"),
          address: "",
          badge: statusBadge(h, "unverified"),
          body: sendForm({ label: t("profile.sendCode", "Send a code") }),
        })
      );
    }

    const parts = [
      h(
        "div",
        { class: "page-head" },
        h("p", { class: "kicker", text: t("profile.kicker", "Your account") }),
        h("h1", { text: t("chrome.navVerify") }),
        h("p", {
          class: "lede",
          text: t("verifyEmail.lede", "We send you a code. When you enter it here, we know that the address is yours."),
        }),
        h(
          "p",
          { class: "toolbar" },
          h("a", { class: "btn btn-secondary", href: "/profile", "data-nav": "", text: t("chrome.navProfile") })
        )
      ),
      renderHub(h, view),
      view.complete
        ? h(
            "section",
            { class: "panel verify-done" },
            h("h2", { text: t("verifyEmail.complete", "All done") }),
            h("p", { text: t("verifyEmail.completeText", "No code is waiting. You can add another address under Profile.") }),
            h("a", { class: "btn btn-secondary", href: "/profile", "data-nav": "", text: t("verifyEmail.manage", "My email addresses") })
          )
        : null,
      ...tiles,
      ui.info ? h("p", { class: "notice notice-ok", role: "status", text: ui.info }) : null,
      ui.error ? h("p", { class: "error-inline", role: "alert", text: ui.error }) : null,
    ].filter((node) => node != null && node !== false);
    main.replaceChildren(...parts);
  }

  async function run(fn) {
    ui.error = "";
    ui.busy = true;
    paint();
    try {
      await fn();
      if (onRefresh) await onRefresh();
    } catch (err) {
      ui.busy = false;
      ui.error = err.message || t("desk.requestFailed", "That did not work.");
      paint();
    }
  }

  paint();
}
