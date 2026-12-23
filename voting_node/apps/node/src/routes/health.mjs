// NOT FOR PROFIT — civic public good, not a commercial product.

import { brandName } from '../branding.mjs';
import { Router } from 'express';

import { asyncHandler } from '../http.mjs';
import { publicProposalRules } from '../pollProposals.mjs';
import { mailTransport } from '../mailer.mjs';
import { publicDisclosureView } from '../disclosure.mjs';
import { AUTH_METHOD_TYPES, identityCaps } from '../identity.mjs';
import { PIN_MAX_LEN, PIN_MIN_LEN } from '../pin.mjs';
import { credentialProviderPublic } from '../credentials.mjs';
import { SHARED_DEPLOYMENT_NOTE } from '../cms.mjs';
import { listAggregators } from '../guardians/aggregate.mjs';
import { pingDatabase } from '../db.mjs';
import { pollsHealth } from '../pollMonitor.mjs';
import { offeredWays } from '../signInWays.mjs';
import { versionOf } from '../updates.mjs';

async function l2Probe(deps) {
  const rollup = deps.rollup;
  if (!rollup?.enabled) return { status: 'unconfigured', reason: null };
  if (typeof rollup.l2Health !== 'function') return { status: 'unknown', reason: null };
  try {
    const body = await rollup.l2Health();
    const status = ['ok', 'degraded', 'starting', 'standby', 'unreachable', 'unconfigured', 'unknown'].includes(body?.status)
      ? body.status
      : 'unknown';
    const reason = typeof body?.reason === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(body.reason) ? body.reason : null;
    return { status, reason: status === 'ok' ? null : reason };
  } catch {
    return { status: 'unreachable', reason: 'unreachable' };
  }
}

export function healthRouter(deps) {
  const router = Router();
  // Which state of the source this is. prover.sh takes the same one.
  router.get('/api/version', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ ...versionOf(deps.config), nfp: true });
  });
  router.get(['/health', '/api/health'], asyncHandler(async (req, res) => {
    const [db, l2, polls] = await Promise.all([
      pingDatabase(deps.config),
      l2Probe(deps),
      pollsHealth(deps).catch(() => ({ rpc: { status: 'unknown' } })),
    ]);
    db.backend = deps.store?.backend || db.backend;
    const now = deps.config.nowFn();
    const acceptedBallotsDisclosed = deps.store?.publishedAcceptedBallotsAll
      ? deps.store.publishedAcceptedBallotsAll(now, deps.config)
      : undefined;
    const mode = deps.writer?.mode?.() || 'active';
    res.set('x-zk-voting-mode', mode);
    // Postgres configured but unreachable: report it (503) so the
    // orchestrator's health check sees the Node cannot persist.
    res.status(db.ok ? 200 : 503).json({
      ok: db.ok,
      ready: db.ok,
      mode,
      db,
      acceptingWrites: deps.writer ? deps.writer.acceptingWrites() : true,
      epoch: deps.writer?.epoch?.() || 0,
      app: 'zk-voting',
      nfp: true,
      notForProfit: true,
      chainId: deps.config.chainId,
      product: 'zk-voting',
      voteFqdn: deps.config.voteFqdn || null,
      sharedDeployment: true,
      rollupConfigured: Boolean(deps.rollup?.enabled),
      l2,
      // Token polls only: TOKEN_RPC health, agreement and tally jobs. Never RPC URLs.
      ...(polls ? { polls } : {}),
      disclosure: publicDisclosureView(now, deps.config.disclosureIntervalSeconds, {
        delaySeconds: deps.config.disclosureDelaySeconds,
        resultsMinVotes: deps.config.resultsMinVotes,
        minBlockVotes: deps.config.disclosureMinBlockVotes,
        acceptedBallotsDisclosed,
      }),
    });
  }));
  return router;
}

export function configRouter(deps) {
  const router = Router();
  router.get(
    '/config',
    asyncHandler(async (_req, res) => {
      const now = deps.config.nowFn();
        res.json({
        nfp: true,
        app: 'zk-voting',
        product: brandName(),
        rpName: deps.config.rpName,
        rpID: deps.config.rpID,
        vote: {
          fqdn: deps.config.voteFqdn || null,
          origin: deps.config.voteFqdn ? `https://${deps.config.voteFqdn}` : null,
          note: deps.config.voteFqdn
            ? 'VOTE_FQDN is the public voting authority for this Node. Passkeys, the browser origin, and official links use this hostname.'
            : 'This site has no address of its own yet (VOTE_FQDN), so it can be used on this computer only.',
        },
        isDemo: deps.config.isDemo === true,
        clientBrand: deps.config.clientBrand || { active: false, name: '', logoUrl: '', href: '', subtitle: '' },
        chainId: deps.config.chainId,
        pollsEnabled: Boolean(deps.config.pollsEnabled),
        pollsReady: Boolean(deps.config.pollsReady),
        pollProposals: publicProposalRules(deps.config.pollProposals),
        votingToken: {
          configured: Boolean(deps.config.votingToken?.configured),
          chainId: deps.config.votingToken?.chainId || 1,
          address: deps.config.votingToken?.configured ? deps.config.votingToken.address : null,
          reason: deps.config.pollsEnabled && !deps.config.votingToken?.configured
            ? deps.config.votingToken?.reason || 'unset'
            : null,
          readOnly: true,
        },
        origins: deps.config.origins,
        sharedDeployment: true,
        sharedDeploymentNote: SHARED_DEPLOYMENT_NOTE,
        rollup: {
          configured: Boolean(deps.rollup?.enabled),
          address: deps.rollup?.client?.address || null,
          chainId: deps.rollup?.client?.chainId || null,
          version: deps.rollup?.version || deps.config.rollup?.version || 1,
          l2Id: deps.rollup?.client?.l2Id ?? null,
          note: !deps.rollup?.enabled
            ? 'Civic votes are not set up on this site yet (/setup). Polls work.'
            : deps.rollup.version === 2
              ? "Civic votes are on this site's own L2, on ZkVotingRollupV2. Every ballot is made and proved on the voter's device, and L1 checks the result. Polls stay on this node."
              : 'Civic votes settle on ZkVotingRollup, the one L1 contract. Results are decrypted only as the final sum and certified on L1. Polls stay on this node.',
        },
        allowRevote: deps.config.allowRevote === true,
        coercion: {
          policy: 'one-ballot-per-nullifier',
          receiptsProveChoice: false,
        },
        receipts: {
          schema: 'zk-voting.receipt.v1',
          proveChoice: false,
          email: true,
          emailVendor: mailTransport(deps.config),
          verifyPath: '/receipt',
          pdfProtected: true,
          pdfModify: false,
          pdfEncryption: 'standard-r3-rc4-128',
          hashAlgo: 'sha256',
          hashOf: 'pdf-bytes',
          note: 'After a ballot is accepted, the voter may email a hash-only receipt (body + locked PDF). The PDF uses Standard Security so it cannot be edited. Paste the proof or drop the PDF at /receipt to confirm it counted and was not modified. Never lists a candidate or option. Public turnout is an hourly snapshot.',
        },
        outcomes: {
          schema: 'zk-voting.outcomes.v1',
          portal: '/outcomes',
          verifyPath: '/outcomes',
          phases: ['before', 'during', 'after'],
          proveChoice: false,
          unofficialCounts: false,
          officialReport: {
            schema: 'zk-voting.outcome-report.v1',
            pdfProtected: true,
            pdfModify: false,
            pdfEncryption: 'standard-r3-rc4-128',
            hashAlgo: 'sha256',
            hashOf: 'pdf-bytes',
            qr: true,
            integrity: 'hmac-sha256',
            verifyPath: '/outcomes/verify',
            defaultSubscribeOnVote: false,
            unsubscribeByException: false,
            issuedAfter: 'cutoff-expired-and-tallied',
            note: 'After voting time expires and a tally is posted, subscribers receive a locked official PDF (counts, start, end). Subscription is opt-in and never created by casting a ballot. QR and hash seals cannot be removed from the admin template.',
          },
          note: 'Public monitor of every election, grouped before / during / after voting from chain and election state. Runs the auditor pack plus freeze-root and L1 checks. Final tally option counts appear only after a tally. Excluded ballots are not counted. Separate from /receipt and from unofficial horse-race totals.',
        },
        disclosure: publicDisclosureView(now, deps.config.disclosureIntervalSeconds, {
          delaySeconds: deps.config.disclosureDelaySeconds,
          resultsMinVotes: deps.config.resultsMinVotes,
          minBlockVotes: deps.config.disclosureMinBlockVotes,
          acceptedBallotsDisclosed: deps.store?.publishedAcceptedBallotsAll
            ? deps.store.publishedAcceptedBallotsAll(now, deps.config)
            : undefined,
        }),
        identity: {
          methods: [...AUTH_METHOD_TYPES],
          oneActiveEthAddress: true,
          onePrimaryEmail: true,
          maxPasskeys: identityCaps().passkeys,
          maxEmails: identityCaps().emails,
          maxSmartCards: identityCaps().smartCards,
          maxCivicIds: identityCaps().civicIds,
          civicIdKinds: ['drivers_license', 'passport'],
          credentialProvider: credentialProviderPublic(deps.config),
          registrationApproval: 'civil_officer',
          votePin: {
            required: true,
            minLength: PIN_MIN_LEN,
            maxLength: PIN_MAX_LEN,
            keypad: 'phone-3x3-zero',
            scrambleOnVote: true,
            keyboardEntry: false,
          },
          note: 'A person may verify email, Web3 wallet, smart-card reader, driver’s license or passport, and passkey. Up to 5 passkeys, 5 emails, 5 smart cards, and 5 licenses/passports; exactly one email is primary. Extra Ethereum addresses must be signature-verified. Only one Ethereum address is active. For polls there is a 4–8 digit vote PIN, set on the profile and typed on a scrambled phone keypad when the ballot is handed in (no keyboard). A voter requests election registration; a registrar or clerk of that election’s jurisdiction approves. Civil officers may revoke an expired card or license. Document images and full ID numbers are not stored.',
        },
        tally: {
          schemes: deps.config.allowMockProofs ? ['sum_only', 'site_key', 'opens_ballots'] : ['site_key', 'opens_ballots'],
          defaultScheme: deps.config.allowMockProofs ? 'sum_only' : 'site_key',
          demoEncryption: 'p256-ecies-aesgcm-v1',
          guardians: 'p256-feldman-dkg-v1',
          aggregation: 'undecided',
          aggregators: listAggregators(),
          production: false,
          note: 'Ballots are encrypted in the browser with a proof that each one is a valid vote. Only their sum is opened, with a proof anyone can check (tally.proof). site_key: this node holds the key, so its operator could open a single ballot, but not say whose it is. opens_ballots: t of n guardians hold the key together and the node does not have it (NON-PRODUCTION).',
        },
        proving: {
          // The project's first circuits. The keys stay for whoever reads them.
          path: 'retired',
          ceremony: 'retired',
          mockVerifierDefault: deps.config.useMockVerifier === true,
          provingPath: Boolean(deps.config.provingPath),
          hashScheme: deps.config.hashScheme || 'zk-voting.hash.keccak-dev-v1',
          circuitHashScheme: 'zk-voting.hash.poseidon-bn254-x5-t3-v1',
          poseidonWired: true,
          groth16: 'untrusted-local-fixture-or-missing-keys',
          note: 'Retired in December 2026: the first circuits (Groth16 on BN254) and their ceremony. No vote that is counted uses them. Civic votes are proved with Plonky2, which needs no trusted setup, and the ballots of polls carry proofs on P-256 (tally). hashScheme is that of this node\'s own Merkle trees.',
        },
        ballot: {
          methods: ['plurality', 'ranked_choice'],
          defaultMethod: 'plurality',
          questionTypes: ['YES_NO', 'SINGLE_CHOICE', 'MULTI_CHOICE', 'RANKED', 'MEASURE', 'ARTICLE'],
          note: 'ranked_choice is instant-runoff (IRV). On-chain v1 may keep the method inside ballotSpecHash; ElectionParams has no method enum.',
        },
        mail: {
          webhookConfigured: Boolean(deps.config.mailWebhookUrl),
          note: 'Role-promotion mail is queued on the Node. It is never written on chain.',
        },
        auth: {
          allowDevLogin: Boolean(deps.config.allowDevLogin),
          ...offeredWays(deps.config, { mail: Boolean(deps.mailer?.ready) }),
          requireEmailMfa: Boolean(deps.config.requireEmailMfa),
          // "ses", "smtp" or null: whichever mail service this site has.
          emailMfaVendor: mailTransport(deps.config),
          sesConfigured: Boolean(deps.config.sesFromAddress && deps.config.awsRegion),
          smtpConfigured: Boolean(deps.config.smtpHost && deps.config.smtpFrom),
          allowSmartCardMock: Boolean(deps.config.allowSmartCardMock),
          allowCivicIdMock: Boolean(deps.config.allowCivicIdMock),
          terms: {
            path: '/terms',
            pdfPath: '/terms.pdf',
            hashAlgo: 'sha256',
            hashOf: 'pdf-bytes',
            plainTextHashOf: 'terms-markdown',
            notifyOnSignIn: true,
            note: 'Acceptance records SHA-256 of the exact Terms PDF bytes (the attachment of the mail). plainTextSha256 is SHA-256 of the /terms plain text. Sign-in emails that PDF and a /terms link once per member per plain-text hash, and stores the hash only after a successful send.',
          },
          note: 'Sign in with a passkey, email, a bound Ethereum wallet (signature), a smart-card reader, or a hashed driver’s license/passport, as far as this site offers them. Where requireEmailMfa is on, every way but the dev login also takes a one-time code by email; an email address, a license and a passport always do. Any mail service will do. For polls a vote PIN is set on the profile and typed on a scrambled keypad when the ballot is handed in. Dev login is a local/test fallback only.',
        },
      });
    }),
  );
  return router;
}
