/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 * Passkey registration + identity commitment display (commitment hex only).
 */

import { brandName } from "./brand.js";
import { bindCivicId, bindSmartCard, bindWeb3Wallet, isMfaChallenge, provideMfaEmail, registerEthAccount, removeBoundEmail, removePasskey, setActiveEthAddress, setPrimaryEmail, startEmailRegister, verifyMfaCode } from "./identity-methods.js";
import { renderPinManager } from "./pin-pad.js";
import { atEmailCap, atPasskeyCap, identityCapNote, renderCivicCredentials, renderEmailAccounts, renderEthAccounts, renderPasskeyAccounts } from "./identity-accounts.js";
import { mountSignInPanel, notifySession } from "./signin.js";
import { renderRollPanel, rollErrorText } from "./civic-roll.js";
import { renderProxyPanel } from "./proxy-voting.js";
import { isDeviceVote } from "./ballot-v2.js";
import { t } from "./i18n.js";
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
    passkeyName: publicRecord?.displayName || "voter",
    prepared: null,
    preparedKey: "",
    prepFailedKey: "",
    preparingKey: "",
    prepError: "",
  };

  const signInHost = h("div", {
    id: "sign-in-root",
    dataset: {
      heading: "Already registered? Sign in",
      lede: "Use email, a bound Ethereum wallet, a smart-card reader, a driver’s license / passport, or a passkey. First-time registration is below. If this site sends email, every path also asks for a one-time code sent to you.",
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
    const label = button.getAttribute("data-label") || "Create passkey";
    const needsTerms = !me?.user && !state.acceptedTerms;
    if (state.busy) {
      button.disabled = true;
      button.textContent = "Waiting for authenticator…";
      return;
    }
    button.disabled = !wallet.hasWebAuthn() || (!needsTerms && !ready && !failed);
    button.textContent = preparing ? "Preparing passkey…" : label;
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
      h("h2", { id: "terms-agree-heading", text: "Terms of Use" }),
      h(
        "p",
        {
          text: "First-time registration records the SHA-256 of the current Terms PDF on your person. If this site sends email, you get that PDF by email.",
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
          "I agree to the ",
          h("a", { href: "/terms", "data-nav": "", text: "Terms of Use" }),
          " (PDF SHA-256 is stored on this person)."
        )
      )
    );
    const mfa = state.mfa
      ? h(
          "section",
          { class: "panel", "aria-labelledby": "reg-mfa-heading" },
          h("h2", { id: "reg-mfa-heading", text: "Email verification code" }),
          h("p", {
            text: state.mfa.needsEmail
              ? "Enter the email that will receive your sign-in code."
              : `Enter the 6-digit code sent to ${state.mfa.emailHint || "your email"}.`,
          }),
          state.mfa.needsEmail
            ? h(
                "form",
                { class: "stack", onSubmit: onMfaEmail },
                h(
                  "label",
                  { class: "field", for: "reg-mfa-email" },
                  "Email",
                  h("input", { id: "reg-mfa-email", name: "email", type: "email", required: true })
                ),
                h("div", { class: "toolbar" }, h("button", { class: "btn", type: "submit", text: "Send code" }))
              )
            : h(
                "form",
                { class: "stack", onSubmit: onMfaVerify },
                h(
                  "label",
                  { class: "field", for: "reg-mfa-code" },
                  "One-time code",
                  h("input", {
                    id: "reg-mfa-code",
                    name: "code",
                    class: "otp-input",
                    inputmode: "numeric",
                    maxlength: "6",
                    required: true,
                  })
                ),
                h("div", { class: "toolbar" }, h("button", { class: "btn", type: "submit", text: "Verify code" }))
              )
        )
      : null;

    // Ways to show who you are: one form at a time.
    const tabs = h(
      "div",
      { class: "method-tabs", role: "tablist", "aria-label": "How you identify" },
      ...["email", "web3", "smart_card", "civic_id", "passkey"].map((tab) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": state.methodTab === tab ? "true" : "false",
            text:
              tab === "email"
                ? "Email"
                : tab === "web3"
                  ? "Web3 wallet"
                  : tab === "smart_card"
                    ? "Smart card"
                    : tab === "civic_id"
                      ? "License / passport"
                      : "Passkey",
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
          h("h2", { id: "email-heading", text: "Email username" }),
          h(
            "p",
            {
              text: "You may bind up to 5 addresses. Exactly one is primary — MFA and Terms PDF use that inbox by default. Sign-in with any bound address still sends the code to that inbox.",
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
            ? h("p", { class: "notice notice-warn", text: "Email cap reached (5). Remove a non-primary address, or switch primary first, before adding another." })
            : h(
            "form",
            { class: "stack", onSubmit: onBindEmail },
            h(
              "label",
              { class: "field", for: "reg-email" },
              "Email",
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
              "Public handle (optional)",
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
                  text: state.busy ? "Sending code…" : "Email me a code",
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
          h("h2", { id: "civic-heading", text: "Driver’s license or passport" }),
          h(
            "p",
            {
              text: "Socially certified photo ID. The Node stores a hash of the document type, issuing jurisdiction, and number — never the image and never the number itself. This desk is not a court-ready identity-verification product.",
            }
          ),
          h(
            "form",
            { class: "stack", onSubmit: onBindCivic },
            h(
              "label",
              { class: "field", for: "civic-kind" },
              "Document",
              h(
                "select",
                { id: "civic-kind", name: "kind", required: true },
                h("option", { value: "drivers_license", text: "Driver’s license" }),
                h("option", { value: "passport", text: "Passport" })
              )
            ),
            h(
              "label",
              { class: "field", for: "civic-issuer" },
              "Issuing jurisdiction (for example US-CA)",
              h("input", { id: "civic-issuer", name: "issuer", type: "text", required: true })
            ),
            h(
              "label",
              { class: "field", for: "civic-number" },
              "Document number (hashed, not stored)",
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
              "Email for MFA",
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
                  text: "Bind ID and send email code",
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
          h("h2", { id: "web3-heading", text: "Web3 wallet" }),
          h(
            "p",
            {
              text: `Sign a ${brandName()} binding message. The address is uniquely yours. After the signature, email MFA still runs.`,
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
                  text: state.busy ? "Waiting for wallet…" : "Connect and sign",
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
          h("h2", { id: "card-heading", text: "Smart card digital ID" }),
          h(
            "p",
            {
              text: "PIV, CAC, or national eID at a reader. A clerk can also attest a card at the desk. This Node demo accepts a certificate fingerprint (kiosk / mock path), then email MFA.",
            }
          ),
          h(
            "form",
            { class: "stack", onSubmit: onBindCard },
            h(
              "label",
              { class: "field", for: "card-fp" },
              "Certificate fingerprint or PEM",
              h("input", {
                id: "card-fp",
                name: "fingerprint",
                type: "text",
                spellcheck: "false",
                placeholder: "0x… or paste PEM",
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
                  text: "Bind smart card",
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
                  ? "This browser still has a v1 passkey wrap. v1 derived the vote identity from the account seed (weaker than the spec). Reset it, then create a new passkey so account and identity use separate PRF domains."
                  : "A passkey wallet is already stored on this browser profile. Creating another one replaces the wrapped seed on this device (and still counts toward the 5-passkey cap if the Node records a new credential)."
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
            ? h("p", { class: "notice notice-warn", text: "Passkey cap reached (5). Remove one on this page or My desk before registering another." })
            : h(
            "form",
            {
              class: "stack",
              onSubmit: onCreatePasskey,
            },
            h(
              "label",
              { class: "field", for: "display-name" },
              "Name for this authenticator (not placed on chain)",
              h("span", {
                class: "field-hint",
                text: "Shown only to your device. The roll stores a commitment, not this label.",
              }),
              h("input", {
                id: "display-name",
                name: "displayName",
                type: "text",
                maxlength: "64",
                autocomplete: "username webauthn",
                value: state.passkeyName || rec?.displayName || "voter",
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
                  "data-label": rec ? "Replace passkey on this device" : "Create passkey",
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
                    ? "Waiting for authenticator…"
                    : state.preparingKey === passkeyPrepKey()
                      ? "Preparing passkey…"
                      : rec
                        ? "Replace passkey on this device"
                        : "Create passkey",
                }
              )
            )
          )
        )
      : null;
    const commitment = h(
      "section",
      { class: "panel", "aria-labelledby": "commitment-heading" },
      h("h2", { id: "commitment-heading", text: "Identity commitment" }),
      rec
        ? [
            h(
              "p",
              {
                text: "This hex is what a registrar inserts into the election Merkle tree. It is not your wallet address and it is not a ballot.",
              }
            ),
            h("p", { class: "field-label", text: "Identity commitment" }),
            h("div", { class: "commitment", id: "commitment-hex", text: rec.identityCommitment }),
            h(
              "div",
              { class: "copy-row" },
              h(
                "button",
                {
                  class: "btn btn-secondary",
                  type: "button",
                  onClick: () => copyText(rec.identityCommitment, "Identity commitment copied."),
                  text: "Copy commitment",
                }
              )
            ),
            h("p", { class: "field-label", text: `${brandName()} local address` }),
            h("div", { class: "hex", text: `${rec.address}  ·  ${rec.addressScheme}` }),
            h("p", { class: "field-hint", text: rec.productionAddressNote }),
            rec.staleWrap
              ? h(
                  "p",
                  {
                    class: "notice notice-warn",
                    text: rec.migrationNote || "This wrap is from an older demo. Reset the device wallet and create a new passkey.",
                  }
                )
              : rec.prfSupported
              ? h("p", { text: "PRF wrap: account material uses salt zk-voting:account:v1; the ZK trapdoor uses salt zk-voting:identity:v1. They are not the same bytes." })
              : h(
                  "p",
                  {
                    class: "notice notice-warn",
                    text: rec.fallbackNote || "PRF was not available. Fallback wrap is weaker than production PRF. The trapdoor still uses a separate HKDF domain from the account seed.",
                  }
                ),
          ]
        : h("p", { text: "Create a passkey to derive the commitment. The trapdoor never appears on this screen." })
    );
    const ethereum = h(
      "section",
      { class: "panel", "aria-labelledby": "active-eth-heading" },
      h("h2", { id: "active-eth-heading", text: "Active Ethereum address" }),
      h(
        "p",
        {
          text: state.identity?.activeEthAddress
            ? `Active: ${state.identity.activeEthAddress}. ${state.identity.verifiedEthAddressCount || 0} address(es) verified internally. Additional wallets must sign a challenge.`
            : "No active Ethereum address yet. Connect a wallet and sign a challenge. Several addresses may be verified; only one can be active.",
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
            ? `This device’s passkey helper address is ${rec.address} (${rec.addressScheme}). Production wallets are verified by signature, not by that demo label.`
            : "Connect a browser wallet and sign to verify another Ethereum address.",
        }),
        h(
          "div",
          { class: "toolbar" },
          h("button", { class: "btn btn-secondary", type: "submit", text: "Verify a wallet (signature)" })
        )
      ),
      state.identity?.authMethods?.length
        ? h(
            "p",
            {
              class: "field-hint",
              text: `Verified methods: ${state.identity.authMethods.map((m) => m.type).join(", ")}.`,
            }
          )
        : null
    );
    const cards = h(
      "section",
      { class: "panel", "aria-labelledby": "cred-heading" },
      h("h2", { id: "cred-heading", text: "Smart cards and driver’s licenses" }),
      h("p", {
        class: "field-hint",
        text: "You may bind several. A civil officer can inspect each one and revoke it if that license or card registration has expired. Automated DMV checks are Future; review is manual today.",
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
          h("h2", { id: "vote-pin-heading", text: "Vote PIN" }),
          h("p", {
            text: "After you identify yourself, set a 4–8 digit PIN on this page. You will tap it on a scrambled phone keypad when you finalize a ballot. Keyboard typing is not allowed.",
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
          text: "You submit an identity commitment. A registrar or clerk of this election’s jurisdiction must approve before you are on the roll. The leaf is never your name or wallet.",
        }
      ),
      source === "sample"
        ? h("p", { class: "field-hint", text: "Election list is the sample calendar until the Node API responds." })
        : null,
      h(
        "form",
        { class: "stack", onSubmit: onSubmitRoll },
        h(
          "label",
          { class: "field", for: "election-select" },
          "Election",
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
                text: `${election.title} — ${st.label} — cutoff ${formatTime(election.cutoffTime)}`,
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
              text: "I am requesting registration for this election. I understand a civil officer must approve, the clerk may still require documents, and this screen will never show a seed phrase or my trapdoor.",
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
              text: "Request registration (civil review)",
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
          h("h2", { text: "Node account" }),
          h("p", { text: me.status ? `Status from /api/me: ${me.status}` : `Signed in as ${me.user.handle || me.user.role || "voter"}.` })
        )
      : null;
    const device = rec
      ? h(
          "section",
          {},
          h("h2", { text: "This device" }),
          h(
            "p",
            {
              text: "Resetting removes the wrapped seed from IndexedDB (wallet record v2). It cannot print the seed because the seed is never kept in plaintext. A new passkey is required afterwards. v1 wraps cannot be migrated; reset is the demo upgrade path.",
            }
          ),
          h(
            "button",
            {
              class: "btn btn-danger",
              type: "button",
              onClick: onReset,
              text: "Reset this device’s passkey wallet",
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
      state.error = "Could not copy. Select the hex and copy it manually.";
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
      state.info = result.message || okMessage;
      return;
    }
    state.mfa = null;
    state.identity = result.identity;
    state.info = okMessage;
    signedInHere({ user: result.user, identity: result.identity });
  }

  function requireTerms() {
    if (state.acceptedTerms) return true;
    state.error = "You must accept the Terms of Use to create an account.";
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
      await applyAuthResult(result, "Check your email for a 6-digit code.");
      announce(state.info);
    } catch (err) {
      state.error = err.message || "Email registration failed.";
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
      state.info = `${row.email} is now your primary email.`;
      announce(state.info);
    } catch (err) {
      state.error = err.message || "Could not set primary email.";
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
      state.info = "Email removed.";
      announce(state.info);
    } catch (err) {
      state.error = err.message || "Could not remove email.";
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
      state.info = "Passkey removed from this person.";
      announce(state.info);
    } catch (err) {
      state.error = err.message || "Could not remove passkey.";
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
      await applyAuthResult(result, "License or passport hashed and bound. Complete the email code.");
      announce(state.info);
    } catch (err) {
      state.error = err.message || "Civic ID bind failed.";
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
      await applyAuthResult(result, "Code sent.");
    } catch (err) {
      state.error = err.message || "Could not send code.";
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
      state.info = `Signed in as ${result.user?.handle || "registered"}.`;
      announce(state.info);
      signedInHere({ user: result.user, identity: result.identity });
    } catch (err) {
      state.error = err.message || "Invalid code.";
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
        "Web3 wallet bound to this person. It is verified internally. If it is your first address it is now active.",
      );
      announce("Web3 wallet bound.");
    } catch (err) {
      state.error = err.message || "Web3 bind failed.";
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
      await applyAuthResult(result, "Smart-card digital ID bound to this person.");
      announce("Smart card bound.");
    } catch (err) {
      state.error = err.message || "Smart-card bind failed.";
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
      state.info = "Wallet signed a challenge. That Ethereum address is now verified internally.";
    } catch (err) {
      state.error = err.message || "Could not verify the wallet. Sign in first, then sign the challenge.";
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
      state.info = `Active Ethereum address is now ${result.activeEthAddress}.`;
    } catch (err) {
      state.error = err.message || "Could not set active address.";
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
    announce("Waiting for the authenticator.");
    try {
      const record = await pending;
      state.record = record;
      await refreshIdentity();
      if (record.finishError) {
        state.info = "Passkey created on this device. The Node did not finish the session: " + record.finishError;
      } else {
        state.info = "Passkey created. Identity commitment is ready. The trapdoor is not displayed.";
        signedInHere({ method: "passkey" });
      }
      announce("Passkey created. Commitment ready.");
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
      state.error = "Create a passkey before submitting to the roll.";
      paint();
      return;
    }
    if (!electionId) {
      state.error = "Select an election.";
      paint();
      return;
    }
    const asked = rollEntry(electionId);
    state.busy = true;
    state.error = "";
    state.info = "";
    state.keyOnlyHere = false;
    announce("Confirm the passkey to authorize registration.");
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
          res?.message ||
          (status === "pending"
            ? `Registration requested for election ${electionId}. A registrar or clerk must approve before you are on the roll.`
            : `Registration accepted by the Node for election ${electionId}. Commitment ${auth.identityCommitment.slice(0, 12)}… was relayed.`);
      } catch (err) {
        if (source === "sample" && err.status) {
          status = "pending";
          state.info = `Passkey authorized. The Node has no live roll for this sample election (${err.message}). A local receipt was stored; the trapdoor is not shown.`;
        } else if (err.status) {
          throw err;
        } else {
          status = "pending";
          state.info = `Passkey authorized locally. The Node at /api/elections/${electionId}/register did not respond, so this device stored a local receipt only.`;
        }
      }
      if (state.keyOnlyHere) state.info += ` ${t("vote.device.onlyHere")}`;
      recordRegistration(electionId, { identityCommitment: auth.identityCommitment, status });
      announce("Registration submitted.");
      refreshRollPanel();
    } catch (err) {
      state.error =
        err.status === 401
          ? "The Node needs a session cookie. Create the passkey again so /api/auth/passkey/register/finish can run, then submit to the roll."
          : rollErrorText(err) || "Registration failed.";
      announce(state.error);
    } finally {
      state.busy = false;
      paint();
    }
  }

  async function onReset() {
    if (!window.confirm("Remove the wrapped passkey wallet from this browser? This cannot show a seed phrase because none exists.")) {
      return;
    }
    await wallet.resetWallet();
    state.record = null;
    state.info = "Device wallet cleared.";
    announce("Device wallet cleared.");
    paint();
  }

  paint();
  refreshRollPanel();
}
