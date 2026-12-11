/**
 * NOT FOR PROFIT — civic public good, not a commercial product.
 * Token-poll tally and monitor panel for tally operators. Used on /admin
 * (Host this Node) and in the back office. The tally runs as a background job
 * on the Node; this panel starts it, shows its progress, and handles a
 * checkpoint mismatch (retry on the second RPC, or an explicit exclusion).
 */

const STATE_TEXT = {
  queued: "Starting",
  running: "Counting",
  waiting_finality: "Waiting for the close block to be finalized on Ethereum",
  retrying: "The token RPC failed; retrying automatically",
  needs_review: "Stopped: some ballots no longer match the snapshot. Review below.",
  failed: "Stopped after repeated errors. Press Tally to try again.",
  done: "Tallied",
};

const PHASE_TEXT = {
  close_block: "finding the close block",
  supply: "reading total supply",
  weights: "checking each ballot's weight",
  commit: "saving the result",
  done: "done",
};

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === "className") node.className = value;
    else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children) if (child != null) node.append(child);
  return node;
}

function when(unix) {
  if (unix == null) return "—";
  try {
    return new Date(Number(unix) * 1000).toLocaleString();
  } catch {
    return String(unix);
  }
}

function duration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return d + "d " + h + "h";
  if (h) return h + "h " + m + "m";
  return m + "m " + (s % 60) + "s";
}

function errText(err) {
  return (err && err.status ? err.status + " · " : "") + ((err && err.message) || "Request failed");
}

function jobLine(job) {
  if (!job) return "No tally has run yet.";
  let text = STATE_TEXT[job.state] || job.state;
  if (job.state === "running" || job.state === "queued") {
    const phase = PHASE_TEXT[job.phase] || job.phase || "";
    text += phase ? " · " + phase : "";
    if (job.total) text += " · " + job.processed + " of " + job.total + " ballots";
  }
  if (job.nextAttemptAt != null && (job.state === "retrying" || job.state === "waiting_finality")) {
    text += " · next try " + when(job.nextAttemptAt);
  }
  if (job.attempts) text += " · attempt " + job.attempts;
  if (job.lastError && job.state !== "done") text += " · last error: " + job.lastError.code;
  if (job.trigger === "auto") text += " · started automatically";
  return text;
}

function rpcRows(rpc) {
  const list = el("ul", { className: "field-hint" });
  const endpoints = (rpc && rpc.endpoints) || [];
  if (!endpoints.length) list.append(el("li", { text: "Token RPC not configured (TOKEN_RPC_1)." }));
  for (const e of endpoints) {
    list.append(
      el("li", {
        text:
          e.name +
          ": " +
          (e.ok ? "reachable" : "unreachable" + (e.error ? " (" + e.error + ")" : "")) +
          (e.latestBlock != null ? " · latest " + e.latestBlock : "") +
          (e.finalizedBlock != null ? " · finalized " + e.finalizedBlock : "") +
          (e.lagBlocks != null ? " · " + e.lagBlocks + " blocks behind latest" : ""),
      }),
    );
  }
  if (endpoints.length > 1) {
    const agree = {
      agree: "The two RPCs agree.",
      disagree: "The two RPCs DISAGREE on a finalized block. Check both providers.",
      unknown: "Agreement could not be checked.",
    };
    list.append(el("li", { text: agree[rpc.agreement] || rpc.agreement }));
  }
  return list;
}

/**
 * Mount the panel for one poll.
 * @param {HTMLElement} host
 * @param {{ id: string, state: string, title?: string }} poll
 * @param {{ request: Function, onChange?: Function }} opts
 */
export function mountPollTally(host, poll, { request, onChange } = {}) {
  if (!host || !poll || !request) return;
  const base = "/api/polls/" + encodeURIComponent(poll.id);
  const box = el("div", { className: "poll-tally-panel" });
  const status = el("p", { className: "field-hint", role: "status", "aria-live": "polite" });
  const actions = el("div", { className: "actions" });
  const review = el("div", { className: "poll-tally-review" });
  const monitor = el("div", { className: "poll-monitor", hidden: true });
  const flash = el("p", { className: "flash", role: "status" });
  box.append(status, actions, review, monitor, flash);
  host.append(box);
  let timer = null;

  function say(kind, text) {
    flash.className = "flash show " + kind;
    flash.textContent = text;
  }

  async function startTally(body) {
    try {
      const out = await request(base + "/tally", { method: "POST", body: body || {} });
      if (out && out.official) {
        say("ok", "Outcome " + (out.outcome || "") + ". Signal only.");
        if (onChange) await onChange();
        return;
      }
      say("ok", "Tally started. Progress shows here.");
      await refresh();
    } catch (err) {
      say("err", errText(err));
    }
  }

  function renderReview(job) {
    review.replaceChildren();
    if (!job || job.state !== "needs_review" || !job.diagnostics) return;
    const rows = job.diagnostics.mismatches || [];
    review.append(
      el("p", {
        text:
          rows.length +
          " ballot(s) no longer match the delegated-vote checkpoint at block " +
          job.diagnostics.snapshotBlock +
          " (read through " +
          (job.diagnostics.rpc || "default") +
          " RPC). Nothing was counted. First try the second RPC: a faulty provider is the usual cause.",
      }),
    );
    const table = el("table", { className: "data-table" });
    table.append(
      el(
        "tr",
        null,
        el("th", { text: "Exclude" }),
        el("th", { text: "Voter" }),
        el("th", { text: "Expected weight" }),
        el("th", { text: "Replayed weight" }),
        el("th", { text: "Proof" }),
      ),
    );
    const boxes = [];
    for (const row of rows) {
      const pick = el("input", { type: "checkbox", "aria-label": "Exclude " + row.voter });
      boxes.push([pick, row]);
      table.append(
        el(
          "tr",
          null,
          el("td", null, pick),
          el("td", { text: row.voter }),
          el("td", { text: row.expectedWeight }),
          el("td", { text: row.replayedWeight }),
          el("td", { text: row.proofOk ? "ok" : "failed" }),
        ),
      );
    }
    review.append(table);
    const second = el("button", { type: "button", className: "btn", text: "Retry on the second RPC (TOKEN_RPC_1_2)" });
    second.addEventListener("click", () => startTally({ rpc: "secondary" }));
    const again = el("button", { type: "button", className: "btn btn-secondary", text: "Retry on both RPCs" });
    again.addEventListener("click", () => startTally({}));
    review.append(el("div", { className: "actions" }, second, again));
    const reason = el("textarea", { rows: 2, maxlength: 500, id: "tally-exclude-reason-" + poll.id });
    const confirm = el("input", { type: "checkbox", id: "tally-exclude-confirm-" + poll.id });
    const exclude = el("button", { type: "button", className: "btn btn-danger", text: "Tally without the ticked ballots" });
    exclude.addEventListener("click", () => {
      const voters = boxes.filter(([b]) => b.checked).map(([, row]) => row.voter);
      if (!voters.length) return say("err", "Tick the ballots to exclude.");
      if (!reason.value.trim()) return say("err", "Write the reason. It is published with the result.");
      if (!confirm.checked) return say("err", "Tick the confirmation first.");
      startTally({
        exclude: voters.map((voter) => ({ voter, reason: reason.value.trim() })),
        confirmExclusion: true,
      });
    });
    review.append(
      el("p", {
        className: "field-hint",
        text:
          "Last resort. Excluded ballots are not counted, and the result publicly lists each one with its expected and replayed weight and your reason. Auditors check it.",
      }),
      el("label", { className: "field-label", for: reason.id, text: "Reason (published)" }),
      reason,
      el("label", { for: confirm.id }, confirm, " I understand the exclusion is public and permanent."),
      el("div", { className: "actions" }, exclude),
    );
  }

  async function loadMonitor() {
    try {
      const m = await request(base + "/monitor");
      monitor.replaceChildren(
        el("p", {
          text:
            m.ballots.count +
            " ballot(s) · last ballot " +
            when(m.ballots.lastBallotAt) +
            (m.state === "OPEN" || m.state === "SCHEDULED" ? " · closes in " + duration(m.secondsToClose) : " · " + m.state) +
            " · automatic tally " +
            (m.autoTally ? "on" : "off"),
        }),
        rpcRows(m.rpc),
      );
    } catch (err) {
      monitor.replaceChildren(el("p", { text: errText(err) }));
    }
  }

  async function refresh() {
    clearTimeout(timer);
    let job = null;
    let state = poll.state;
    try {
      const out = await request(base + "/tally");
      job = out.job;
      state = out.state || state;
    } catch {
      /* the button still works */
    }
    status.textContent = jobLine(job);
    renderReview(job);
    if (!monitor.hidden) await loadMonitor();
    if (job && (job.state === "queued" || job.state === "running")) {
      timer = setTimeout(refresh, 2000);
    } else if (job && job.state === "done" && state === "TALLIED" && poll.state !== "TALLIED" && onChange) {
      await onChange();
    }
  }

  const monitorBtn = el("button", { type: "button", className: "btn btn-secondary", text: "Monitor" });
  monitorBtn.addEventListener("click", async () => {
    monitor.hidden = !monitor.hidden;
    if (!monitor.hidden) await loadMonitor();
  });
  actions.append(monitorBtn);
  if (poll.state === "CLOSED" || poll.state === "TALLYING" || poll.state === "TALLIED") {
    const tally = el("button", {
      type: "button",
      className: "btn btn-secondary",
      text: poll.state === "TALLIED" ? "View tally" : "Tally",
    });
    tally.addEventListener("click", () => startTally({}));
    actions.prepend(tally);
  }
  refresh();
}
