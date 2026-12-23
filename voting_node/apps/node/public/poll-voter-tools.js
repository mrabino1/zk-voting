/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 *
 * Voter-side tools for a token poll: wallet picker, network check, a path to
 * sign on another device / a Safe / a hardware wallet, a downloadable and
 * printable receipt, the SignalVotesWrapper wrap/unwrap steps, and phone help.
 * The Node never sends a transaction; every transaction here is the voter's.
 */

import { contestFacts } from "./contests.js";
import { t } from "./i18n.js";
import {
  chainName,
  combineSafeSignatures,
  delegateBySigCall,
  discoverWallets,
  encodeCall,
  ensureChain,
  formatUnitsPlain,
  isAddressLike,
  isHexSignature,
  parseUnits,
  pollReceiptFile,
  readWrapper,
  safeMessageTypedData,
  sendTx,
  typedDataJson,
  waitForTx,
  walletDeepLinks,
  walletTypedData,
} from "./poll-wallet.js";
import { present } from "./nodes.js";

function errorNote(h, err) {
  return h("p", { class: "notice notice-error", role: "alert", text: err?.message || String(err) });
}

function pickChoiceLabels(poll, ids) {
  return ids.map((id) => {
    const row = (poll?.options || []).find((o) => o.id === id);
    if (id === "abstain") return t("polls.abstain");
    return row ? row.label : String(id);
  });
}

/** Format 2: "prompt: labels" for each answer. */
function answerLines(poll, answers) {
  return (answers || []).map((a) => {
    const q = (poll?.questions || []).find((row) => row.id === a.questionId) || { options: [], prompt: a.questionId };
    const labels = pickChoiceLabels({ options: q.options }, a.choices || []).map((label, i) =>
      a.shares && a.shares.length ? `${label} (${a.shares[i]})` : label
    );
    return `${q.prompt}: ${labels.join(", ")}`;
  });
}

/* ---------- wallets ---------- */

/**
 * Find wallets (EIP-6963, then window.ethereum). One wallet connects at
 * once; several show a picker in `pickerMount`. Fills `session`.
 */
export async function connectWithPicker(h, pickerMount, session) {
  const wallets = await discoverWallets();
  if (!wallets.length) {
    const err = new Error(`${t("polls.noWallet")} ${t("polls.noWalletNext")}`);
    err.code = "NO_WALLET";
    throw err;
  }
  let wallet = wallets[0];
  if (wallets.length > 1) {
    wallet = await new Promise((resolve) => {
      pickerMount.replaceChildren(
        h(
          "div",
          { class: "poll-wallet-picker", role: "group", "aria-label": t("polls.pickWallet"), "data-testid": "poll-wallet-picker" },
          h("p", { class: "field-hint", text: t("polls.pickWalletHint") }),
          ...wallets.map((w) =>
            h(
              "button",
              { type: "button", class: "btn btn-secondary poll-wallet-choice", onClick: () => resolve(w) },
              w.icon ? h("img", { src: w.icon, alt: "", width: "20", height: "20" }) : null,
              h("span", { text: w.name })
            )
          )
        )
      );
    });
    pickerMount.replaceChildren();
  }
  const accounts = await wallet.provider.request({ method: "eth_requestAccounts" });
  const address = Array.isArray(accounts) ? accounts[0] : null;
  if (!address) throw new Error(t("polls.noWallet"));
  session.provider = wallet.provider;
  session.walletName = wallet.name;
  session.address = address;
  return address;
}

const CHAIN_COPY = {
  CHAIN_UNKNOWN: "polls.chainUnknown",
  CHAIN_REJECTED: "polls.chainRejected",
  CHAIN_SWITCH_UNSUPPORTED: "polls.chainUnsupported",
  CHAIN_MISMATCH: "polls.chainMismatch",
};

/** Check eth_chainId against the poll's token chain; ask the wallet to switch. */
export async function ensurePollChain(session, poll, onSwitching) {
  if (!session?.provider) throw new Error(t("polls.noWallet"));
  const chain = chainName(poll.tokenChainId);
  try {
    const current = await session.provider.request({ method: "eth_chainId" });
    if (Number(BigInt(current)) !== Number(poll.tokenChainId) && onSwitching) onSwitching(t("polls.chainSwitching", { chain }));
    return await ensureChain(session.provider, poll.tokenChainId);
  } catch (err) {
    const key = CHAIN_COPY[err?.code];
    if (key) throw new Error(t(key, { chain }));
    throw err;
  }
}

function txError(err) {
  if (err?.code === "TX_REVERTED") return new Error(t("polls.txReverted"));
  if (err?.code === "TX_TIMEOUT") return new Error(t("polls.txTimeout"));
  return err;
}

/** delegate(self) on the poll token, after the network check. Returns the tx hash. */
export async function sendDelegate(h, session, poll, status) {
  return sendDelegateTo(h, session, { chainId: poll.tokenChainId, token: poll.token, delegatee: session.address }, status);
}

/** delegate(delegatee) paid by the connected holder. Returns the tx hash. */
export async function sendDelegateTo(h, session, { chainId, token, delegatee }, status) {
  await ensurePollChain(session, { tokenChainId: chainId }, (msg) => status.replaceChildren(h("p", { text: msg })));
  return sendTx(session.provider, {
    from: session.address,
    to: token,
    data: encodeCall("delegate", delegatee),
  });
}

/**
 * Gasless delegation: the connected holder signs the token's own
 * Delegation(delegatee, nonce, expiry) and the Node queues it. No transaction.
 */
export async function signGaslessDelegation(h, ctx, session, { chainId, delegatee }, status) {
  await ensurePollChain(session, { tokenChainId: chainId }, (msg) => status.replaceChildren(h("p", { text: msg })));
  const q = new URLSearchParams({ holder: session.address, delegatee });
  const typed = await ctx.api(`/api/delegates/delegation-typed-data?${q}`);
  const signature = await session.provider.request({
    method: "eth_signTypedData_v4",
    params: [session.address, JSON.stringify(walletTypedData(typed.typedData))],
  });
  return ctx.api("/api/delegates/delegations", {
    method: "POST",
    body: { holder: session.address, delegatee, nonce: typed.nonce, expiry: typed.expiry, signature },
  });
}

/**
 * Send one queued delegateBySig from the connected wallet; the sender pays the gas.
 * The calldata is built here from the signed fields, never taken from the server,
 * and goes to the host token the page already knows.
 */
export async function submitQueuedDelegation(h, session, { chainId, token, entry }, status) {
  await ensurePollChain(session, { tokenChainId: chainId }, (msg) => status.replaceChildren(h("p", { text: msg })));
  const hash = await sendTx(session.provider, { from: session.address, to: token, data: delegateBySigCall(entry) });
  status.replaceChildren(h("p", { text: t("delegates.txSent", { hash }) }));
  try {
    await waitForTx(session.provider, hash);
  } catch (err) {
    throw txError(err);
  }
  return hash;
}

/**
 * Poll page, erc20_votes in the ANNOUNCED window: a link to the delegate
 * directory and a gasless "delegate to myself" (signed now, submitted by anyone).
 * Returns null otherwise.
 */
export function pollDelegationTools(h, ctx, poll, session) {
  if (poll?.weightSource !== "erc20_votes" || poll.state !== "ANNOUNCED") return null;
  const picker = h("div");
  const status = h("div", { "data-testid": "poll-gasless-status" });
  return h(
    "div",
    { class: "poll-delegation-tools", "data-testid": "poll-delegation-tools" },
    h("p", { text: t("delegates.pollLede") }),
    h(
      "p",
      { class: "cluster" },
      h("a", {
        class: "btn btn-secondary",
        href: `/delegates?poll=${encodeURIComponent(poll.id)}`,
        "data-nav": "",
        "data-testid": "poll-choose-delegate",
        text: t("delegates.chooseDelegate"),
      }),
      h("button", {
        type: "button",
        class: "btn btn-secondary",
        "data-testid": "poll-delegate-gasless",
        text: t("delegates.selfGasless"),
        onClick: async () => {
          try {
            if (!session.address) await connectWithPicker(h, picker, session);
            await signGaslessDelegation(h, ctx, session, { chainId: poll.tokenChainId, delegatee: session.address }, status);
            status.replaceChildren(
              h("p", { role: "status", text: t("delegates.gaslessDone") }),
              h("p", {}, h("a", { href: `/delegates/${encodeURIComponent(session.address)}`, "data-nav": "", text: t("delegates.viewQueue") }))
            );
          } catch (err) {
            status.replaceChildren(errorNote(h, err));
          }
        },
      })
    ),
    picker,
    status
  );
}

/** Sign the ballot with the connected wallet, after the network check. */
export async function signWithWallet(h, session, poll, typed, status) {
  await ensurePollChain(session, poll, (msg) => status.replaceChildren(h("p", { text: msg })));
  return session.provider.request({
    method: "eth_signTypedData_v4",
    params: [session.address, JSON.stringify(walletTypedData(typed))],
  });
}

/* ---------- receipt ---------- */

/** "25 TEST", with the base units when they differ. */
function tokenAmount(raw, poll) {
  if (raw == null || !/^\d+$/.test(String(raw))) return "—";
  const units = formatUnitsPlain(String(raw), Number(poll?.decimals || 0));
  const text = poll?.tokenSymbol ? `${units} ${poll.tokenSymbol}` : units;
  return units === String(raw) ? text : `${text} (${raw} ${t("polls.baseUnits")})`;
}

function download(name, text, type = "application/json") {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function printReceipt() {
  const body = document.body;
  body.classList.add("print-poll-receipt");
  const done = () => body.classList.remove("print-poll-receipt");
  globalThis.addEventListener?.("afterprint", done, { once: true });
  globalThis.print?.();
  setTimeout(done, 1500);
}

/** Prefill the lookup form with this address and bring it into view. */
function goToLookup(address) {
  const input = document.getElementById("poll-lookup-address");
  if (input) input.value = address || "";
  document.getElementById("poll-lookup")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  input?.focus?.();
}

export function richReceiptView(h, { poll, receipt, choices, sig, typed, digest, cast }) {
  const choiceLabels = choices ? pickChoiceLabels(poll, choices) : null;
  const file = pollReceiptFile({
    poll,
    voter: receipt.voter,
    choices,
    choiceLabels,
    sig,
    typed,
    digest,
    cast,
    origin: globalThis.location?.origin || null,
  });
  const name = `poll-receipt-${String(poll?.id || "poll").slice(0, 8)}-${String(receipt.voter || "").slice(2, 10)}.json`;
  return h(
    "section",
    { class: "contest-panel poll-receipt", "data-testid": "poll-receipt" },
    h("h2", { text: t("polls.receiptTitle") }),
    h("p", { text: t("polls.receiptNote") }),
    contestFacts(h, [
      { label: t("polls.receiptPoll"), value: poll?.title ? `${poll.title} (${poll.id})` : String(poll?.id || "—") },
      { label: t("polls.receiptPollHash"), value: poll?.pollParamsHash || "—" },
      { label: t("polls.address"), value: receipt.voter || "—" },
      choiceLabels ? { label: t("polls.receiptChoice"), value: choiceLabels.join(" → ") } : null,
      { label: t("polls.provisional"), value: tokenAmount(receipt.provisionalWeight, poll) },
      { label: "voteBlock", value: String(receipt.voteBlock ?? "—") },
      { label: "digest", value: receipt.ballotDigest || "—" },
      sig ? { label: t("polls.receiptSignature"), value: sig } : null,
    ]),
    h("p", { class: "field-hint", text: t("polls.receiptKeep") }),
    h(
      "p",
      { class: "cluster poll-receipt-actions" },
      h("button", {
        type: "button",
        class: "btn",
        "data-testid": "poll-receipt-download",
        text: t("polls.receiptDownload"),
        onClick: () => download(name, `${JSON.stringify(file, null, 2)}\n`),
      }),
      h("button", {
        type: "button",
        class: "btn btn-secondary",
        "data-testid": "poll-receipt-print",
        text: t("polls.receiptPrint"),
        onClick: printReceipt,
      }),
      h("a", {
        href: "#poll-lookup",
        "data-testid": "poll-receipt-lookup",
        text: t("polls.receiptLookup"),
        onClick: (ev) => {
          ev.preventDefault();
          goToLookup(receipt.voter);
        },
      })
    )
  );
}

/* ---------- other device / Safe / hardware ---------- */

async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
    const was = button.textContent;
    button.textContent = t("polls.otherCopied");
    setTimeout(() => {
      button.textContent = was;
    }, 1500);
  } catch {
    /* clipboard blocked: the text area is selectable */
  }
}

function jsonBlock(h, json, fileName, testid) {
  const area = h("textarea", {
    class: "poll-typed-json",
    readonly: true,
    rows: "10",
    spellcheck: "false",
    "data-testid": testid,
    value: json,
  });
  const copy = h("button", { type: "button", class: "btn btn-secondary", text: t("polls.otherCopy") });
  copy.addEventListener("click", () => copyText(json, copy));
  return h(
    "div",
    { class: "poll-typed-block" },
    area,
    h(
      "p",
      { class: "cluster" },
      copy,
      h("button", {
        type: "button",
        class: "btn btn-secondary",
        text: t("polls.otherDownloadJson"),
        onClick: () => download(fileName, `${json}\n`),
      })
    )
  );
}

/**
 * Sign elsewhere and paste the signature. The Node checks an EOA signature
 * first, then ERC-1271 on the address (a Safe or another contract wallet).
 */
export function otherDevicePanel(h, ctx, poll, { getChoices, session, onCast }) {
  const out = h("div", { "data-testid": "poll-other-out" });
  const status = h("div", { "data-testid": "poll-other-status" });
  const addressInput = h("input", {
    id: "poll-other-address",
    name: "voter",
    spellcheck: "false",
    autocomplete: "off",
    placeholder: "0x…",
  });
  let prepared = null;

  function safeSection(typed) {
    const safeTyped = safeMessageTypedData({ chainId: poll.tokenChainId, safe: prepared.voter, digest: prepared.digest });
    const json = JSON.stringify(safeTyped, null, 2);
    const owners = [];
    const ownerInput = h("input", { spellcheck: "false", autocomplete: "off", placeholder: "0x…", "aria-label": t("polls.safeOwner") });
    const ownerSig = h("input", { spellcheck: "false", autocomplete: "off", placeholder: "0x…", "aria-label": t("polls.safeOwnerSig") });
    const count = h("p", { class: "field-hint", "data-testid": "poll-safe-count", text: t("polls.safeOwners", { n: "0" }) });
    const safeStatus = h("div");
    function addOwner(owner, sig) {
      try {
        const combined = combineSafeSignatures([...owners, { owner, sig }]);
        owners.push({ owner, sig });
        prepared.sigInput.value = combined;
        count.textContent = t("polls.safeOwners", { n: String(owners.length) });
        safeStatus.replaceChildren();
      } catch {
        safeStatus.replaceChildren(errorNote(h, new Error(t("polls.otherBadSig"))));
      }
    }
    return h(
      "details",
      { class: "poll-safe", "data-testid": "poll-safe" },
      h("summary", { text: t("polls.safeToggle") }),
      h("p", { text: t("polls.otherHowSafe") }),
      h("h4", { text: t("polls.safeMessage") }),
      jsonBlock(h, json, `safe-message-${String(poll.id).slice(0, 8)}.json`, "poll-safe-json"),
      h(
        "p",
        {},
        h("button", {
          type: "button",
          class: "btn btn-secondary",
          text: t("polls.safeSignHere"),
          onClick: async () => {
            try {
              if (!session.provider) {
                const picker = h("div");
                safeStatus.replaceChildren(picker);
                await connectWithPicker(h, picker, session);
              }
              await ensurePollChain(session, poll, (msg) => safeStatus.replaceChildren(h("p", { text: msg })));
              const sig = await session.provider.request({
                method: "eth_signTypedData_v4",
                params: [session.address, json],
              });
              addOwner(session.address, sig);
            } catch (err) {
              safeStatus.replaceChildren(errorNote(h, err));
            }
          },
        })
      ),
      h("label", { class: "field-label", text: t("polls.safeOwner") }, ownerInput),
      h("label", { class: "field-label", text: t("polls.safeOwnerSig") }, ownerSig),
      h("button", {
        type: "button",
        class: "btn btn-secondary",
        text: t("polls.safeAddOwner"),
        onClick: () => {
          if (!isAddressLike(ownerInput.value)) {
            safeStatus.replaceChildren(errorNote(h, new Error(t("polls.otherBadAddress"))));
            return;
          }
          addOwner(ownerInput.value.trim(), ownerSig.value.trim());
          ownerInput.value = "";
          ownerSig.value = "";
        },
      }),
      count,
      safeStatus
    );
  }

  async function prepare() {
    const voter = addressInput.value.trim();
    if (!isAddressLike(voter)) throw new Error(t("polls.otherBadAddress"));
    const picked = getChoices();
    // Format 2 polls answer per question; the selection travels in the body.
    const answersMode = Number(poll.ballotFormat) === 2;
    const typed = answersMode
      ? await ctx.api(`/api/polls/${encodeURIComponent(poll.id)}/typed-data`, {
          method: "POST",
          body: { address: voter, answers: picked },
        })
      : await ctx.api(
          `/api/polls/${encodeURIComponent(poll.id)}/typed-data?address=${encodeURIComponent(voter)}&choices=${encodeURIComponent(picked.join(","))}`
        );
    const sigInput = h("textarea", {
      id: "poll-other-signature",
      rows: "3",
      spellcheck: "false",
      placeholder: "0x…",
      "data-testid": "poll-other-signature",
    });
    prepared = { voter, picked, typed, digest: typed.digest, sigInput };
    const json = typedDataJson(typed.typedData);
    out.replaceChildren(...present(
      h("p", { text: t("polls.otherStep2") }),
      contestFacts(h, [
        { label: t("polls.address"), value: voter },
        {
          label: t("polls.receiptChoice"),
          value: answersMode ? answerLines(poll, picked).join(" · ") : pickChoiceLabels(poll, picked).join(" → "),
        },
        { label: t("polls.chain"), value: chainName(poll.tokenChainId) },
        typed.digest ? { label: t("polls.otherDigest"), value: typed.digest } : null,
        typed.domainHash ? { label: t("polls.otherDomainHash"), value: typed.domainHash } : null,
        typed.messageHash ? { label: t("polls.otherMessageHash"), value: typed.messageHash } : null,
      ]),
      jsonBlock(h, json, `poll-message-${String(poll.id).slice(0, 8)}.json`, "poll-typed-json"),
      h("p", { class: "field-hint", text: t("polls.otherHowHardware") }),
      typed.digest ? safeSection(typed) : null,
      h("p", { text: t("polls.otherStep3") }),
      h("label", { class: "field-label", for: "poll-other-signature", text: t("polls.otherSignature") }),
      sigInput,
      h("p", { class: "field-hint", text: t("polls.otherExpires") }),
      h("button", {
        type: "button",
        class: "btn",
        "data-testid": "poll-other-submit",
        text: t("polls.otherSubmit"),
        onClick: async () => {
          status.replaceChildren(h("p", { text: t("common.loading") }));
          try {
            const sig = sigInput.value.trim();
            if (!isHexSignature(sig)) throw new Error(t("polls.otherBadSig"));
            const cast = await ctx.api(`/api/polls/${encodeURIComponent(poll.id)}/ballots`, {
              method: "POST",
              body: { voter, ...(answersMode ? { answers: picked } : { choices: picked }), sig, issuedAt: typed.issuedAt },
            });
            status.replaceChildren();
            onCast({
              cast,
              choices: answersMode ? answerLines(poll, picked) : picked,
              sig,
              typed: typed.typedData,
              digest: typed.digest,
              voter,
            });
          } catch (err) {
            status.replaceChildren(errorNote(h, err));
          }
        },
      }),
      status
    ));
  }

  return h(
    "details",
    { class: "poll-other", id: "poll-other", "data-testid": "poll-other" },
    h("summary", { text: t("polls.otherTitle") }),
    h("p", { text: t("polls.otherLede") }),
    h("p", { text: t("polls.otherStep1") }),
    h("label", { class: "field-label", for: "poll-other-address", text: t("polls.address") }),
    addressInput,
    h("p", {}, h("button", {
      type: "button",
      class: "btn btn-secondary",
      "data-testid": "poll-other-prepare",
      text: t("polls.otherPrepare"),
      onClick: async () => {
        try {
          await prepare();
        } catch (err) {
          out.replaceChildren(errorNote(h, err));
        }
      },
    })),
    out
  );
}

/* ---------- phone ---------- */

async function qrSvg(text) {
  const { encodeQr } = await import("/vendor/qr.js");
  const qr = encodeQr(text);
  const n = qr.size;
  const quiet = 4;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${n + quiet * 2} ${n + quiet * 2}`);
  svg.setAttribute("width", "176");
  svg.setAttribute("height", "176");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", text);
  const bg = document.createElementNS(ns, "rect");
  bg.setAttribute("width", String(n + quiet * 2));
  bg.setAttribute("height", String(n + quiet * 2));
  bg.setAttribute("fill", "#fff");
  svg.append(bg);
  let d = "";
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) if (qr.modules[r][c]) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
  }
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", d);
  path.setAttribute("fill", "#000");
  svg.append(path);
  return svg;
}

export function phonePanel(h, poll) {
  const here = globalThis.location
    ? `${globalThis.location.origin}/polls/${encodeURIComponent(poll.id)}/vote`
    : "";
  const links = walletDeepLinks(here);
  const qrMount = h("div", { class: "poll-qr", "data-testid": "poll-phone-qr" });
  const panel = h(
    "details",
    { class: "poll-phone", "data-testid": "poll-phone" },
    h("summary", { text: t("polls.phoneTitle") }),
    h("p", { text: t("polls.phoneBody") }),
    links.length
      ? h(
          "p",
          { class: "cluster" },
          ...links.map((link) =>
            h("a", { class: "btn btn-secondary", href: link.href, rel: "noopener noreferrer", text: t("polls.phoneOpenIn", { wallet: link.name }) })
          )
        )
      : null,
    h("p", { class: "field-hint", text: t("polls.phoneQr") }),
    qrMount,
    h("p", { class: "field-hint", text: t("polls.phoneOther") })
  );
  panel.addEventListener("toggle", async () => {
    if (!panel.open || qrMount.childNodes.length || !here) return;
    try {
      qrMount.append(await qrSvg(here));
    } catch {
      qrMount.append(h("p", { class: "field-hint", text: here }));
    }
  });
  return panel;
}

/* ---------- SignalVotesWrapper ---------- */

/**
 * Shown only when the poll token answers `underlying()` (a SignalVotesWrapper).
 * Call `refresh()` after a wallet connects.
 */
export function wrapperPanel(h, poll, session, { onDelegate } = {}) {
  const root = h("div", { "data-testid": "poll-wrapper-mount" });
  let info = null;
  const amount = h("input", { id: "poll-wrap-amount", inputmode: "decimal", autocomplete: "off", placeholder: "0.0" });
  const status = h("div", { "data-testid": "poll-wrap-status" });
  const balances = h("p", { "data-testid": "poll-wrap-balances" });

  function paintBalances() {
    if (!info) return;
    const fmt = (v) => (v == null ? "—" : formatUnitsPlain(v, info.decimals));
    balances.textContent = t("polls.wrapBalances", {
      underlying: info.symbol || shortAddr(info.underlying),
      free: fmt(info.underlyingBalance),
      wrapped: fmt(info.wrappedBalance),
      allowance: fmt(info.allowance),
    });
  }

  async function reload() {
    info = await readWrapper(session.provider, poll.token, session.address);
    paintBalances();
    return info;
  }

  async function run(build) {
    try {
      const value = parseUnits(amount.value, info.decimals);
      if (value <= 0n) throw new Error("amount");
      await ensurePollChain(session, poll, (msg) => status.replaceChildren(h("p", { text: msg })));
      const tx = build(value);
      if (!tx) return;
      const hash = await sendTx(session.provider, { from: session.address, ...tx });
      status.replaceChildren(h("p", { text: t("polls.wrapPending", { hash }) }));
      await waitForTx(session.provider, hash);
      status.replaceChildren(h("p", { text: t("polls.wrapDone", { hash }) }));
      await reload();
    } catch (err) {
      const shown = err?.code === "BAD_AMOUNT" || err?.message === "amount" ? new Error(t("polls.wrapBadAmount")) : txError(err);
      status.replaceChildren(errorNote(h, shown));
    }
  }

  function paint() {
    const name = info.symbol || shortAddr(info.underlying);
    root.replaceChildren(
      h(
        "section",
        { class: "poll-wrap", "data-testid": "poll-wrapper" },
        h("h3", { text: t("polls.wrapTitle") }),
        h("p", { text: t("polls.wrapLede", { underlying: name }) }),
        h("p", { class: "notice", text: t("polls.wrapWarn", { chain: chainName(poll.tokenChainId), token: poll.token }) }),
        balances,
        h("label", { class: "field-label", for: "poll-wrap-amount", text: t("polls.wrapAmount") }),
        amount,
        h(
          "p",
          { class: "cluster" },
          h("button", {
            type: "button",
            class: "btn btn-secondary",
            "data-testid": "poll-wrap-approve",
            text: t("polls.wrapApprove", { underlying: name }),
            onClick: () => run((v) => ({ to: info.underlying, data: encodeCall("approve", poll.token, v) })),
          }),
          h("button", {
            type: "button",
            class: "btn btn-secondary",
            "data-testid": "poll-wrap-deposit",
            text: t("polls.wrapDeposit"),
            onClick: () =>
              run((v) => {
                if (info.allowance != null && info.allowance < v) {
                  status.replaceChildren(errorNote(h, new Error(t("polls.wrapNeedApprove"))));
                  return null;
                }
                return { to: poll.token, data: encodeCall("depositFor", session.address, v) };
              }),
          }),
          onDelegate
            ? h("button", { type: "button", class: "btn btn-secondary", text: t("polls.wrapDelegate"), onClick: onDelegate })
            : null
        ),
        h("p", { class: "field-hint", text: t("polls.wrapWithdrawNote", { underlying: name }) }),
        h("button", {
          type: "button",
          class: "btn btn-secondary",
          "data-testid": "poll-wrap-withdraw",
          text: t("polls.wrapWithdraw"),
          onClick: () => run((v) => ({ to: poll.token, data: encodeCall("withdrawTo", session.address, v) })),
        }),
        status
      )
    );
    paintBalances();
  }

  return {
    el: root,
    async refresh() {
      if (!session.provider || !session.address) return;
      try {
        const current = Number(BigInt(await session.provider.request({ method: "eth_chainId" })));
        // Read only on the token's chain; another chain could hold an unrelated contract at that address.
        if (current !== Number(poll.tokenChainId)) return;
        if (!(await reload())) {
          root.replaceChildren();
          return;
        }
        paint();
      } catch {
        root.replaceChildren();
      }
    },
  };
}

function shortAddr(addr) {
  const text = String(addr || "");
  return text.length > 12 ? `${text.slice(0, 6)}…${text.slice(-4)}` : text;
}
