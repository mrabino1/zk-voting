// NOT FOR PROFIT — civic public good, not a commercial product.
// Token-poll HTTP API. Mounted only when POLLS_ENABLED=1.
// Ballot acceptance does not require a ZK-Voting account.

import { Router } from 'express';

import { requireAuth, requireSuperAdmin } from '../auth.mjs';
import { HttpError, asyncHandler } from '../http.mjs';
import { uuidParam } from '../recordIds.mjs';
import {
  archivePoll,
  buildPollAuditorPack,
  canSeePoll,
  cancelPoll,
  castBallot,
  correctPollResult,
  createPoll,
  deleteDraftPoll,
  delegatesView,
  disclosedBallots,
  getPollView,
  snapshotProofView,
  listPolls,
  pollOutcomePdf,
  proposalTypedDataFor,
  proposePoll,
  resolveAnnouncedSnapshot,
  resolveDueSnapshots,
  resultsView,
  schedulePoll,
  canTally,
  presentResult,
  typedDataFor,
  updatePoll,
  weightView,
} from '../polls.mjs';
import { pollMonitorView } from '../pollMonitor.mjs';
import { jobView } from '../pollTally.mjs';
import { limitPerMinute } from '../rateLimit.mjs';

function tallyActor(req, res, next) {
  if (!req.user) {
    res.status(401).json({ error: 'unauthenticated', nfp: true });
    return;
  }
  next();
}

/** Fire and forget: announced snapshots resolve in the background when someone looks. */
function nudgeSnapshots(deps) {
  resolveDueSnapshots(deps).catch(() => {});
}

export function pollsRouter(deps) {
  const router = Router();
  // Anyone may call these, and each one reads the token through this site's RPC account.
  const reads = limitPerMinute(120);
  const ballots = limitPerMinute(60);
  const proposals = limitPerMinute(10);
  router.param('id', uuidParam('id'));
  // Drafts are private: every public read of a draft id answers 404, like an unknown id.
  router.param('id', (req, _res, next, id) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const poll = deps.store.getPoll(id);
    if (poll && !canSeePoll(poll, req.user, deps.config.nowFn())) {
      next(new HttpError(404, 'poll not found', { code: 'NOT_FOUND' }));
      return;
    }
    next();
  });

  router.post(
    '/',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const created = await createPoll(deps, req.user, req.body || {});
      res.status(201).json(created);
    }),
  );

  // ERC-20 holders propose polls (POLL_PROPOSERS=holders or both). No account:
  // the signature of the holding address is the credential, as for a ballot.
  router.post(
    '/proposals/typed-data',
    asyncHandler(async (req, res) => {
      res.json(proposalTypedDataFor(deps, req.body || {}));
    }),
  );

  router.post(
    '/proposals',
    proposals,
    asyncHandler(async (req, res) => {
      res.status(201).json(await proposePoll(deps, req.body || {}));
    }),
  );

  router.patch(
    '/:id',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      res.json(await updatePoll(deps, req.user, req.params.id, req.body || {}));
    }),
  );

  router.post(
    '/:id/schedule',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      res.json(await schedulePoll(deps, req.user, req.params.id, req.body || {}));
    }),
  );

  router.post(
    '/:id/cancel',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      res.json(await cancelPoll(deps, req.user, req.params.id, req.body || {}));
    }),
  );

  router.post(
    '/:id/archive',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      res.json(await archivePoll(deps, req.user, req.params.id, req.body || {}));
    }),
  );

  router.post(
    '/:id/corrections',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      res.status(201).json(await correctPollResult(deps, req.user, req.params.id, req.body || {}));
    }),
  );

  router.post(
    '/:id/resolve-snapshot',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const poll = deps.store.getPoll(req.params.id);
      if (!poll) throw new HttpError(404, 'poll not found', { code: 'NOT_FOUND' });
      const resolved = await resolveAnnouncedSnapshot(deps, poll);
      res.json({ resolved, poll: getPollView(deps, poll.id, req.user) });
    }),
  );

  router.delete(
    '/:id',
    requireAuth,
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      res.json(await deleteDraftPoll(deps, req.user, req.params.id));
    }),
  );

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      nudgeSnapshots(deps);
      const archived = req.query.archived == null ? undefined : String(req.query.archived);
      res.json({ nfp: true, binding: false, polls: listPolls(deps, req.user, { archived }) });
    }),
  );

  router.get(
    '/:id/delegates',
    asyncHandler(async (req, res) => {
      res.json(delegatesView(deps, req.params.id));
    }),
  );

  router.get(
    '/:id/snapshot-proof',
    reads,
    asyncHandler(async (req, res) => {
      res.json(await snapshotProofView(deps, req.params.id, req.query.address));
    }),
  );

  router.get(
    '/:id/weight',
    reads,
    asyncHandler(async (req, res) => {
      res.json(await weightView(deps, req.params.id, req.query.address));
    }),
  );

  router.get(
    '/:id/typed-data',
    asyncHandler(async (req, res) => {
      const choices = String(req.query.choices || '')
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      res.json(typedDataFor(deps, req.params.id, req.query.address, choices, req.query.issuedAt, req.query.answers));
    }),
  );

  // Same, with the selection in the body (format 2 answers can be long).
  router.post(
    '/:id/typed-data',
    asyncHandler(async (req, res) => {
      const body = req.body || {};
      res.json(typedDataFor(deps, req.params.id, body.address, body.choices, body.issuedAt, body.answers));
    }),
  );

  router.post(
    '/:id/ballots',
    ballots,
    asyncHandler(async (req, res) => {
      const body = { ...(req.body || {}), pollId: req.params.id };
      res.status(201).json(await castBallot(deps, body));
    }),
  );

  // Starts (or joins) the tally job and answers 202 with its id; GET the same
  // path for progress. ?wait=1 waits for the job and answers with the result.
  // Body: { rpc: 'secondary' } retries on TOKEN_RPC_<id>_2 alone;
  // { exclude: [{ voter, reason }], confirmExclusion: true } proceeds past a
  // checkpoint mismatch, and the exclusion is published with the result.
  router.post(
    '/:id/tally',
    tallyActor,
    asyncHandler(async (req, res) => {
      const body = req.body || {};
      const out = deps.pollTally.start(req.user, req.params.id, {
        trigger: 'manual',
        rpc: body.rpc,
        exclude: body.exclude,
        confirmExclusion: body.confirmExclusion,
      });
      if (out.result) {
        res.json(out.result);
        return;
      }
      const wait = /^(1|true|yes)$/i.test(String(req.query.wait || '')) || body.wait === true;
      if (wait) {
        const result = await deps.pollTally.wait(req.params.id);
        const poll = deps.store.getPoll(req.params.id);
        res.json(result || presentResult(deps.store.getPollResult(req.params.id), poll));
        return;
      }
      res.status(202).json({
        nfp: true,
        binding: false,
        accepted: true,
        jobId: out.job.id,
        job: jobView(out.job, { full: true }),
        statusUrl: `/api/polls/${encodeURIComponent(req.params.id)}/tally`,
      });
    }),
  );

  router.get(
    '/:id/tally',
    asyncHandler(async (req, res) => {
      const poll = deps.store.getPoll(req.params.id);
      if (!poll) {
        res.status(404).json({ error: 'poll not found', code: 'NOT_FOUND', nfp: true });
        return;
      }
      const full = Boolean(req.user) && canTally(req.user, poll, deps.store);
      const job = deps.pollTally.status(poll.id);
      res.json({
        nfp: true,
        binding: false,
        pollId: poll.id,
        state: getPollView(deps, poll.id).state,
        autoTally: deps.pollTally.options.autoTally,
        job: jobView(job, { full }),
      });
    }),
  );

  router.get(
    '/:id/monitor',
    tallyActor,
    asyncHandler(async (req, res) => {
      res.json(await pollMonitorView(deps, req.params.id, req.user));
    }),
  );

  router.get(
    '/:id/results',
    asyncHandler(async (req, res) => {
      res.json(resultsView(deps, req.params.id));
    }),
  );

  router.get(
    '/:id/artifacts',
    asyncHandler(async (req, res) => {
      res.json(buildPollAuditorPack(deps, req.params.id));
    }),
  );

  router.get(
    '/:id/ballots.json',
    asyncHandler(async (req, res) => {
      res.json(disclosedBallots(deps, req.params.id));
    }),
  );

  router.get(
    '/:id/outcome.pdf',
    asyncHandler(async (req, res) => {
      const pdf = pollOutcomePdf(deps, req.params.id);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="token-poll-outcome.pdf"');
      res.send(pdf);
    }),
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      nudgeSnapshots(deps);
      res.json(getPollView(deps, req.params.id, req.user));
    }),
  );

  return router;
}
