// NOT FOR PROFIT — civic public good, not a commercial product.
// The guardians of a civic vote: who is invited, who has accepted, who holds which seat, and by
// when each step is due. The same for both generations of the rollup (service.mjs for votes on
// v1, civicVote.mjs for v2); what a guardian's key is differs, and is the business of those two.

import { HttpError } from '../http.mjs';
import { audit, newInvite, normalizeGuardianEmail, parseSchedule, sha256Hex } from './guardianInvites.mjs';

export const MAX_GUARDIANS = 16;
export const actorOf = (user) => (user ? { userId: user.id, handle: user.handle || null } : null);

export class GuardianRoster {
  constructor({ store, nowFn = () => Math.floor(Date.now() / 1000) }) {
    this.store = store;
    this.now = nowFn;
  }

  // What the two generations fill in.
  /** Whether this guardian has made their key. */
  hasKey(_slot) {
    throw new Error('not implemented');
  }
  /** The public half of it, as the guardian's own page gets it. */
  publicKeyOf(_slot) {
    throw new Error('not implemented');
  }
  /** A seat without a key; forgets the one of whoever held it before. */
  clearKey(_slot) {
    throw new Error('not implemented');
  }
  /** The vote's rollup record with its roster still open; throws once the guardians are fixed. */
  async openRoster(_electionId) {
    throw new Error('not implemented');
  }

  _slot(r, index) {
    const slot = r.guardians.find((g) => g.index === Number(index));
    if (!slot) throw new HttpError(404, 'no guardian with this number', { code: 'NO_GUARDIAN' });
    return slot;
  }

  _notInvited(r, email, except = null) {
    if (r.guardians.some((g) => g !== except && g.email === email)) {
      throw new HttpError(409, 'this email is already invited', { code: 'DUPLICATE_GUARDIAN' });
    }
  }

  _newSlot(r, label) {
    if (r.guardians.length >= MAX_GUARDIANS) throw new HttpError(409, `at most ${MAX_GUARDIANS} guardians`);
    const index = r.guardians.length + 1;
    const slot = { index, label: String(label || `Guardian ${index}`).slice(0, 120) };
    this.clearKey(slot);
    r.guardians.push(slot);
    return slot;
  }

  /** Invite a guardian by email. The slot has no key until the guardian makes one in their browser. */
  async inviteGuardian(electionId, { label, email }, user = null) {
    const r = await this.openRoster(electionId);
    const clean = normalizeGuardianEmail(email);
    this._notInvited(r, clean);
    const { token, invite } = newInvite(this.now());
    const slot = Object.assign(this._newSlot(r, label), { email: clean, invite });
    audit(r, 'guardian_invited', actorOf(user), { index: slot.index, label: slot.label });
    await this.store.persist();
    return { slot, token };
  }

  /** Send a fresh invite link for a slot (the old link stops working). */
  async reinviteGuardian(electionId, index, user = null) {
    const r = await this.openRoster(electionId);
    const slot = this._slot(r, index);
    if (!slot.email) throw new HttpError(409, 'this guardian was not invited by email', { code: 'NO_EMAIL' });
    const { token, invite } = newInvite(this.now());
    slot.invite = invite;
    audit(r, 'guardian_reinvited', actorOf(user), { index: slot.index });
    await this.store.persist();
    return { slot, token };
  }

  /** The signed-in guardian redeems their single-use invite and takes the slot. */
  async acceptGuardianInvite(electionId, token, user) {
    const election = this.store.requireElection(electionId);
    const r = election.rollup;
    const raw = String(token || '');
    const bad = () => new HttpError(403, 'that invite link is not valid, was replaced, or was already used', { code: 'INVITE_INVALID' });
    if (!r || !/^[A-Za-z0-9_-]{20,100}$/.test(raw)) throw bad();
    const digest = sha256Hex(raw);
    const slot = r.guardians.find((g) => g.invite?.tokenSha256 === digest);
    if (!slot || slot.invite.status !== 'pending') throw bad();
    if (slot.invite.expiresAt <= this.now()) {
      throw new HttpError(403, 'that invite link has expired. Ask the election admin for a new one.', { code: 'INVITE_EXPIRED' });
    }
    if (r.guardians.some((g) => g !== slot && g.userId === user.id)) {
      throw new HttpError(409, 'your account already holds another guardian seat in this vote', { code: 'ALREADY_GUARDIAN' });
    }
    slot.userId = user.id;
    slot.handle = user.handle || null;
    slot.invite = { status: 'accepted', acceptedAt: this.now() };
    audit(r, 'guardian_invite_accepted', actorOf(user), { index: slot.index });
    await this.store.persist();
    return { index: slot.index, label: slot.label };
  }

  /** Remove a mis-enrolled guardian before publish. Later guardians move up one number. */
  async removeGuardian(electionId, index, { reason } = {}, user = null) {
    const r = await this.openRoster(electionId);
    const slot = this._slot(r, index);
    r.guardians = r.guardians.filter((g) => g !== slot);
    r.guardians.forEach((g, i) => {
      g.index = i + 1;
    });
    if (r.threshold && r.threshold > r.guardians.length) r.threshold = r.guardians.length || null;
    audit(r, 'guardian_removed', actorOf(user), {
      index: slot.index,
      label: slot.label,
      reason: String(reason || '').slice(0, 300) || null,
    });
    await this.store.persist();
    return { removed: { index: slot.index, label: slot.label }, guardians: r.guardians.length };
  }

  /** Give a slot to somebody else by email. The previous holder loses it, and their invite link. */
  async _replaceByEmail(r, slot, email) {
    const clean = normalizeGuardianEmail(email);
    this._notInvited(r, clean, slot);
    const { token, invite } = newInvite(this.now());
    this.clearKey(slot);
    slot.email = clean;
    slot.invite = invite;
    return token;
  }

  async _replaced(r, slot, { label, by, reason }, user) {
    delete slot.userId;
    delete slot.handle;
    if (label) slot.label = String(label).slice(0, 120);
    audit(r, 'guardian_replaced', actorOf(user), {
      index: slot.index,
      label: slot.label,
      by,
      reason: String(reason || '').slice(0, 300) || null,
    });
    await this.store.persist();
  }

  /** Deadlines for each guardian phase; guardians see them and get reminders. */
  async setGuardianSchedule(electionId, body, user = null) {
    const election = this.store.requireElection(electionId);
    const r = election.rollup || (await this.prepare(electionId));
    r.schedule = parseSchedule(body || {}, r.schedule);
    r.reminders = {};
    audit(r, 'guardian_schedule_set', actorOf(user), { schedule: { ...r.schedule } });
    await this.store.persist();
    return r.schedule;
  }

  /** Staff view of the roster: who is invited, accepted, and the audit trail. */
  guardianRoster(electionId) {
    const election = this.store.requireElection(electionId);
    const r = election.rollup || {};
    return {
      guardians: (r.guardians || []).map((g) => ({
        index: g.index,
        label: g.label,
        hasKey: this.hasKey(g),
        email: g.email || null,
        handle: g.handle || null,
        invite: g.invite ? { status: g.invite.status, expiresAt: g.invite.expiresAt || null } : null,
        accepted: Boolean(g.userId),
        receivedAt: g.receivedAt || null,
      })),
      schedule: r.schedule || {},
      audit: r.audit || [],
    };
  }

  /** The slots this signed-in user holds in this vote, with the deadlines. */
  myGuardianSlots(electionId, user) {
    const election = this.store.requireElection(electionId);
    const r = election.rollup || {};
    return {
      electionTitle: election.title || '',
      slots: (r.guardians || [])
        .filter((g) => user && g.userId === user.id)
        .map((g) => ({ index: g.index, label: g.label, ...this.publicKeyOf(g), receivedAt: g.receivedAt || null })),
      schedule: r.schedule || {},
    };
  }
}
