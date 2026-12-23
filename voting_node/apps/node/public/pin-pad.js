/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * Phone keypad (3×3 + 0). Digits only via the pad — keyboard typing is blocked
 * while a pad is on screen so a watcher cannot read a typed pattern.
 */

import { t } from "./i18n.js";

export const STANDARD_PAD = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"];
export const PIN_MIN_LEN = 4;
export const PIN_MAX_LEN = 8;

let pinGuardInstalled = false;

function pinKeyGuard(event) {
  if (typeof document === "undefined") return;
  if (!document.querySelector("[data-pin-pad]")) return;
  if (/^\d$/.test(event.key) || event.key === "Backspace" || event.key === "Delete") {
    event.preventDefault();
    event.stopPropagation();
  }
}

function pinPasteGuard(event) {
  if (typeof document === "undefined") return;
  if (!document.querySelector("[data-pin-pad]")) return;
  event.preventDefault();
  event.stopPropagation();
}

function ensurePinGuard() {
  if (pinGuardInstalled || typeof window === "undefined") return;
  pinGuardInstalled = true;
  window.addEventListener("keydown", pinKeyGuard, true);
  window.addEventListener("paste", pinPasteGuard, true);
}

function dots(value, max = PIN_MAX_LEN) {
  const n = String(value || "").length;
  return `${"●".repeat(n)}${"○".repeat(Math.max(0, PIN_MIN_LEN - n))}`.slice(0, Math.max(n, PIN_MIN_LEN));
}

export function renderPinPad(h, {
  layout = STANDARD_PAD,
  scramble = false,
  value = "",
  minLength = PIN_MIN_LEN,
  maxLength = PIN_MAX_LEN,
  disabled = false,
  labelledBy = "pin-pad-label",
  onChange,
  onConfirm,
  confirmText = t("pin.confirm", "Confirm PIN"),
} = {}) {
  ensurePinGuard();
  const digits = [...(layout || STANDARD_PAD)];
  while (digits.length < 10) digits.push(String(digits.length % 10));
  let current = String(value || "").replace(/\D/g, "").slice(0, maxLength);

  const dotsShown = h("p", { class: "pin-dots", "aria-live": "polite" });
  const countShown = h("p", { class: "visually-hidden" });
  const confirmButton = h("button", {
    type: "button",
    class: "btn",
    text: confirmText,
    onClick: () => {
      if (current.length < minLength || current.length > maxLength) return;
      onConfirm && onConfirm(current);
    },
  });
  const clearButton = h("button", { type: "button", class: "btn btn-secondary", text: t("pin.clear", "Clear"), onClick: () => set("") });

  function show() {
    dotsShown.textContent = current ? dots(current) : "○".repeat(minLength);
    countShown.textContent = current ? t("pin.entered", "{count} digits entered", { count: current.length }) : t("pin.noneEntered", "No digits entered");
    confirmButton.disabled = Boolean(disabled || current.length < minLength);
    clearButton.disabled = Boolean(disabled || !current);
  }

  // The pad shows a tap by itself and at once. If it waited until the page is drawn anew, quick
  // taps would be lost, and the key that was pressed would lose the focus.
  function set(next) {
    current = next;
    show();
    onChange && onChange(current);
  }

  function pushDigit(d) {
    if (disabled) return;
    if (current.length >= maxLength) return;
    set(current + String(d));
  }

  function backspace() {
    if (disabled) return;
    set(current.slice(0, -1));
  }

  show();

  function key(label, opts = {}) {
    return h("button", {
      type: "button",
      class: opts.class || "pin-key",
      "data-digit": opts.digit != null ? String(opts.digit) : undefined,
      disabled: Boolean(disabled || opts.disabled),
      "aria-label": opts.aria || String(label),
      text: String(label),
      onClick: opts.onClick,
    });
  }

  const rows = [
    digits.slice(0, 3),
    digits.slice(3, 6),
    digits.slice(6, 9),
  ];

  return h(
    "div",
    {
      class: "pin-pad",
      "data-pin-pad": "",
      "data-scramble": scramble ? "true" : "false",
      role: "group",
      "aria-labelledby": labelledBy,
    },
    dotsShown,
    countShown,
    ...rows.map((row) =>
      h(
        "div",
        { class: "pin-row" },
        ...row.map((d) =>
          key(d, {
            digit: d,
            aria: t("pin.digit", "Digit {digit}", { digit: d }),
            onClick: () => pushDigit(d),
          })
        )
      )
    ),
    h(
      "div",
      { class: "pin-row pin-row-zero" },
      h("span", { class: "pin-key pin-key-spacer", "aria-hidden": "true" }),
      key(digits[9], {
        digit: digits[9],
        aria: t("pin.digit", "Digit {digit}", { digit: digits[9] }),
        onClick: () => pushDigit(digits[9]),
      }),
      key("⌫", {
        class: "pin-key pin-key-back",
        aria: t("pin.deleteLast", "Delete last digit"),
        onClick: backspace,
      })
    ),
    h(
      "div",
      { class: "toolbar pin-pad-actions" },
      confirmButton,
      clearButton
    ),
    scramble
      ? h("p", {
          class: "field-hint",
          text: t("pin.care.shuffled", "The digits change places each time, so that nobody who looks on can copy where you tap."),
        })
      : h("p", {
          class: "field-hint",
          text: t("pin.care.tap", "Tap the digits here; the keyboard does not work for them, so that nobody can record it."),
        })
  );
}

export function renderPinManager(h, {
  api,
  identity,
  ui,
  announce,
  onUpdated,
  busy,
} = {}) {
  const pinUi = ui.pin || (ui.pin = {
    digits: "",
    confirmDigits: "",
    currentDigits: "",
    keypad: null,
    currentKeypad: null,
    loadingSetup: false,
    loadingCurrent: false,
    error: "",
    info: "",
    mfa: null,
    forgotEmail: "",
    busy: false,
  });
  // Between two answers of the Node only this part of the page changes, so only it is drawn anew.
  // `pinUi.redraw` belongs to the one on the page now; an answer may come after a later drawing.
  const redraw = () => pinUi.redraw();

  const bound = Boolean(identity?.pinBound);
  const resetGranted = Boolean(identity?.pinResetGranted);
  const locked = Boolean(busy || pinUi.busy);

  async function run(fn) {
    pinUi.error = "";
    pinUi.info = "";
    pinUi.busy = true;
    try {
      await fn();
    } catch (err) {
      pinUi.error = err.message || t("pin.failed", "That did not work with the PIN.");
      announce && announce(pinUi.error);
    } finally {
      pinUi.busy = false;
      onUpdated && (await onUpdated());
    }
  }

  async function loadKeypad(purpose, field) {
    try {
      pinUi[field] = await api("/api/me/pin/keypad", { method: "POST", body: { purpose } });
    } catch {
      pinUi[field] = { layout: STANDARD_PAD, scramble: purpose === "vote" || purpose === "verify" };
    }
    redraw();
  }

  if (bound && !resetGranted && !pinUi.currentKeypad && !pinUi.loadingCurrent) {
    pinUi.loadingCurrent = true;
    loadKeypad("verify", "currentKeypad").finally(() => {
      pinUi.loadingCurrent = false;
    });
  }
  if (!pinUi.keypad && !pinUi.loadingSetup) {
    pinUi.loadingSetup = true;
    loadKeypad("setup", "keypad").finally(() => {
      pinUi.loadingSetup = false;
    });
  }

  const setupPad = renderPinPad(h, {
    layout: pinUi.keypad?.layout || STANDARD_PAD,
    scramble: false,
    value: pinUi.digits,
    disabled: locked,
    labelledBy: "vote-pin-heading",
    confirmText: pinUi.confirmDigits ? t("pin.save", "Save PIN") : t("pin.next", "Continue"),
    onChange: (next) => {
      pinUi.digits = next;
    },
    onConfirm: (pin) => {
      if (!pinUi.confirmDigits) {
        pinUi.confirmDigits = pin;
        pinUi.digits = "";
        pinUi.info = t("pin.again", "Enter the same PIN again to confirm.");
        redraw();
        return;
      }
      if (pin !== pinUi.confirmDigits) {
        pinUi.error = t("pin.differs", "That was another PIN. Try again.");
        pinUi.digits = "";
        pinUi.confirmDigits = "";
        redraw();
        return;
      }
      run(async () => {
        await api("/api/me/pin", {
          method: "POST",
          body: {
            pin,
            confirmPin: pinUi.confirmDigits,
            currentPin: resetGranted ? undefined : pinUi.currentDigits || undefined,
          },
        });
        pinUi.digits = "";
        pinUi.confirmDigits = "";
        pinUi.currentDigits = "";
        pinUi.info = t("pin.saved", "Your vote PIN is saved. You need it when you hand in a ballot.");
        announce && announce(pinUi.info);
      });
    },
  });

  const changeCurrent = bound && !resetGranted
    ? renderPinPad(h, {
        layout: pinUi.currentKeypad?.layout || STANDARD_PAD,
        scramble: Boolean(pinUi.currentKeypad?.scramble),
        value: pinUi.currentDigits,
        disabled: locked,
        labelledBy: "vote-pin-current-label",
        confirmText: t("pin.useCurrent", "Use this PIN"),
        onChange: (next) => {
          pinUi.currentDigits = next;
        },
        onConfirm: (pin) => {
          pinUi.currentDigits = pin;
          pinUi.info = t("pin.currentTaken", "Now the new PIN.");
          redraw();
        },
      })
    : null;

  const section = h(
    "section",
    { class: "panel pin-panel", "aria-labelledby": "vote-pin-heading" },
    h("h2", { id: "vote-pin-heading", text: t("pin.title", "Vote PIN") }),
    h("p", {
      text: bound
        ? t("pin.care.isSet", "Your vote PIN is set. You can change it at any time. If you forget it, you get a code by email and set a new one.")
        : t("pin.care.setNow", "Set a PIN of 4 to 8 digits now. You tap it when you hand in a ballot. The site does not keep the PIN itself, only a fingerprint of it."),
    }),
    pinUi.error ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: pinUi.error })) : null,
    pinUi.info ? h("p", { class: "field-hint", text: pinUi.info }) : null,
    pinUi.mfa
      ? h(
          "form",
          {
            class: "stack",
            onSubmit: (event) => {
              event.preventDefault();
              const code = event.target.code?.value?.trim();
              run(async () => {
                const result = await api("/api/auth/mfa/verify", { method: "POST", body: { code } });
                pinUi.mfa = null;
                pinUi.info = result.pinResetGranted
                  ? t("pin.emailConfirmed", "Your address is confirmed. Now the new PIN.")
                  : t("pin.signedIn", "Signed in.");
              });
            },
          },
          h("p", { text: pinUi.mfa.message || t("signin.enterCode", "Enter the 6 digits that we sent to {email}.", { email: pinUi.mfa.emailHint || t("signin.yourEmail", "your email") }) }),
          h(
            "label",
            { class: "field", for: "pin-reset-otp" },
            t("signin.oneTimeCode", "One-time code"),
            h("input", {
              id: "pin-reset-otp",
              name: "code",
              class: "otp-input",
              inputmode: "numeric",
              maxlength: "6",
              required: true,
            })
          ),
          h("div", { class: "toolbar" }, h("button", { class: "btn", type: "submit", text: t("signin.verifyCode", "Check the code") }))
        )
      : null,
    !pinUi.mfa && bound && !resetGranted
      ? [
          h("h3", { id: "vote-pin-current-label", text: t("pin.current", "Current PIN") }),
          changeCurrent,
          h("h3", { text: t("pin.new", "New PIN") }),
        ]
      : null,
    !pinUi.mfa ? setupPad : null,
    !pinUi.mfa
      ? h(
          "div",
          { class: "toolbar" },
          h("button", {
            type: "button",
            class: "btn btn-secondary",
            disabled: locked,
            text: t("pin.forgot", "Forgot it? Send me a code"),
            onClick: () =>
              run(async () => {
                const result = identity?.personId || identity?.pinBound
                  ? await api("/api/me/pin/forgot", { method: "POST", body: {} })
                  : await api("/api/pin/forgot", { method: "POST", body: { email: pinUi.forgotEmail } });
                pinUi.mfa = result;
                pinUi.info = result.message || t("pin.checkEmail", "We have sent you a code by email.");
              }),
          })
        )
      : null,
    identity?.pinSetAt
      ? h("p", { class: "field-hint", text: t("pin.lastSet", "Set {when}.", { when: String(identity.pinSetAt).slice(0, 10) }) })
      : null
  );
  pinUi.redraw = () => section.replaceWith(renderPinManager(h, { api, identity, ui, announce, onUpdated, busy }));
  return section;
}
