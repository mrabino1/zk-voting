// NOT FOR PROFIT — civic public good, not a commercial product.
// Civic roll tools (src/civicRoll.mjs):
//   eligibility lists, invitations, copying a roll, bulk review, "I lost my device",
//   cancel and archive. Officers of the election's jurisdiction only, except the
//   voter's own lost-device request and roll carry-over opt-in.

import { Router } from 'express';

import { requireAuth, requireElectionRole } from '../auth.mjs';
import { brandName } from '../branding.mjs';
import {
  createRecoveryCodes,
  invitationEmail,
  parseEligibilityList,
  publicEligibilitySummary,
  RECOVERY_REASON_CODE,
  recoveryCodeEmail,
  registeredNotice,
  rollCloseTime,
} from '../civicRoll.mjs';
import { presentElection } from '../electionState.mjs';
import { ELECTION_TYPE_VOTE, electionTypeOf } from '../electionType.mjs';
import { asyncHandler, HttpError } from '../http.mjs';
import { emailHint, userEmail } from '../identity.mjs';
import { uuidParam } from '../recordIds.mjs';

const isCivicVote = (election) => electionTypeOf(election) === ELECTION_TYPE_VOTE;
const MAX_BULK = 5000;

/**
 * What the public record says of a registration. On ZkVotingRollupV2 the roll goes to L1 at
 * once, in an order that says nothing; when each entry was made does not belong in public.
 */
export const registerEvent = (election, { identityCommitment, leafIndex }) => ({
  electionId: String(election.id),
  ...(election.rollup?.version === 2 ? {} : { identityCommitment }),
  leafIndex,
});

/**
 * After a request is approved (one by one, in bulk or by an eligibility list): public
 * explorer events and the voter's notice. A recovery also logs the retired commitment.
 */
export async function announceApproval({ store, explorer }, result, how = 'officer') {
  if (result.alreadyApproved) return;
  const election = result.election;
  if (result.recovery) {
    await explorer.append('disqualify', {
      electionId: String(election.id),
      ...(election.rollup?.version === 2 ? {} : { identityCommitment: result.previousCommitment }),
      reasonCode: RECOVERY_REASON_CODE,
      eligibleRoot: election.eligibleRoot,
      disqualificationRoot: election.disqualificationRoot,
      eligibleCount: election.eligibleCount,
    });
  }
  await explorer.append('register', registerEvent(election, result));
  const notice = registeredNotice(election, { how: result.recovery ? 'recovery' : how, isCivicVote: isCivicVote(election) });
  await store.addNotification({
    userId: result.request?.userId || result.userId,
    type: result.recovery ? 'recovery_approved' : 'registered',
    ...notice,
    electionId: election.id,
  });
}

export function civicRollRouter(deps) {
  const { store, explorer, mailer, config } = deps;
  const codes = deps.recoveryCodes || createRecoveryCodes();
  const router = Router();
  router.param('id', uuidParam('id'));
  const officers = [requireAuth, requireElectionRole(store, 'clerk', 'registrar')];
  const clerk = [requireAuth, requireElectionRole(store, 'clerk')];
  const product = () => brandName();
  const origin = () => String(config?.publicBaseUrl || '').trim().replace(/\/+$/, '');
  const reviewerOf = (req, how) => ({ id: req.user.id, handle: `${req.user.handle}${how ? ` (${how})` : ''}` });

  /** Approve a pending request and announce it; errors are returned, not thrown. */
  async function approveOne(electionId, requestId, reviewer, how) {
    try {
      const result = await store.approveRegistrationRequest(electionId, requestId, { reviewer });
      if (how && how !== 'officer') result.request.autoApproved = how;
      await announceApproval(deps, result, how);
      return { id: requestId, ok: true };
    } catch (err) {
      return { id: requestId, ok: false, code: err.extra?.code || err.code || 'ERROR', error: err.message };
    }
  }

  // ------------------------------------------------------------ eligibility list

  router.get(
    '/elections/:id/roll/eligibility-list',
    ...officers,
    asyncHandler(async (req, res) => {
      res.json({ ok: true, nfp: true, electionId: String(req.election.id), list: publicEligibilitySummary(req.election) });
    }),
  );

  router.post(
    '/elections/:id/roll/eligibility-list',
    ...officers,
    asyncHandler(async (req, res) => {
      const body = req.body || {};
      const parsed = parseEligibilityList(body.list ?? body.entries ?? '');
      const election = req.election;
      const dryRun = body.dryRun !== false;
      // Pending requests this list would approve, so the officer sees the effect first.
      const probe = { ...election, eligibilityList: { entries: parsed.entries } };
      const pending = store
        .listRegistrationRequests(election.id, { status: 'pending' })
        .filter((r) => r.kind !== 'recovery' && store.eligibilityEntryForUser(probe, store.getUser(r.userId)));
      const preview = {
        valid: parsed.entries.length,
        emails: parsed.entries.filter((e) => e.kind === 'email').length,
        voterIds: parsed.entries.filter((e) => e.kind === 'voterId').length,
        duplicates: parsed.duplicates,
        invalid: parsed.invalid.slice(0, 50),
        invalidCount: parsed.invalid.length,
        sample: parsed.entries.slice(0, 20).map((e) => ({ kind: e.kind, display: e.display })),
        wouldApprove: pending.length,
      };
      if (dryRun) {
        res.json({ ok: true, nfp: true, dryRun: true, preview });
        return;
      }
      if (!parsed.entries.length) throw new HttpError(400, 'the list has no valid rows', { code: 'LIST_EMPTY' });
      const saved = await store.saveEligibilityList(election.id, parsed.entries, {
        by: req.user.handle,
        replace: body.replace === true,
      });
      await explorer.append('eligibility_list', { electionId: String(election.id), added: saved.added, total: saved.total });
      const approved = [];
      for (const r of pending) approved.push(await approveOne(election.id, r.id, reviewerOf(req, 'eligibility list'), 'eligibility_list'));
      res.json({
        ok: true,
        nfp: true,
        dryRun: false,
        preview,
        added: saved.added,
        total: saved.total,
        approved: approved.filter((a) => a.ok).length,
        failed: approved.filter((a) => !a.ok),
        list: publicEligibilitySummary(saved.election),
      });
    }),
  );

  router.post(
    '/elections/:id/roll/eligibility-list/invite',
    ...officers,
    asyncHandler(async (req, res) => {
      const election = req.election;
      if (election.cancelled) throw new HttpError(409, 'this election was cancelled', { code: 'ELECTION_CANCELLED' });
      if (!mailer) throw new HttpError(503, 'email is not configured', { code: 'MAIL_DISABLED' });
      const entries = (election.eligibilityList?.entries || []).filter((e) => e.kind === 'email');
      const todo = entries.filter((e) => !e.invitedAt || req.body?.resend === true);
      if (req.body?.dryRun === true) {
        res.json({ ok: true, nfp: true, dryRun: true, wouldInvite: todo.length, alreadyInvited: entries.length - todo.length });
        return;
      }
      const registerUrl = `${origin()}/register?election=${encodeURIComponent(election.id)}`;
      let sent = 0;
      const failed = [];
      for (const e of todo) {
        try {
          const mail = invitationEmail({
            product: product(),
            electionTitle: election.title,
            registerUrl,
            closesAt: rollCloseTime(election),
          });
          await mailer.send({ to: e.value, ...mail, meta: { purpose: 'roll-invitation', electionId: String(election.id) } });
          e.invitedAt = new Date().toISOString();
          sent += 1;
        } catch (err) {
          failed.push({ email: emailHint(e.value), error: err.message });
        }
      }
      await store.persist();
      res.json({ ok: true, nfp: true, sent, failed, list: publicEligibilitySummary(election) });
    }),
  );

  // ------------------------------------------------------------- copy a roll

  router.post(
    '/elections/:id/roll/copy-from',
    ...officers,
    asyncHandler(async (req, res) => {
      const sourceId = String(req.body?.sourceElectionId || '');
      if (!sourceId) throw new HttpError(400, 'sourceElectionId required', { code: 'SOURCE_REQUIRED' });
      const source = store.getElection(sourceId);
      if (!source) throw new HttpError(404, 'source election not found');
      const dryRun = req.body?.dryRun !== false;
      const result = await store.copyRollFrom(req.election.id, source.id, { dryRun, by: req.user.handle });
      for (const row of result.added) {
        await announceApproval(
          deps,
          { election: result.election, identityCommitment: row.identityCommitment, leafIndex: row.leafIndex, userId: row.userId },
          'copied',
        );
      }
      res.json({
        ok: true,
        nfp: true,
        dryRun,
        // Approved in advance: these people confirm on the vote's page with their own device.
        inAdvance: result.inAdvance,
        sourceElectionId: String(result.source.id),
        planned: result.planned,
        byBasis: result.byBasis,
        skipped: result.skipped,
        added: result.inAdvance && !dryRun ? result.planned : result.added.length,
      });
    }),
  );

  // ------------------------------------------------------------ bulk review

  router.post(
    '/elections/:id/roll/bulk',
    ...officers,
    asyncHandler(async (req, res) => {
      const body = req.body || {};
      const action = String(body.action || '');
      if (!['approve', 'deny'].includes(action)) throw new HttpError(400, 'action must be approve or deny', { code: 'BAD_ACTION' });
      const election = req.election;
      const filter = body.filter || {};
      const ids = Array.isArray(body.requestIds) ? new Set(body.requestIds.map(String)) : null;
      const before = filter.requestedBefore ? Date.parse(filter.requestedBefore) : null;
      // Lost-device requests always get a one-by-one review.
      const selected = store
        .listRegistrationRequests(election.id, { status: 'pending' })
        .filter((r) => r.kind !== 'recovery')
        .filter((r) => !ids || ids.has(r.id))
        .filter((r) => filter.onEligibilityList == null || Boolean(store.eligibilityEntryForUser(election, store.getUser(r.userId))) === Boolean(filter.onEligibilityList))
        .filter((r) => filter.hasCredential == null || (r.credentials.length > 0) === Boolean(filter.hasCredential))
        .filter((r) => !Number.isFinite(before) || Date.parse(r.requestedAt) < before)
        .slice(0, MAX_BULK);
      if (body.dryRun !== false) {
        res.json({ ok: true, nfp: true, dryRun: true, action, matched: selected.length, requestIds: selected.map((r) => r.id) });
        return;
      }
      const results = [];
      for (const r of selected) {
        if (action === 'approve') {
          results.push(await approveOne(election.id, r.id, reviewerOf(req, 'bulk'), 'officer'));
          continue;
        }
        try {
          const out = await store.denyRegistrationRequest(election.id, r.id, { reviewer: reviewerOf(req, 'bulk'), reason: body.reason });
          await store.addNotification({
            userId: out.request.userId,
            type: 'registration_denied',
            title: 'Registration not approved',
            body: `A civil officer declined your registration for ${election.title}. You may bind another credential and request again.`,
            electionId: election.id,
          });
          results.push({ id: r.id, ok: true });
        } catch (err) {
          results.push({ id: r.id, ok: false, code: err.extra?.code || 'ERROR', error: err.message });
        }
      }
      res.json({
        ok: true,
        nfp: true,
        dryRun: false,
        action,
        matched: selected.length,
        done: results.filter((r) => r.ok).length,
        failed: results.filter((r) => !r.ok),
      });
    }),
  );

  // --------------------------------------------------------- lost device (voter)

  router.post(
    '/elections/:id/roll/recovery/start',
    requireAuth,
    asyncHandler(async (req, res) => {
      const election = store.requireElection(req.params.id);
      if (!store.findLink(election.id, req.user.id)) {
        throw new HttpError(409, 'you are not on this roll yet; request registration instead', { code: 'NOT_ON_ROLL' });
      }
      const email = userEmail(req.user);
      if (!email) throw new HttpError(400, 'bind an email first: the code is sent there', { code: 'EMAIL_REQUIRED' });
      if (!mailer) throw new HttpError(503, 'email is not configured', { code: 'MAIL_DISABLED' });
      const code = codes.issue(req.user.id, election.id);
      await mailer.send({
        to: email,
        ...recoveryCodeEmail({ code, product: product(), electionTitle: election.title }),
        meta: { purpose: 'roll-recovery', code },
      });
      res.json({ ok: true, nfp: true, sentTo: emailHint(email) });
    }),
  );

  router.post(
    '/elections/:id/roll/recovery',
    requireAuth,
    asyncHandler(async (req, res) => {
      const election = store.requireElection(req.params.id);
      const { identityCommitment, code, note } = req.body || {};
      if (identityCommitment == null || identityCommitment === '') {
        throw new HttpError(400, 'identityCommitment required');
      }
      codes.consume(req.user.id, election.id, code);
      const { request } = await store.createRecoveryRequest(election.id, {
        userId: req.user.id,
        identityCommitment,
        note,
      });
      await store.addNotification({
        userId: req.user.id,
        type: 'recovery_pending',
        title: 'Lost-device request sent',
        body: `A registrar or clerk must approve before your new passkey replaces the old one on the roll for ${election.title}. Until then the old one stays on the roll.`,
        electionId: election.id,
      });
      res.status(202).json({
        ok: true,
        nfp: true,
        status: 'pending',
        code: 'RECOVERY_PENDING_REVIEW',
        request: store.publicRegistrationRequest(request),
      });
    }),
  );

  router.post(
    '/me/roll-carryover',
    requireAuth,
    asyncHandler(async (req, res) => {
      const user = await store.setRollCarryOver(req.user.id, req.body?.optIn === true);
      res.json({ ok: true, nfp: true, rollCarryOver: user.rollCarryOver === true });
    }),
  );

  // ------------------------------------------------------- cancel and archive

  router.post(
    '/elections/:id/cancel',
    ...clerk,
    asyncHandler(async (req, res) => {
      const { election, recipients } = await store.cancelElection(req.election.id, {
        reason: req.body?.reason,
        by: req.user.handle,
      });
      await explorer.append('election_cancelled', {
        electionId: String(election.id),
        reason: election.cancelled.reason,
        onL1: Boolean(election.rollup?.electionId),
      });
      for (const userId of recipients) {
        await store.addNotification({
          userId,
          type: 'election_cancelled',
          title: 'Election cancelled',
          body: `${election.title} was cancelled by the election office. Reason: ${election.cancelled.reason}`,
          electionId: election.id,
        });
      }
      res.json({ ok: true, nfp: true, notified: recipients.length, election: presentElection(election, deps) });
    }),
  );

  for (const [path, archived] of [['archive', true], ['unarchive', false]]) {
    router.post(
      `/elections/:id/${path}`,
      ...clerk,
      asyncHandler(async (req, res) => {
        const election = await store.setElectionArchived(req.election.id, archived, { by: req.user.handle });
        res.json({ ok: true, nfp: true, election: presentElection(election, deps) });
      }),
    );
  }

  return router;
}
