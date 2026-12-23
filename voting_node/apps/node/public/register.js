/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * Passkey registration + identity commitment display (commitment hex only).
 */

import { bindCivicId, bindSmartCard, bindWeb3Wallet, isMfaChallenge, provideMfaEmail, registerEthAccount, removeBoundEmail, removePasskey, setActiveEthAddress, setPrimaryEmail, startEmailRegister, verifyMfaCode } from "./identity-methods.js";
import { renderPinManager } from "./pin-pad.js";
import { atEmailCap, atPasskeyCap, identityCapNote, renderCivicCredentials, renderEmailAccounts, renderEthAccounts, renderPasskeyAccounts } from "./identity-accounts.js";
import { mountSignInPanel, notifySession } from "./signin.js";
import { renderRollPanel, rollErrorText } from "./civic-roll.js";
import { renderProxyPanel } from "./proxy-voting.js";
import { isDeviceVote } from "./ballot-v2.js";
import { errorText } from "./errors.js";
import { parts, t } from "./i18n.js";
import { voterKeys } from "./voter-key.js";

/** What to go on with when the page is drawn anew for somebody who has just registered on it. */
let carried = null;

export async function renderRegister(main, ctx) {
  const {
    h,
    api,
    fill,
    announce,
    wallet,
    loadElections,
    loadMe,
    recordRegistration,
    formatTime,
    electionStateInfo,
    electionRefEquals,
    route,
  } = ctx;

  const [{ elections, source }, me, publicRecord] = await Promise.all([
    loadElections(),
    loadMe(),
    wallet.getPublicRecord().catch(() => null),
  ]);

  const preselect = route.query.get("election") || "";
  const matchPre = electionRefEquals
    ? elections.find((e) => electionRefEquals(e, preselect))
    : elections.find((e) => e.id === preselect);
  const before = carried;
  carried = null;
  const state = {
    busy: false,
    error: "",
    info: before?.info || "",
    record: publicRecord,
    identity: me?.identity || me?.me?.identity || null,
    methodTab: before?.methodTab || "passkey",
    mfa: null,
    pin: null,
    selected:
      elections.find((e) => e.id === before?.selected)?.id ||
      matchPre?.id ||
      elections.find((e) => e.state <= 2)?.id ||
      elections[0]?.id ||
      "",
    acceptedTerms: false,
    passkeyName: publicRecord?.displayName || "",
    prepared: null,
    preparedKey: "",
    prepFailedKey: "",
    preparingKey: "",
    prepError: "",
  };

  // Only what the site offers and what can work on it (src/signInWays.mjs).
  const auth = ctx.hostConfig?.auth || {};
  const offered = ["passkey", auth.emailLogin !== false && "email", auth.web3Login !== false && "web3", auth.smartCardLogin && "smart_card", auth.civicIdRegister && "civic_id"].filter(Boolean);
  if (!offered.includes(state.methodTab)) state.methodTab = offered[0];

  const signInHost = h("div", {
    id: "sign-in-root",
    dataset: {
      heading: t("register.heading"),
      lede: t("register.signInLede", "Use the way that you registered with."),
    },
  });
  const root = h("div", { class: "register-page" });
  // "Your place on the roll" for the selected election (civic-roll.js); kept across paints.
  const rollHost = h("div", { id: "roll-status-root" });
  // "Proxy voting" for the selected election when the clerk turned it on (proxy-voting.js).
  const proxyHost = h("div", { id: "proxy-voting-root" });
  main.replaceChildren(root, signInHost);
  // Whoever is signed in has the way out at the top of every page.
  if (me?.user) signInHost.hidden = true;
  mountSignInPanel(signInHost);

  function passkeyPrepKey() {
    const name = String(state.passkeyName || "voter").trim() || "voter";
    return `${name}|${me?.user ? "session" : "new"}`;
  }

  function passkeyPrefetchAllowed() {
    if (state.methodTab !== "passkey" || state.busy || atPasskeyCap(state.identity)) return false;
    if (!wallet.hasWebAuthn()) return false;
    if (!me?.user && !state.acceptedTerms) return false;
    return true;
  }

  function syncPasskeyCreateButton() {
    const button = document.querySelector("[data-register-passkey]");
    if (!button) return;
    const key = passkeyPrepKey();
    const ready = Boolean(state.prepared && state.preparedKey === key);
    const failed = Boolean(state.prepError && state.prepFailedKey === key);
    const preparing = state.preparingKey === key && !ready;
    const label = button.getAttribute("data-label") || t("register.createPasskey");
    const needsTerms = !me?.user && !state.acceptedTerms;
    if (state.busy) {
      button.disabled = true;
      button.textContent = t("register.waitingAuth");
      return;
    }
    button.disabled = !wallet.hasWebAuthn() || (!needsTerms && !ready && !failed);
    button.textContent = preparing ? t("passkey.preparing", "Preparing passkey…") : label;
  }

  async function prefetchPasskey({ force = false } = {}) {
    if (!passkeyPrefetchAllowed()) return;
    const key = passkeyPrepKey();
    if (force) {
      state.prepFailedKey = "";
      state.prepError = "";
    }
    if (state.prepared && state.preparedKey === key) {
      syncPasskeyCreateButton();
      return;
    }
    if (!force && (state.prepFailedKey === key || state.preparingKey === key)) {
      syncPasskeyCreateButton();
      return;
    }
    state.preparingKey = key;
    syncPasskeyCreateButton();
    const displayName = String(state.passkeyName || "voter").trim() || "voter";
    try {
      const server = await api("/api/auth/passkey/register/begin", {
        method: "POST",
        body: { displayName, handle: displayName, acceptedTerms: true },
      });
      const options = server?.publicKey ? server : server?.options ? server.options : server || {};
      options.displayName = displayName;
      const prepared = await wallet.prepareRegistrationCeremony(options);
      if (passkeyPrepKey() !== key) return;
      state.prepared = prepared;
      state.preparedKey = key;
      state.prepFailedKey = "";
      state.prepError = "";
    } catch (err) {
      if (passkeyPrepKey() !== key) return;
      state.prepared = null;
      state.preparedKey = "";
      state.prepFailedKey = key;
      state.prepError = wallet.webAuthnErrorMessage(err);
      state.error = state.prepError;
    } finally {
      if (state.preparingKey === key) state.preparingKey = "";
    }
    if (passkeyPrepKey() !== key) return;
    const typingName = document.activeElement?.id === "display-name";
    if (typingName) syncPasskeyCreateButton();
    else paint();
  }

  function paint() {
    const rec = state.record;
    const signedIn = Boolean(me?.user);
    const chosen = elections.find((e) => String(e.id) === String(state.selected));
    // A vote on ZkVotingRollupV2 needs a passkey and no PIN; polls and older votes want a PIN.
    const wantsPin = elections.some((e) => e.state <= 2 && !isDeviceVote(e));
    const wantsPasskey = signedIn && !rec && !passkeyIds().length;
    const fold = (key, ...kids) => h("details", { class: "panel register-more" }, h("summary", { text: t(`register.flow.${key}`) }), ...kids);

    const head = h(
      "div",
      { class: "page-head" },
      h("p", { class: "kicker", text: t("register.flow.kicker") }),
      h("h1", { text: t(signedIn ? "register.flow.titleIn" : "register.flow.title") }),
      h("p", { class: "lede", text: t(signedIn ? "register.flow.ledeIn" : "register.flow.lede") }),
    );
    const steps = h("ol", { class: "steps" }, ...["step1", "step2", "step3"].map((key) => h("li", { text: t(`register.flow.${key}`) })));
    const noPasskeys = !wallet.hasWebAuthn()
      ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: wallet.webAuthnUnavailableMessage() }))
      : null;
    const wrong = state.error ? h("div", { class: "notice notice-error", role: "alert" }, h("p", { text: state.error })) : null;
    const said = state.info ? h("div", { class: "notice notice-ok", role: "status" }, h("p", { text: state.info })) : null;
    const terms = h(
      "section",
      { class: "panel terms-agree", "aria-labelledby": "terms-agree-heading" },
      h("h2", { id: "terms-agree-heading", text: t("terms.title", "Terms of Use") }),
      h(
        "p",
        {
          text: t("register.termsWhat", "Please read them first. If this site sends email, you get a copy."),
        }
      ),
      h(
        "label",
        { class: "check-row", for: "reg-accepted-terms" },
        h("input", {
          id: "reg-accepted-terms",
          name: "acceptedTerms",
          type: "checkbox",
          checked: state.acceptedTerms,
          onChange: (event) => {
            state.acceptedTerms = Boolean(event.target.checked);
            prefetchPasskey();
          },
        }),
        h(
          "span",
          {},
          parts(t("register.care.agree", "I agree to the {terms}."), {
            terms: h("a", { href: "/terms", "data-nav": "", text: t("terms.title", "Terms of Use") }),
          })
        )
      )
    );
    const mfa = state.mfa
      ? h(
          "section",
          { class: "panel", "aria-labelledby": "reg-mfa-heading" },
          h("h2", { id: "reg-mfa-heading", text: t("register.codeHeading", "The code from your email") }),
          h("p", {
            text: state.mfa.needsEmail
              ? t("signin.whichEmail", "Which email address shall the code go to?")
              : t("signin.enterCode", "Enter the 6 digits that we sent to {email}.", { email: state.mfa.emailHint || t("signin.yourEmail", "your email") }),
          }),
          state.mfa.needsEmail
            ? h(
                "form",
                { class: "stack", onSubmit: onMfaEmail },
                h(
                  "label",
                  { class: "field", for: "reg-mfa-email" },
                  t("guardian.office.guardianEmail"),
                  h("input", { id: "reg-mfa-email", name: "email", type: "email", required: true })
                ),
                h("div", { class: "toolbar" }, h("button", { class: "btn", type: "submit", text: t("signin.sendCode", "Send code") }))
              )
            : h(
                "form",
                { class: "stack", onSubmit: onMfaVerify },
                h(
                  "label",
                  { class: "field", for: "reg-mfa-code" },
                  t("signin.oneTimeCode", "One-time code"),
                  h("input", {
                    id: "reg-mfa-code",
                    name: "code",
                    class: "otp-input",
                    inputmode: "numeric",
                    maxlength: "6",
                    required: true,
                  })
                ),
                h("div", { class: "toolbar" }, h("button", { class: "btn", type: "submit", text: t("signin.verifyCode", "Check the code") }))
              )
        )
      : null;

    // Ways to show who you are: one form at a time.
    const tabs = offered.length > 1 && h(
      "div",
      { class: "method-tabs", role: "tablist", "aria-label": t("register.identifyHow") },
      ...offered.map((tab) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": state.methodTab === tab ? "true" : "false",
            text:
              tab === "email"
                ? t("guardian.office.guardianEmail")
                : tab === "web3"
                  ? t("register.web3Title")
                  : tab === "smart_card"
                    ? t("identity.smartCard", "Smart card")
                    : tab === "civic_id"
                      ? t("identity.licenseOrPassport", "Licence or passport")
                      : t("register.flow.passkeyTitle"),
            onClick: () => {
              state.methodTab = tab;
              paint();
            },
          }
        )
      )
    );
    const byEmail = state.methodTab === "email"
      ? h(
          "section",
          { class: "panel", "aria-labelledby": "email-heading" },
          h("h2", { id: "email-heading", text: t("register.emailHeading", "Email address") }),
          h(
            "p",
            {
              text: t("register.emailHelp", "You can have up to 5 addresses. Messages go to the main one."),
            }
          ),
          me?.user && state.identity
            ? [
                h("p", { class: "field-hint", text: identityCapNote(state.identity) }),
                renderEmailAccounts(h, state.identity, {
                  busy: state.busy,
                  onPrimary: (row) => onSetPrimaryEmail(row),
                  onRemove: (row) => onRemoveEmail(row),
                }),
              ]
            : null,
          atEmailCap(state.identity)
            ? h("p", { class: "notice notice-warn", text: t("register.emailCap", "You have 5 addresses, and more are not possible. Remove one to add another.") })
            : h(
            "form",
            { class: "stack", onSubmit: onBindEmail },
            h(
              "label",
              { class: "field", for: "reg-email" },
              t("guardian.office.guardianEmail"),
              h("input", {
                id: "reg-email",
                name: "email",
                type: "email",
                autocomplete: "email",
                required: true,
              })
            ),
            h(
              "label",
              { class: "field", for: "reg-email-handle" },
              t("register.publicHandle", "Your name (the election office sees it)"),
              h("input", {
                id: "reg-email-handle",
                name: "handle",
                type: "text",
                autocomplete: "username",
              })
            ),
            h(
              "div",
              { class: "toolbar" },
              h(
                "button",
                {
                  class: "btn",
                  type: "submit",
                  disabled: Boolean(state.busy),
                  text: state.busy ? t("signin.sendingCode", "Sending code…") : t("civicRoll.lost.sendCode"),
                }
              )
            )
          )
        )
      : null;
    const byDocument = state.methodTab === "civic_id"
      ? h(
          "section",
          { class: "panel", "aria-labelledby": "civic-heading" },
          h("h2", { id: "civic-heading", text: t("register.documentHeading", "Driver’s license or passport") }),
          h(
            "p",
            {
              text: t("register.care.documentHash", "This site keeps a fingerprint of the kind, the issuer and the number, never the number itself and never a picture. It does not replace a check by the election office."),
            }
          ),
          h(
            "form",
            { class: "stack", onSubmit: onBindCivic },
            h(
              "label",
              { class: "field", for: "civic-kind" },
              t("identity.document", "Document"),
              h(
                "select",
                { id: "civic-kind", name: "kind", required: true },
                h("option", { value: "drivers_license", text: t("identity.license", "Driver’s licence") }),
                h("option", { value: "passport", text: t("identity.passport", "Passport") })
              )
            ),
            h(
              "label",
              { class: "field", for: "civic-issuer" },
              t("register.issuer", "Issued by (for example US-CA)"),
              h("input", { id: "civic-issuer", name: "issuer", type: "text", required: true })
            ),
            h(
              "label",
              { class: "field", for: "civic-number" },
              t("register.documentNumber", "Document number (only its fingerprint is kept)"),
              h("input", {
                id: "civic-number",
                name: "documentNumber",
                type: "password",
                autocomplete: "off",
                required: true,
              })
            ),
            h(
              "label",
              { class: "field", for: "civic-email" },
              t("register.emailForMfa", "Email address for the code"),
              h("input", { id: "civic-email", name: "email", type: "email", autocomplete: "email" })
            ),
            h(
              "div",
              { class: "toolbar" },
              h(
                "button",
                {
                  class: "btn",
                  type: "submit",
                  disabled: Boolean(state.busy),
                  text: t("register.bindDocument", "Add it and send me a code"),
                }
              )
            )
          )
        )
      : null;
    const byWallet = state.methodTab === "web3"
      ? h(
          "section",
          { class: "panel", "aria-labelledby": "web3-heading" },
          h("h2", { id: "web3-heading", text: t("register.web3Title") }),
          h(
            "p",
            {
              text: t("register.web3Help", "Your wallet signs a message for {brand} that shows the address is yours. Signing costs nothing."),
            }
          ),
          h(
            "form",
            { class: "stack", onSubmit: onBindWeb3 },
            h(
              "div",
              { class: "toolbar" },
              h(
                "button",
                {
                  class: "btn",
                  type: "submit",
                  disabled: Boolean(state.busy),
                  text: state.busy ? t("signin.waitingWallet") : t("register.connectSign"),
                }
              )
            )
          )
        )
      : null;
    const byCard = state.methodTab === "smart_card"
      ? h(
          "section",
          { class: "panel", "aria-labelledby": "card-heading" },
          h("h2", { id: "card-heading", text: t("register.cardTitle") }),
          h(
            "p",
            {
              text: t("register.cardHelp", "This is for test sites: the card is not really checked."),
            }
          ),
          h(
            "form",
            { class: "stack", onSubmit: onBindCard },
            h(
              "label",
              { class: "field", for: "card-fp" },
              t("register.fingerprint"),
              h("input", {
                id: "card-fp",
                name: "fingerprint",
                type: "text",
                spellcheck: "false",
                placeholder: t("register.fingerprintPlaceholder"),
                required: true,
              })
            ),
            h(
              "div",
              { class: "toolbar" },
              h(
                "button",
                {
                  class: "btn",
                  type: "submit",
                  disabled: Boolean(state.busy),
                  text: t("register.bindCard"),
                }
              )
            )
          )
        )
      : null;
    const byPasskey = state.methodTab === "passkey"
      ? h(
          "section",
          { class: "panel", "aria-labelledby": "passkey-heading" },
          h("h2", { id: "passkey-heading", text: t("register.flow.passkeyTitle") }),
          h(
            "p",
            {
              text: rec
                ? rec.staleWrap
                  ? t("register.passkeyStale")
                  : t("register.passkeyThere", "This browser has a passkey of yours already. Another one takes its place here. For a vote that you have registered for with the old one, you need the old one.")
                : t("register.flow.passkeyWhat"),
            }
          ),
          me?.user && state.identity
            ? [
                h("p", { class: "field-hint", text: identityCapNote(state.identity) }),
                renderPasskeyAccounts(h, state.identity, {
                  busy: state.busy,
                  onRemove: (row) => onRemovePasskey(row),
                }),
              ]
            : null,
          atPasskeyCap(state.identity)
            ? h("p", { class: "notice notice-warn", text: t("register.passkeyCap", "You have 5 passkeys, and more are not possible. Remove one to add another.") })
            : h(
            "form",
            {
              class: "stack",
              onSubmit: onCreatePasskey,
            },
            h(
              "label",
              { class: "field", for: "display-name" },
              me?.user ? t("register.authenticatorName") : t("register.yourName", "Your name"),
              h("span", {
                class: "field-hint",
                text: me?.user ? t("register.authenticatorHint") : t("register.yourNameHint", "The election office sees it when it admits you to a vote. It is not public, and nobody can connect it with how you vote."),
              }),
              h("input", {
                id: "display-name",
                name: "displayName",
                type: "text",
                maxlength: "64",
                autocomplete: "username webauthn",
                required: !me?.user,
                value: state.passkeyName || rec?.displayName || "",
                onInput: (event) => {
                  const previous = passkeyPrepKey();
                  state.passkeyName = event.target.value;
                  if (passkeyPrepKey() === previous) return;
                  state.prepared = null;
                  state.preparedKey = "";
                  state.prepFailedKey = "";
                  state.prepError = "";
                  prefetchPasskey();
                },
              })
            ),
            h(
              "div",
              { class: "toolbar" },
              h(
                "button",
                {
                  class: "btn",
                  type: "submit",
                  "data-register-passkey": "",
                  "data-label": rec ? t("register.replacePasskey") : t("register.createPasskey"),
                  disabled: Boolean(
                    state.busy
                    || !wallet.hasWebAuthn()
                    || (
                      (me?.user || state.acceptedTerms)
                      && !(
                        (state.prepared && state.preparedKey === passkeyPrepKey())
                        || (state.prepError && state.prepFailedKey === passkeyPrepKey())
                      )
                    )
                  ),
                  "aria-busy": state.busy ? "true" : "false",
                  text: state.busy
                    ? t("register.waitingAuth")
                    : state.preparingKey === passkeyPrepKey()
                      ? t("passkey.preparing", "Preparing passkey…")
                      : rec
                        ? t("register.replacePasskey")
                        : t("register.createPasskey"),
                }
              )
            )
          )
        )
      : null;
    const commitment = h(
      "section",
      { class: "panel", "aria-labelledby": "commitment-heading" },
      h("h2", { id: "commitment-heading", text: t("register.identityCommitment") }),
      rec
        ? [
            h(
              "p",
              {
                text: t("register.commitmentHelp"),
              }
            ),
            h("p", { class: "field-label", text: t("register.identityCommitment") }),
            h("div", { class: "commitment", id: "commitment-hex", text: rec.identityCommitment }),
            h(
              "div",
              { class: "copy-row" },
              h(
                "button",
                {
                  class: "btn btn-secondary",
                  type: "button",
                  onClick: () => copyText(rec.identityCommitment, t("register.copiedCommitment")),
                  text: t("register.copyCommitment"),
                }
              )
            ),
            h("p", { class: "field-label", text: t("register.localAddress") }),
            h("div", { class: "hex", text: `${rec.address}  ·  ${rec.addressScheme}` }),
            h("p", { class: "field-hint", text: rec.productionAddressNote }),
            rec.staleWrap
              ? h(
                  "p",
                  {
                    class: "notice notice-warn",
                    text: rec.migrationNote || t("register.staleDemoWrap"),
                  }
                )
              : rec.prfSupported
              ? h("p", { text: t("register.prfWrap") })
              : h(
                  "p",
                  {
                    class: "notice notice-warn",
                    text: rec.fallbackNote || t("register.prfFallback"),
                  }
                ),
          ]
        : h("p", { text: t("register.createFirst") })
    );
    const ethereum = h(
      "section",
      { class: "panel", "aria-labelledby": "active-eth-heading" },
      h("h2", { id: "active-eth-heading", text: t("register.activeEthTitle") }),
      h(
        "p",
        {
          text: state.identity?.activeEthAddress
            ? t("register.activeEthSummary", "In use: {address}. Checked addresses: {count}.", { address: state.identity.activeEthAddress, count: state.identity.verifiedEthAddressCount || 0 })
            : t("register.noActiveEth", "No Ethereum address yet. Connect a wallet and sign a message that shows the address is yours."),
        }
      ),
      renderEthAccounts(h, state.identity, {
        busy: state.busy,
        onActive: (row) => onSetActive(row.address),
      }),
      h(
        "form",
        { class: "stack", onSubmit: onRegisterLocalAddress },
        h("p", {
          class: "field-hint",
          text: rec
            ? t("register.helperAddress", "An address that the passkey of this device makes: {address} ({scheme}).", { address: rec.address, scheme: rec.addressScheme })
            : t("register.connectAnother", "Connect a wallet and sign, to add an address."),
        }),
        h(
          "div",
          { class: "toolbar" },
          h("button", { class: "btn btn-secondary", type: "submit", text: t("register.verifyWallet", "Connect and sign") })
        )
      ),
      state.identity?.authMethods?.length
        ? h(
            "p",
            {
              class: "field-hint",
              text: t("register.verifiedMethods", { methods: state.identity.authMethods.map((m) => m.type).join(", ") }),
            }
          )
        : null
    );
    const cards = h(
      "section",
      { class: "panel", "aria-labelledby": "cred-heading" },
      h("h2", { id: "cred-heading", text: t("identity.cardsHeading", "Cards, licences and passports") }),
      h("p", {
        class: "field-hint",
        text: t("register.cardsHelp", "You can add several. The election office looks at each, and can refuse one that has expired."),
      }),
      renderCivicCredentials(h, state.identity, { busy: state.busy }),
      h("p", { class: "field-hint", text: identityCapNote(state.identity) })
    );
    const pin = me?.user
      ? renderPinManager(h, {
          api,
          identity: state.identity,
          ui: state,
          announce,
          busy: state.busy,
          onUpdated: async () => {
            await refreshIdentity();
            paint();
          },
        })
      : h(
          "section",
          { class: "panel", "aria-labelledby": "vote-pin-heading" },
          h("h2", { id: "vote-pin-heading", text: t("pin.title", "Vote PIN") }),
          h("p", {
            text: t("register.pinLater", "When you have an account, you set a PIN of 4 to 8 digits here. For some polls you tap it when you hand in your ballot."),
          })
        );

    // What people come here for.
    const roll = h(
      "section",
      { class: "panel", "aria-labelledby": "roll-heading" },
      h("h2", { id: "roll-heading", text: t("register.flow.rollTitle") }),
      h(
        "p",
        {
          text: t("register.care.rollWhat", "Your device makes a number for the roll that says nothing about you. The election office checks who you are and admits you."),
        }
      ),
      source === "sample"
        ? h("p", { class: "field-hint", text: t("register.sampleList") })
        : null,
      h(
        "form",
        { class: "stack", onSubmit: onSubmitRoll },
        h(
          "label",
          { class: "field", for: "election-select" },
          t("register.election"),
          h(
            "select",
            {
              id: "election-select",
              name: "electionId",
              required: true,
              onChange: (ev) => {
                const other = isDeviceVote(elections.find((e) => String(e.id) === ev.target.value)) !== isDeviceVote(chosen);
                state.selected = ev.target.value;
                if (other) paint();
                refreshRollPanel();
              },
            },
            ...elections.map((election) => {
              const st = electionStateInfo(election.state);
              const opt = h("option", {
                value: election.id,
                text: t("register.electionOption", { title: election.title, state: st.label, cutoff: formatTime(election.cutoffTime) }),
              });
              if (election.id === state.selected) opt.selected = true;
              if (election.state > 2) opt.disabled = true;
              return opt;
            })
          )
        ),
        h(
          "label",
          { class: "choice", for: "attest" },
          h("input", { id: "attest", name: "attest", type: "checkbox", required: true }),
          h(
            "span",
            {
              text: t("register.care.attest", "I ask for a place on the roll of this vote. I know that the election office decides, and that it can ask me for documents."),
            }
          )
        ),
        h(
          "div",
          { class: "toolbar" },
          h(
            "button",
            {
              class: "btn",
              type: "submit",
              disabled: Boolean(state.busy || !(rec || passkeyIds().length)),
              text: t("register.request", "Ask for my place on the roll"),
            }
          )
        )
      ),
      rollHost,
      proxyHost
    );
    const nodeAccount = me?.user
      ? h(
          "section",
          {},
          h("h2", { text: t("register.nodeAccount") }),
          h("p", { text: me.status ? t("register.statusFromMe", { status: me.status }) : t("signin.signedInAs", { handle: me.user.handle || me.user.role || "voter" }) })
        )
      : null;
    const device = rec
      ? h(
          "section",
          {},
          h("h2", { text: t("register.thisDevice") }),
          h(
            "p",
            {
              text: t("register.resetHelp"),
            }
          ),
          h(
            "button",
            {
              class: "btn btn-danger",
              type: "button",
              onClick: onReset,
              text: t("register.resetWallet"),
            }
          )
        )
      : null;

    const ways = [tabs, byEmail, byDocument, byWallet, byCard, byPasskey];
    if (signedIn) {
      fill(
        root,
        head,
        noPasskeys,
        wrong,
        said,
        mfa,
        wantsPasskey ? h("p", { class: "notice notice-warn", text: t("register.flow.needPasskey") }) : null,
        ...(wantsPasskey ? ways : []),
        // The PIN comes first where the chosen poll or vote cannot do without one.
        wantsPin && !isDeviceVote(chosen) ? pin : null,
        roll,
        fold("account", ...(wantsPasskey ? [] : ways), ethereum, cards, wantsPin && !isDeviceVote(chosen) ? null : pin, nodeAccount),
        fold("technical", commitment, device),
      );
    } else {
      fill(root, head, steps, noPasskeys, wrong, said, terms, mfa, ...ways);
    }
    if (state.methodTab === "passkey") prefetchPasskey();
  }

  /** Votes on ZkVotingRollupV2 have an entry for each person and vote that only their device can make. */
  const onDevice = (id) => isDeviceVote(elections.find((e) => String(e.id) === String(id)));
  const passkeyIds = () => (state.identity?.passkeys || []).map((p) => p.credentialId || p.id).filter(Boolean);

  /** What goes on the roll for this person. It asks for the passkey in the turn of the click. */
  async function rollEntry(id) {
    if (!onDevice(id)) return (await wallet.authorizeBallot({ electionId: id, ballotBytes: null })).identityCommitment;
    const [key] = await voterKeys(id, { passkeys: passkeyIds(), make: true });
    state.keyOnlyHere = key.onlyHere;
    return key.entry;
  }

  async function refreshRollPanel() {
    const id = state.selected;
    if (!id || source !== "api" || !(me?.user || me?.me)) {
      rollHost.replaceChildren();
      proxyHost.replaceChildren();
      return;
    }
    try {
      const dto = await api(`/api/elections/${encodeURIComponent(id)}`);
      if (!dto?.me || state.selected !== id) return;
      rollHost.replaceChildren(
        renderRollPanel(h, {
          api,
          electionId: id,
          me: dto.me,
          election: dto,
          formatTime,
          announce,
          getCommitment: () => rollEntry(id),
          onChange: refreshRollPanel,
        })
      );
      const proxyPanel = renderProxyPanel(h, {
        api,
        electionId: id,
        election: dto,
        me: dto.me,
        formatTime,
        announce,
        onChange: refreshRollPanel,
      });
      if (proxyPanel) proxyHost.replaceChildren(proxyPanel);
      else proxyHost.replaceChildren();
    } catch {
      rollHost.replaceChildren();
      proxyHost.replaceChildren();
    }
  }

  async function copyText(value, okMessage) {
    try {
      await navigator.clipboard.writeText(value);
      announce(okMessage);
      state.info = okMessage;
      state.error = "";
      paint();
    } catch {
      state.error = t("register.copyFail");
      paint();
    }
  }

  async function refreshIdentity() {
    try {
      const data = await api("/api/me/identity");
      state.identity = data.identity;
    } catch {
      try {
        const meData = await loadMe();
        state.identity = meData?.identity || meData?.me?.identity || null;
      } catch {
        /* stay */
      }
    }
  }

  /**
   * A visitor who registers here is signed in from then on. The app draws the page anew for them,
   * with the vote PIN and the way onto a roll, which visitors do not get.
   */
  function signedInHere(detail) {
    if (me?.user) return;
    carried = { info: state.info, methodTab: state.methodTab, selected: state.selected };
    notifySession(detail);
  }

  async function applyAuthResult(result, okMessage) {
    if (isMfaChallenge(result)) {
      state.mfa = result;
      state.info = okMessage;
      return;
    }
    state.mfa = null;
    state.identity = result.identity;
    state.info = okMessage;
    signedInHere({ user: result.user, identity: result.identity });
  }

  function requireTerms() {
    if (state.acceptedTerms) return true;
    state.error = t("register.needTerms", "Without the Terms of Use you cannot make an account.");
    paint();
    announce(state.error);
    return false;
  }

  async function onBindEmail(event) {
    event.preventDefault();
    if (state.busy) return;
    const email = event.target.email?.value?.trim();
    const handle = event.target.handle?.value?.trim();
    if (!me?.user && !requireTerms()) return;
    state.busy = true;
    state.error = "";
    state.info = "";
    paint();
    try {
      const result = await startEmailRegister(api, { email, handle, acceptedTerms: true });
      await applyAuthResult(result, t("register.checkEmail", "We have sent you a code by email."));
      announce(state.info);
    } catch (err) {
      state.error = errorText(err, t("register.emailFailed", "That did not work with this email address."));
      announce(state.error);
    } finally {
      state.busy = false;
      paint();
    }
  }

  async function onSetPrimaryEmail(row) {
    if (state.busy || !row?.id) return;
    state.busy = true;
    state.error = "";
    state.info = "";
    paint();
    try {
      const result = await setPrimaryEmail(api, { id: row.id });
      state.identity = result.identity;
      state.info = t("register.primaryNow", "{email} is now your main address.", { email: row.email });
      announce(state.info);
    } catch (err) {
      state.error = errorText(err, t("register.primaryFailed", "The main address could not be changed."));
      announce(state.error);
    } finally {
      state.busy = false;
      paint();
    }
  }

  async function onRemoveEmail(row) {
    if (state.busy || !row?.id) return;
    state.busy = true;
    state.error = "";
    state.info = "";
    paint();
    try {
      const result = await removeBoundEmail(api, row.id);
      state.identity = result.identity;
      state.info = t("register.emailRemoved", "The address is removed.");
      announce(state.info);
    } catch (err) {
      state.error = errorText(err, t("register.emailRemoveFailed", "The address could not be removed."));
      announce(state.error);
    } finally {
      state.busy = false;
      paint();
    }
  }

  async function onRemovePasskey(row) {
    if (state.busy) return;
    const id = row?.credentialId || row?.id;
    if (!id) return;
    state.busy = true;
    state.error = "";
    state.info = "";
    paint();
    try {
      const result = await removePasskey(api, id);
      state.identity = result.identity;
      state.info = t("register.passkeyRemoved", "The passkey is removed.");
      announce(state.info);
    } catch (err) {
      state.error = errorText(err, t("register.passkeyRemoveFailed", "The passkey could not be removed."));
      announce(state.error);
    } finally {
      state.busy = false;
      paint();
    }
  }

  async function onBindCivic(event) {
    event.preventDefault();
    if (state.busy) return;
    if (!requireTerms()) return;
    const kind = event.target.kind?.value;
    const issuer = event.target.issuer?.value?.trim();
    const documentNumber = event.target.documentNumber?.value;
    const email = event.target.email?.value?.trim();
    event.target.documentNumber.value = "";
    state.busy = true;
    state.error = "";
    state.info = "";
    paint();
    try {
      const result = await bindCivicId(api, { kind, issuer, documentNumber, email, acceptedTerms: true });
      await applyAuthResult(result, t("register.documentBound", "Added. Now enter the code from your email."));
      announce(state.info);
    } catch (err) {
      state.error = errorText(err, t("register.documentFailed", "It could not be added."));
      announce(state.error);
    } finally {
      state.busy = false;
      paint();
    }
  }

  async function onMfaEmail(event) {
    event.preventDefault();
    const email = event.target.email?.value?.trim();
    state.busy = true;
    state.error = "";
    try {
      const result = await provideMfaEmail(api, email);
      await applyAuthResult(result, t("register.codeSent", "Code sent."));
    } catch (err) {
      state.error = errorText(err, t("register.codeFailed", "The code could not be sent."));
    } finally {
      state.busy = false;
      paint();
    }
  }

  async function onMfaVerify(event) {
    event.preventDefault();
    const code = event.target.code?.value?.trim();
    state.busy = true;
    state.error = "";
    try {
      const result = await verifyMfaCode(api, code);
      state.mfa = null;
      state.identity = result.identity;
      state.info = t("signin.signedInAs", { handle: result.user?.handle || t("register.someone", "registered") });
      announce(state.info);
      signedInHere({ user: result.user, identity: result.identity });
    } catch (err) {
      state.error = errorText(err, t("register.badCode", "That code is not right."));
    } finally {
      state.busy = false;
      paint();
    }
  }

  async function onBindWeb3(event) {
    event.preventDefault();
    if (state.busy) return;
    if (!requireTerms()) return;
    state.busy = true;
    state.error = "";
    state.info = "";
    paint();
    try {
      const result = await bindWeb3Wallet(api, { acceptedTerms: true });
      await applyAuthResult(
        result,
        t("register.web3Bound"),
      );
      announce(t("register.web3BoundAnnounce"));
    } catch (err) {
      state.error = errorText(err, t("register.web3BindFail"));
      announce(state.error);
    } finally {
      state.busy = false;
      paint();
    }
  }

  async function onBindCard(event) {
    event.preventDefault();
    if (state.busy) return;
    if (!requireTerms()) return;
    const raw = event.target.fingerprint?.value?.trim();
    if (!raw) return;
    const looksPem = raw.includes("-----BEGIN");
    state.busy = true;
    state.error = "";
    state.info = "";
    paint();
    try {
      const result = await bindSmartCard(api, looksPem ? { certificate: raw, acceptedTerms: true } : { fingerprint: raw, acceptedTerms: true });
      await applyAuthResult(result, t("register.cardBound"));
      announce(t("register.cardBoundAnnounce"));
    } catch (err) {
      state.error = errorText(err, t("register.cardFail"));
      announce(state.error);
    } finally {
      state.busy = false;
      paint();
    }
  }

  async function onRegisterLocalAddress(event) {
    event.preventDefault();
    state.busy = true;
    state.error = "";
    try {
      const result = await registerEthAccount(api, { source: "web3" });
      state.identity = result.identity;
      state.info = t("register.walletVerified", "The address is on your account now.");
    } catch (err) {
      state.error = errorText(err, t("register.walletFailed", "The wallet could not be added. Sign in first, then sign the message."));
    } finally {
      state.busy = false;
      paint();
    }
  }

  async function onSetActive(address) {
    state.busy = true;
    state.error = "";
    try {
      const result = await setActiveEthAddress(api, address);
      state.identity = result.identity;
      state.info = t("register.activeNow", { address: result.activeEthAddress });
    } catch (err) {
      state.error = errorText(err, t("register.activeFail"));
    } finally {
      state.busy = false;
      paint();
    }
  }

  async function onCreatePasskey(event) {
    event.preventDefault();
    if (state.busy) return;
    if (!me?.user && !requireTerms()) return;
    const displayName = event.target.displayName?.value?.trim() || state.passkeyName || "voter";
    state.passkeyName = displayName;
    const key = passkeyPrepKey();
    if (!(state.prepared && state.preparedKey === key)) {
      if (state.prepFailedKey === key && state.prepError) {
        state.error = state.prepError;
        announce(state.error);
        prefetchPasskey({ force: true });
        paint();
      }
      return;
    }
    const prepared = state.prepared;
    const election = elections.find((e) => e.id === state.selected);
    let pending;
    try {
      pending = wallet.registerPasskey({
        api,
        displayName,
        jurisdictionId: election?.jurisdictionId || undefined,
        acceptedTerms: true,
        prepared,
        trigger: event.submitter || event.target?.querySelector?.("[data-register-passkey]"),
      });
    } catch (err) {
      if (err?.code !== "PASSKEY_NOT_FOCUSED") {
        state.prepared = null;
        state.preparedKey = "";
      }
      state.error = wallet.webAuthnErrorMessage(err);
      paint();
      announce(state.error);
      return;
    }
    state.prepared = null;
    state.preparedKey = "";
    state.busy = true;
    state.error = "";
    state.info = "";
    announce(t("register.waitingAuthenticator"));
    try {
      const record = await pending;
      state.record = record;
      await refreshIdentity();
      if (record.finishError) {
        state.info = t("register.passkeyCreatedSession", { error: record.finishError });
      } else {
        state.info = t("register.passkeyCreated");
        signedInHere({ method: "passkey" });
      }
      announce(t("register.passkeyCreatedShort"));
    } catch (err) {
      state.error = wallet.webAuthnErrorMessage(err);
      announce(state.error);
    } finally {
      state.busy = false;
      paint();
    }
  }

  async function onSubmitRoll(event) {
    event.preventDefault();
    if (state.busy) return;
    const electionId = event.target.electionId?.value || state.selected;
    if (!state.record && !(onDevice(electionId) && passkeyIds().length)) {
      state.error = t("register.needPasskey");
      paint();
      return;
    }
    if (!electionId) {
      state.error = t("register.selectElection");
      paint();
      return;
    }
    const asked = rollEntry(electionId);
    state.busy = true;
    state.error = "";
    state.info = "";
    state.keyOnlyHere = false;
    announce(t("register.confirmRegister"));
    try {
      const auth = { identityCommitment: await asked };
      paint();
      // Only the commitment goes to the Node. The smart-account address,
      // credential id, signature and userOp hash stay on this device: any of
      // them seen at /register could later be matched against a ballot.
      const body = { identityCommitment: auth.identityCommitment };
      let status = "pending";
      try {
        const res = await api(`/api/elections/${encodeURIComponent(electionId)}/register`, {
          method: "POST",
          body,
        });
        status = res?.status || res?.state || (res?.code === "PENDING_REVIEW" ? "pending" : "registered");
        state.info =
          status === "pending"
            ? t("register.requested", "You have asked for a place on the roll. The election office decides, and you get a message.")
            : t("register.onTheRoll", "You are on the roll. When voting starts, you can vote with this device.");
      } catch (err) {
        if (source === "sample" && err.status) {
          status = "pending";
          state.info = t("register.sampleAuthorized", { error: err.message });
        } else if (err.status) {
          throw err;
        } else {
          status = "pending";
          state.info = t("register.offlineAuthorized", { id: electionId });
        }
      }
      if (state.keyOnlyHere) state.info += ` ${t("vote.device.onlyHere")}`;
      recordRegistration(electionId, { identityCommitment: auth.identityCommitment, status });
      announce(t("register.submitted"));
      refreshRollPanel();
    } catch (err) {
      state.error =
        err.status === 401
          ? t("register.needSession")
          : rollErrorText(err) || t("register.failed");
      announce(state.error);
    } finally {
      state.busy = false;
      paint();
    }
  }

  async function onReset() {
    if (!window.confirm(t("register.resetConfirm"))) {
      return;
    }
    await wallet.resetWallet();
    state.record = null;
    state.info = t("register.walletCleared");
    announce(t("register.walletCleared"));
    paint();
  }

  paint();
  refreshRollPanel();
}
