// NOT FOR PROFIT — civic public good, not a commercial product.
// The office in plain words (../office.mjs, public/office-votes.js). What it changes goes to the
// same addresses as from the back office: /api/elections and /api/elections/:id/rollup.
//
//   GET /api/office/votes        every vote that you run, and what the form for a new one needs
//   GET /api/office/votes/:id    one of them

import { Router } from 'express';

import { requireAuth } from '../auth.mjs';
import { asyncHandler, HttpError } from '../http.mjs';
import { uuidParam } from '../recordIds.mjs';

export function officeRouter({ store, office }) {
  const router = Router();
  router.param('id', uuidParam('id'));
  router.use(requireAuth, (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get(
    '/votes',
    asyncHandler(async (req, res) => {
      const about = office.about(req.user);
      const votes = await office.list(req.user);
      if (!about.mayMake && !votes.length) throw new HttpError(403, 'this page is for people who run votes', { code: 'NOT_AN_OFFICER' });
      res.json({ votes, about, nfp: true });
    }),
  );
  router.get(
    '/votes/:id',
    asyncHandler(async (req, res) => {
      const election = store.requireElection(req.params.id);
      if (!office.mayOpen(req.user, election)) throw new HttpError(403, 'you do not run this vote', { code: 'NOT_YOUR_VOTE' });
      res.json({ vote: await office.row(election, req.user), about: office.about(req.user), nfp: true });
    }),
  );
  return router;
}
