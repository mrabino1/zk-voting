// NOT FOR PROFIT — civic public good, not a commercial product.
// Guardian invites, deadlines and reminders for civic votes on the rollup.
//
// An election admin invites a guardian by email. The invite link carries a single-use token
// in the URL fragment (never sent to the server in a request line, proxy log or Referer).
// The guardian signs in, accepts it, and from then on holds the per-election
// `election_guardian` role for that one slot (src/roles.mjs). The guardian makes their
// identity key in the browser and registers only the public half.
//
// remindGuardians() is the reminder trigger: it posts in-app notifications for a guardian
// whose phase deadline is near and whose step is still open. The node's tick calls it; the
// notifications/email work can wire its own `notify` in (it is called once per reminder).

import { createHash, randomBytes } from 'node:crypto';

import { brandName } from '../branding.mjs';
import { HttpError } from '../http.mjs';
import { escapeHtml } from '../mailTemplates.mjs';

/** Guardian phases with a deadline, in order. */
export const GUARDIAN_PHASES = Object.freeze(['register', 'commit', 'receive', 'decrypt']);
export const INVITE_DAYS = 14;
export const REMIND_BEFORE_SECONDS = 24 * 3600;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const sha256Hex = (text) => createHash('sha256').update(String(text)).digest('hex');

export function normalizeGuardianEmail(raw) {
  const email = String(raw || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) {
    throw new HttpError(400, 'not an email address', { code: 'BAD_EMAIL' });
  }
  return email;
}

/** A fresh invite: the raw token goes to the guardian once; the node keeps only its hash. */
export function newInvite(nowSeconds) {
  const token = randomBytes(24).toString('base64url');
  return {
    token,
    invite: { tokenSha256: sha256Hex(token), status: 'pending', expiresAt: nowSeconds + INVITE_DAYS * 86400, sentAt: nowSeconds },
  };
}

export const invitePath = (electionId, token) => `/guardian/${encodeURIComponent(electionId)}#invite=${token}`;

function toSeconds(value, what) {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : /^\d+$/.test(String(value)) ? Number(value) : Math.floor(Date.parse(String(value)) / 1000);
  if (!Number.isFinite(n) || n <= 0) throw new HttpError(400, `${what} must be a date`, { code: 'BAD_DEADLINE' });
  return n;
}

/** `{ register, commit, receive, decrypt }` deadlines (unix seconds or ISO dates), in phase order. */
export function parseSchedule(body = {}, existing = {}) {
  const src = body.deadlines && typeof body.deadlines === 'object' ? body.deadlines : body;
  const out = { ...(existing || {}) };
  for (const phase of GUARDIAN_PHASES) {
    if (Object.hasOwn(src, phase)) out[phase] = toSeconds(src[phase], `${phase} deadline`);
  }
  let last = 0;
  for (const phase of GUARDIAN_PHASES) {
    if (out[phase] == null) continue;
    if (out[phase] < last) {
      throw new HttpError(400, 'deadlines must follow the phase order: register, commit, receive, decrypt', { code: 'BAD_DEADLINE_ORDER' });
    }
    last = out[phase];
  }
  return out;
}

export function audit(r, action, actor, detail = {}) {
  r.audit = r.audit || [];
  r.audit.push({ at: new Date().toISOString(), action, actor: actor || null, ...detail });
}

/** Plain-language invite email. Same layout as the other node mail; no tracking. */
export function guardianInviteMail({ electionTitle, label, link, deadlines = {}, product = brandName() }) {
  const when = (s) => new Date(s * 1000).toUTCString();
  const lines = GUARDIAN_PHASES.filter((p) => deadlines[p]).map((p) => `- ${PHASE_TEXT[p]}: by ${when(deadlines[p])}`);
  const subject = `${product}: you are invited to be a guardian of "${electionTitle}"`;
  const text = [
    `You have been invited to be a guardian (${label}) of the vote "${electionTitle}".`,
    '',
    'Guardians hold the key that opens the final count. No single guardian can open it alone,',
    'and nobody can see an individual ballot. Your part takes a few minutes in your browser at each step.',
    '',
    `Accept the invite: ${link}`,
    '',
    ...(lines.length ? ['Deadlines:', ...lines, ''] : []),
    'Your secret key is made in your browser and never leaves it. Keep the encrypted backup file safe.',
    'If you did not expect this email, you can ignore it. The link expires in 14 days.',
  ].join('\n');
  const html = `<p>You have been invited to be a guardian (${escapeHtml(label)}) of the vote <strong>${escapeHtml(electionTitle)}</strong>.</p>
<p>Guardians hold the key that opens the final count. No single guardian can open it alone, and nobody can see an individual ballot.</p>
<p><a href="${escapeHtml(link)}">Accept the invite</a></p>
${lines.length ? `<p>Deadlines:</p><ul>${lines.map((l) => `<li>${escapeHtml(l.slice(2))}</li>`).join('')}</ul>` : ''}
<p>Your secret key is made in your browser and never leaves it. Keep the encrypted backup file safe.</p>
<p>If you did not expect this email, you can ignore it. The link expires in 14 days.</p>`;
  return { subject, text, html };
}

const PHASE_TEXT = Object.freeze({
  register: 'Make your guardian key',
  commit: 'Key ceremony: commit',
  receive: 'Key ceremony: check your shares',
  decrypt: 'Open the final count',
});

/** Email the invite. Returns a short delivery summary; never throws on mail failure. */
export async function sendGuardianInvite({ mailer, config, election, slot, token }) {
  const base = String(config?.publicBaseUrl || '').replace(/\/+$/, '');
  const path = invitePath(election.id, token);
  if (!mailer || !slot.email) return { sent: false, path };
  try {
    const mail = guardianInviteMail({
      electionTitle: election.title || 'Untitled vote',
      label: slot.label,
      link: `${base}${path}`,
      deadlines: election.rollup?.schedule || {},
    });
    await mailer.send({ to: slot.email, ...mail, meta: { purpose: 'guardian-invite', electionId: election.id } });
    return { sent: true, path };
  } catch {
    return { sent: false, path };
  }
}

/**
 * Which guardian phase is open for this slot, given the L1 status and this guardian's L1 state.
 * Returns null when nothing is pending.
 */
export function openPhase({ published, status, slot, state }) {
  if (!published) return slot.userId && !slot.identityKey ? 'register' : null;
  if (status === 'keygen') {
    if (!state?.committed) return 'commit';
    return slot.receivedAt ? null : 'receive';
  }
  if (status === 'closed') return state?.sharesPosted ? null : 'decrypt';
  return null;
}

/** Phases of a vote on the first rollup, from L1. Null when there is nothing to remind of. */
export const phasesOnL1 = (client) => async (election) => {
  const r = election.rollup;
  let status = null;
  const states = new Map();
  if (r.electionId && client) {
    try {
      const info = await client.election(r.electionId);
      // Not on the chain that this site uses now (see RollupService._onL1): nothing to remind of.
      if (!info || (info.configHash && r.configHash && info.configHash !== r.configHash)) return null;
      status = info.status || null;
      if (status === 'keygen' || status === 'closed') {
        for (const slot of r.guardians) {
          if (slot.userId) states.set(slot.index, await client.guardian(r.electionId, slot.index).catch(() => null));
        }
      }
    } catch {
      return null;
    }
  }
  return (slot) => {
    if (states.size && !states.get(slot.index)) return null;
    return openPhase({ published: Boolean(r.electionId), status, slot, state: states.get(slot.index) });
  };
};

/**
 * The reminder trigger. For every civic vote with a guardian schedule, remind each bound
 * guardian whose open phase has a deadline within `before` seconds, once per phase.
 * `phases(election)` gives a function from a guardian's seat to their open phase, or null.
 * `only(election)` leaves votes to another service. `notify({ userId, electionId, phase,
 * deadline, title, body })` defaults to an in-app notification (store.addNotification).
 */
export async function remindGuardians({ store, phases, only = () => true, now, before = REMIND_BEFORE_SECONDS, notify } = {}) {
  const send =
    notify ||
    ((n) => store.addNotification({ userId: n.userId, type: 'guardian_reminder', title: n.title, body: n.body, electionId: n.electionId, link: `/guardian/${n.electionId}` }));
  const sent = [];
  for (const election of store.listElections()) {
    const r = election.rollup;
    if (!r?.schedule || !only(election) || !(r.guardians || []).some((g) => g.userId)) continue;
    const phaseOf = await phases(election);
    if (!phaseOf) continue;
    for (const slot of r.guardians) {
      if (!slot.userId) continue;
      const phase = phaseOf(slot);
      const deadline = phase ? r.schedule[phase] : null;
      if (!deadline || deadline < now || deadline - now > before) continue;
      r.reminders = r.reminders || {};
      const key = `${phase}:${slot.index}`;
      if (r.reminders[key]) continue;
      r.reminders[key] = now;
      const n = {
        userId: slot.userId,
        electionId: election.id,
        phase,
        deadline,
        title: `Guardian step due: ${PHASE_TEXT[phase]}`,
        body: `"${election.title || 'Vote'}": ${PHASE_TEXT[phase]} by ${new Date(deadline * 1000).toUTCString()}. Open /guardian/${election.id} to do it.`,
      };
      await send(n);
      sent.push(n);
    }
  }
  if (sent.length) await store.persist();
  return sent;
}
