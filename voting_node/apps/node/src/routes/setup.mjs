// NOT FOR PROFIT — civic public good, not a commercial product.
// First-run setup API (/api/setup).
//
//   GET  /api/setup                    public status: does a super admin exist,
//                                      is setup finished, chain id and source
//   POST /api/setup/admin/begin        no super admin yet: passkey options for
//                                      the seeded super admin row
//   POST /api/setup/admin/finish       no super admin yet: verify the passkey,
//                                      claim the row (first finish wins)
//   PUT  /api/setup/chain-id           super admin, before setup is finished,
//                                      only when CHAIN_ID is not set in env
//   PUT  /api/setup/ceremony           retired with the Groth16 ceremony, as the
//                                      next two (no page asks for them): is there
//                                      a public entropy ceremony, and its host
//   PUT  /api/setup/entropy            super admin, before finish: save the
//                                      closed ceremony's output or local
//                                      entropy (zke1 string), or skip
//   GET  /api/setup/entropy            super admin: the saved entropy value
//   PUT  /api/setup/site               super admin, before finish: the
//                                      product name (same rules as Site
//                                      admin > Layout); the rest of step 5
//                                      comes from env (./setup.sh) and is
//                                      shown read-only in setupStatus.site
//   POST /api/setup/complete           super admin: mark setup finished
//
//   GET  /api/setup/voting             super admin: where civic votes are counted
//   PUT  /api/setup/voting             super admin: choose. A public network is
//                                      only prepared by this
//   GET  /api/setup/voting/next        super admin: the account to send ETH to for
//                                      that network, and how starting the L2 goes
//   POST /api/setup/voting/next/start  super admin: start this site's L2 there
//   DELETE /api/setup/voting/next      super admin: forget that network
//   GET  /api/setup/polls              super admin: step 7, token polls (ERC-20)
//   POST /api/setup/polls/check        super admin: live checks on token + RPC
//   POST /api/setup/polls/start-block  super admin: find the token's deploy block
//   PUT  /api/setup/polls              super admin: save (restarts the node)
//   GET  /api/setup/mail               super admin: step 8, email delivery
//   POST /api/setup/mail/test          super admin: send one test email
//   PUT  /api/setup/mail               super admin: save (restarts the node)
//   Steps 6-8 stay changeable after setup finishes; they write INSTALL_DIR and
//   never return a password, secret key or full RPC address.
//
//   GET  /api/setup/rollup             super admin: step 6, the rollup
//                                      connection (ZkVotingRollup address,
//                                      L1 chain, node account and its L1
//                                      balance, L2 operator reachability)
//
// ROLLUP_PRIVATE_KEY and L2_BALLOT_TOKEN live in env only; nothing here returns them.
//
// Once a super admin holds a sign-in factor, the admin endpoints answer 409
// SETUP_ADMIN_EXISTS for ever. The admin endpoints always require a setup
// token (header x-setup-token or body.setupToken). An environment token stays
// valid until a super admin exists. A token minted because SETUP_TOKEN was
// empty is consumed when the claim succeeds.

import { Router } from 'express';

import { requireSuperAdmin } from '../auth.mjs';
import { resolveRequestWebAuthn } from '../config.mjs';
import { BRAND_NAME_MAX, brandDefaults, cleanBrandText, isSafeBrandText } from '../branding.mjs';
import { asyncHandler, HttpError } from '../http.mjs';
import { isClaimedPerson } from '../identity.mjs';
import { secretsEqual } from '../secureCompare.mjs';
import {
  ADMIN_HANDLE_RE,
  CHAIN_ID_PRESETS,
  chainIdInfo,
  hasClaimedSuperAdmin,
  parseChainId,
  readSetup,
  setupMeta,
  unclaimedSuperAdmin,
} from '../setup.mjs';
import { appendSiteAudit } from '../siteAudit.mjs';
import { forgetNext, nextStatus, saveVotingMode, startNext, votingSetupStatus } from '../votingSetup.mjs';
import { checkTokenSetup, findTokenStartBlock, pollsSetupStatus, savePollsSetup } from '../pollsSetup.mjs';
import { mailSetupStatus, saveMailSetup, sendSetupTestMail } from '../mailSetup.mjs';
import { insecurePublicUrl, settingSource } from '../platformEnv.mjs';
import { LANGUAGE_NAMES } from '../settings.mjs';
import { parseIdentityInput, resolveSiteIdentity } from '../siteIdentity.mjs';
import { NEW_SITE_WAYS } from '../signInWays.mjs';
import { requireAcceptedTerms } from '../terms.mjs';
import {
  ENTROPY_MODES,
  entropyInfo,
  entropyPublic,
  normalizeCeremonyUrl,
  parseEntropyString,
} from '../entropy.mjs';

/**
 * Step 5, super admin only: what the environment (./setup.sh, .env) set for
 * this deployment. Never a secret: the database is reported by kind and the
 * setup token as set / not set.
 */
export function siteInfo(deps) {
  const { config, layoutService, settings } = deps;
  const look = layoutService?.effective().layout || {};
  const branding = look.branding || {};
  const saved = layoutService?.saved().branding || {};
  const language = settings?.view('DEFAULT_LANGUAGE');
  return {
    voteFqdn: config.voteFqdn || null,
    publicOrigin: config.origins?.[0] || null,
    rpId: config.rpID || null,
    trustProxy: config.trustProxy === undefined || config.trustProxy === false ? null : String(config.trustProxy),
    port: config.port ?? null,
    database: config.databaseUrl ? 'postgres' : 'json',
    setupTokenSet: Boolean(config.setupToken),
    productName: branding.productName || brandDefaults().name,
    productNameDefault: brandDefaults().name,
    productNameSaved: Boolean(saved.productName),
    logoUrl: saved.logoUrl || null,
    colour: look.theme?.light?.project || null,
    language: language ? { value: language.value, fixed: language.fixed, options: Object.entries(LANGUAGE_NAMES) } : null,
    env: 'VOTE_FQDN, ZK_VOTING_PORT, TRUST_PROXY, DATABASE_URL, BRAND_NAME',
    // Where each value came from: "environment" (typed by the operator), "platform"
    // (derived from the hosting platform, e.g. Coolify's domain), or "unset".
    sources: {
      voteFqdn: settingSource('VOTE_FQDN'),
      publicBaseUrl: settingSource('PUBLIC_BASE_URL'),
      trustProxy: settingSource('TRUST_PROXY'),
      database: settingSource('DATABASE_URL'),
    },
    publicBaseUrl: config.publicBaseUrl || null,
    // Who runs this site and which project it runs (src/siteIdentity.mjs).
    identity: resolveSiteIdentity({ saved: deps.store?.data?.siteIdentity }),
    // Passkeys need HTTPS on any real host name. A Coolify test domain is often plain http.
    insecureHttp: insecurePublicUrl(config.publicBaseUrl, config.voteFqdn),
  };
}

export function setupStatus(deps, req) {
  const { config, store } = deps;
  const adminExists = hasClaimedSuperAdmin(store, isClaimedPerson);
  const setup = readSetup(store);
  const chain = chainIdInfo(config, store);
  const seed = unclaimedSuperAdmin(store, isClaimedPerson);
  const viewerIsSuper = Boolean(req?.user && req.user.role === 'platform_super_admin');
  const setupComplete = Boolean(setup.completedAt);
  return {
    nfp: true,
    needsAdmin: !adminExists,
    setupComplete,
    // The SPA sends a new visitor to /setup while no super admin exists, and
    // the super admin back to /setup until they finish the remaining steps.
    redirect: Boolean(config.firstRunRedirect) && (!adminExists || (viewerIsSuper && !setupComplete)),
    setupTokenRequired: !adminExists && Boolean(config.setupToken),
    setupTokenSource: !adminExists
      ? config.setupTokenConsumed
        ? null
        : config.setupTokenGenerated
          ? 'generated'
          : config.setupToken
            ? 'environment'
            : null
      : null,
    suggestedHandle: !adminExists ? seed?.handle || config.adminHandle || 'admin' : null,
    chainId: { value: chain.chainId, source: chain.source, fixed: chain.fixed, env: 'CHAIN_ID' },
    chainIdPresets: CHAIN_ID_PRESETS,
    entropy: entropyPublic(entropyInfo(config, store)),
    site: viewerIsSuper ? siteInfo(deps) : null,
    completedAt: setup.completedAt || null,
  };
}

export function setupRouter(deps) {
  const { store, config, passkeys, mfa } = deps;
  const router = Router();

  function refuseIfAdminExists() {
    if (hasClaimedSuperAdmin(store, isClaimedPerson)) {
      throw new HttpError(409, 'a platform super admin already exists; first-run setup is closed', {
        code: 'SETUP_ADMIN_EXISTS',
      });
    }
  }

  function checkSetupToken(req) {
    if (config.setupTokenConsumed) {
      throw new HttpError(403, 'setup token already used', { code: 'SETUP_TOKEN_USED' });
    }
    const provided = req.get('x-setup-token') || req.body?.setupToken || '';
    if (!config.setupToken || !secretsEqual(config.setupToken, provided)) {
      throw new HttpError(403, 'setup token required', { code: 'SETUP_TOKEN_REQUIRED' });
    }
  }

  function seedRow() {
    let seed = unclaimedSuperAdmin(store, isClaimedPerson);
    if (!seed) {
      throw new HttpError(409, 'no unclaimed super admin row to set up', { code: 'SETUP_NO_SEED' });
    }
    return seed;
  }

  function validHandle(raw, seed) {
    const handle = String(raw ?? seed.handle ?? '').trim();
    if (!ADMIN_HANDLE_RE.test(handle)) {
      throw new HttpError(400, 'handle must be 2–32 letters, digits, dot, dash or underscore', {
        code: 'SETUP_BAD_HANDLE',
      });
    }
    const other = store.getUserByHandle(handle);
    if (other && other.id !== seed.id) {
      throw new HttpError(409, 'that handle is taken', { code: 'SETUP_HANDLE_TAKEN' });
    }
    return handle;
  }

  router.get('/', (req, res) => {
    res.json(setupStatus(deps, req));
  });

  router.post(
    '/admin/begin',
    asyncHandler(async (req, res) => {
      refuseIfAdminExists();
      checkSetupToken(req);
      requireAcceptedTerms(req.body || {});
      const seed = seedRow();
      const handle = validHandle(req.body?.handle, seed);
      // The seed row keeps its id; the handle is applied only when the
      // passkey verifies, so a begin that is never finished changes nothing.
      const options = await passkeys.beginRegister({
        user: { ...seed, handle },
        handle,
        acceptedTerms: true,
        webauthn: resolveRequestWebAuthn(config, req),
      });
      res.json({ ...options, publicKey: options, rpName: config.rpName, handle, nfp: true });
    }),
  );

  router.post(
    '/admin/finish',
    asyncHandler(async (req, res) => {
      refuseIfAdminExists();
      checkSetupToken(req);
      const seed = seedRow();
      const handle = validHandle(req.body?.handle, seed);
      let result;
      try {
        result = await passkeys.finishRegister({ body: req.body, user: null, handle, claimSeedOnly: seed.id });
      } catch (err) {
        // Two visitors raced: the other one's passkey landed first.
        if (hasClaimedSuperAdmin(store, isClaimedPerson)) {
          throw new HttpError(409, 'a platform super admin already exists; first-run setup is closed', {
            code: 'SETUP_ADMIN_EXISTS',
          });
        }
        throw err;
      }
      const account = store.getUser(result.user.id) || result.user;
      if (account.role !== 'platform_super_admin') {
        throw new HttpError(409, 'setup did not claim the super admin row', { code: 'SETUP_ADMIN_EXISTS' });
      }
      if (handle !== account.handle && !store.getUserByHandle(handle)) account.handle = handle;
      const setup = setupMeta(store);
      setup.adminCreatedAt = new Date().toISOString();
      setup.adminUserId = account.id;
      await store.persist();
      // Wallets, cards and document numbers are for sites that ask for them.
      if (deps.settings && !deps.settings.view('SIGN_IN_METHODS').fixed) await deps.settings.save('SIGN_IN_METHODS', NEW_SITE_WAYS, account);
      if (config.setupTokenGenerated) config.setupTokenConsumed = true;
      if (!config.quiet) console.info('[zk-voting] first-run setup: platform super admin created');
      const payload = await mfa.completeFactor(res, {
        user: account,
        factor: 'passkey',
        acceptedTerms: true,
      });
      res.json({ ...payload, setup: setupStatus(deps, { user: account }) });
    }),
  );

  router.put(
    '/chain-id',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const info = chainIdInfo(config, store);
      if (info.fixed) {
        throw new HttpError(409, 'CHAIN_ID is fixed by the environment', {
          code: 'CHAIN_ID_FIXED_BY_ENV',
          chainId: info.chainId,
        });
      }
      if (readSetup(store).completedAt) {
        throw new HttpError(409, 'setup is finished; set CHAIN_ID in the environment to change it', {
          code: 'SETUP_COMPLETE',
        });
      }
      const chainId = parseChainId(req.body?.chainId);
      if (chainId === null) {
        throw new HttpError(400, 'chainId must be a positive integer', { code: 'SETUP_BAD_CHAIN_ID' });
      }
      const setup = setupMeta(store);
      setup.chainId = chainId;
      setup.chainIdSetAt = new Date().toISOString();
      await store.persist();
      res.json(setupStatus(deps, req));
    }),
  );

  function refuseIfComplete(what) {
    if (readSetup(store).completedAt) {
      throw new HttpError(409, `setup is finished; set ${what} in the environment to change it`, {
        code: 'SETUP_COMPLETE',
      });
    }
  }

  router.put(
    '/ceremony',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      if (config.entropyCeremonyUrlEnv) {
        throw new HttpError(409, 'ENTROPY_CEREMONY_URL is fixed by the environment', {
          code: 'ENTROPY_CEREMONY_FIXED_BY_ENV',
        });
      }
      refuseIfComplete('ENTROPY_CEREMONY_URL');
      const enabled = req.body?.enabled;
      if (typeof enabled !== 'boolean') {
        throw new HttpError(400, 'enabled must be true or false', { code: 'SETUP_BAD_CEREMONY' });
      }
      const setup = setupMeta(store);
      const entropy = { ...(setup.entropy || {}) };
      if (enabled) {
        const url = normalizeCeremonyUrl(req.body?.url);
        if (!url) {
          throw new HttpError(400, 'ceremony host must be a hostname or https URL, for example ceremony.example.org', {
            code: 'SETUP_BAD_CEREMONY_URL',
          });
        }
        entropy.ceremony = true;
        entropy.ceremonyUrl = url;
      } else {
        entropy.ceremony = false;
        entropy.ceremonyUrl = null;
        // A pasted ceremony output no longer applies without a ceremony.
        if (entropy.mode === 'ceremony') {
          entropy.mode = null;
          entropy.value = null;
        }
      }
      setup.entropy = entropy;
      await store.persist();
      res.json(setupStatus(deps, req));
    }),
  );

  // Site identity: the footer contact, the contracting offer, and the source / project /
  // forum links. Super admin; stays editable after setup finishes.
  router.put(
    '/identity',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      let parsed;
      try {
        parsed = parseIdentityInput(req.body || {});
      } catch (err) {
        throw new HttpError(400, err.message, { code: 'SETUP_BAD_IDENTITY' });
      }
      const before = { ...(store.data.siteIdentity || {}) };
      const next = { ...before };
      for (const [k, v] of Object.entries(parsed)) {
        if (v === null) delete next[k];
        else next[k] = v;
      }
      store.data.siteIdentity = next;
      await appendSiteAudit(store, {
        actor: req.user,
        method: 'PUT',
        path: '/api/setup/identity',
        area: 'setup',
        action: 'site identity saved',
        before,
        after: next,
      });
      res.json(setupStatus(deps, req));
    }),
  );

  // Where civic votes are counted (src/votingSetup.mjs). Unlike the chain id, this stays
  // changeable after setup finishes, whenever no civic vote is going on.
  const canRestart = () => typeof deps.requestRestart === 'function';
  router.get('/voting', requireSuperAdmin, (_req, res) => {
    res.set('cache-control', 'no-store');
    res.json({ nfp: true, ...votingSetupStatus(deps) });
  });

  router.put(
    '/voting',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const saved = await saveVotingMode(deps, req.body || {});
      await appendSiteAudit(store, {
        actor: req.user,
        method: 'PUT',
        path: '/api/setup/voting',
        area: 'setup',
        action: saved.applied ? 'voting mode saved' : 'public network chosen',
        after: { mode: saved.mode, network: saved.network },
      });
      const restarting = saved.applied && canRestart();
      res.json({ nfp: true, saved, restarting, ...votingSetupStatus(deps) });
      // The node and the l2 operator read these settings at start-up.
      if (restarting) deps.requestRestart();
    }),
  );

  router.get(
    '/voting/next',
    requireSuperAdmin,
    asyncHandler(async (_req, res) => {
      res.set('cache-control', 'no-store');
      res.json({ nfp: true, ...(await nextStatus(deps)) });
    }),
  );

  router.post(
    '/voting/next/start',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const { user } = req;
      // It goes on when this request is over; nextStatus() says how.
      const refused = await Promise.race([
        startNext(deps, {
          onDone: async (made) => {
            await appendSiteAudit(store, { actor: user, method: 'POST', path: '/api/setup/voting/next/start', area: 'setup', action: 'own L2 started', after: made });
            if (canRestart()) deps.requestRestart();
          },
        }).then(() => null, (err) => err),
        new Promise((resolve) => setTimeout(resolve, 3_000, null)),
      ]);
      if (refused) throw refused;
      res.status(202).json({ nfp: true, ...votingSetupStatus(deps) });
    }),
  );

  router.delete(
    '/voting/next',
    requireSuperAdmin,
    asyncHandler(async (_req, res) => {
      forgetNext(deps);
      res.json({ nfp: true, ...votingSetupStatus(deps) });
    }),
  );

  // Token polls (src/pollsSetup.mjs).
  router.get('/polls', requireSuperAdmin, (_req, res) => {
    res.set('cache-control', 'no-store');
    res.json({ nfp: true, ...pollsSetupStatus(deps) });
  });

  router.post(
    '/polls/check',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      res.json({ nfp: true, ...(await checkTokenSetup(deps, req.body || {})) });
    }),
  );

  router.post(
    '/polls/start-block',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      res.json({ nfp: true, ...(await findTokenStartBlock(deps, req.body || {})) });
    }),
  );

  router.put(
    '/polls',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const saved = await savePollsSetup(deps, req.body || {});
      await appendSiteAudit(store, {
        actor: req.user,
        method: 'PUT',
        path: '/api/setup/polls',
        area: 'setup',
        action: 'token polls saved',
        after: { enabled: saved.enabled, token: saved.check?.token?.address || null, startBlock: saved.check?.startBlock || null },
      });
      const restarting = typeof deps.requestRestart === 'function';
      res.json({ nfp: true, saved: { enabled: saved.enabled }, check: saved.check, restarting, ...pollsSetupStatus(deps) });
      if (restarting) deps.requestRestart();
    }),
  );

  // Email delivery (src/mailSetup.mjs).
  router.get('/mail', requireSuperAdmin, (_req, res) => {
    res.set('cache-control', 'no-store');
    res.json({ nfp: true, ...mailSetupStatus(deps) });
  });

  router.post(
    '/mail/test',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      res.json({ nfp: true, ...(await sendSetupTestMail(deps, req.body || {}, deps.mailTestImpl ? { createMailerImpl: deps.mailTestImpl } : {})) });
    }),
  );

  router.put(
    '/mail',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const saved = saveMailSetup(deps, req.body || {});
      await appendSiteAudit(store, {
        actor: req.user,
        method: 'PUT',
        path: '/api/setup/mail',
        area: 'setup',
        action: 'email delivery saved',
        after: { transport: saved.transport },
      });
      const restarting = typeof deps.requestRestart === 'function';
      res.json({ nfp: true, saved, restarting, ...mailSetupStatus(deps) });
      if (restarting) deps.requestRestart();
    }),
  );

  router.get(
    '/rollup',
    requireSuperAdmin,
    asyncHandler(async (_req, res) => {
      res.json({ nfp: true, ...(await rollupSetupStatus(deps)) });
    }),
  );

  router.get('/entropy', requireSuperAdmin, (req, res) => {
    res.set('cache-control', 'no-store');
    const info = entropyInfo(config, store);
    res.json({ nfp: true, entropy: { ...entropyPublic(info), value: info.value } });
  });

  router.put(
    '/entropy',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      if (config.entropyEnv) {
        throw new HttpError(409, 'ZK_ENTROPY is fixed by the environment', { code: 'ENTROPY_FIXED_BY_ENV' });
      }
      refuseIfComplete('ZK_ENTROPY');
      const mode = req.body?.mode;
      if (!ENTROPY_MODES.includes(mode)) {
        throw new HttpError(400, 'mode must be ceremony, local or skip', { code: 'SETUP_BAD_ENTROPY_MODE' });
      }
      const setup = setupMeta(store);
      const entropy = { ...(setup.entropy || {}) };
      if (mode === 'skip') {
        entropy.mode = 'skip';
        entropy.value = null;
      } else {
        const parsed = parseEntropyString(req.body?.value);
        if (!parsed.ok) {
          throw new HttpError(400, `entropy value rejected: ${parsed.error}`, { code: 'SETUP_BAD_ENTROPY' });
        }
        if (parsed.source !== mode) {
          throw new HttpError(400, `that is a ${parsed.source} entropy string, not ${mode}`, {
            code: 'SETUP_ENTROPY_SOURCE_MISMATCH',
          });
        }
        if (mode === 'ceremony' && entropyInfo(config, store).ceremony.enabled !== true) {
          throw new HttpError(409, 'say there is a ceremony (PUT /api/setup/ceremony) before saving its output', {
            code: 'SETUP_NO_CEREMONY',
          });
        }
        entropy.mode = mode;
        entropy.value = parsed.value;
      }
      entropy.savedAt = new Date().toISOString();
      setup.entropy = entropy;
      await store.persist();
      res.json(setupStatus(deps, req));
    }),
  );

  // The site's name, contact, logo, main colour and first language, in one go. Afterwards each has
  // its page in Site admin.
  router.put(
    '/site',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      if (readSetup(store).completedAt) {
        throw new HttpError(409, 'setup is finished; change this in Site admin', { code: 'SETUP_COMPLETE' });
      }
      const { layoutService, settings, files } = deps;
      if (!layoutService) throw new HttpError(503, 'layout service unavailable');
      const body = req.body || {};
      const bad = (text, code = 'SETUP_BAD_SITE') => new HttpError(400, text, { code });
      const before = layoutService.saved();
      const next = structuredClone(before);
      if (body.productName !== undefined) {
        const raw = body.productName;
        if (typeof raw !== 'string') throw bad('productName must be a string ("" = default)', 'SETUP_BAD_NAME');
        let name = cleanBrandText(raw, BRAND_NAME_MAX);
        if (raw.trim() && (!name || !isSafeBrandText(raw.trim(), BRAND_NAME_MAX))) {
          throw bad(`The name must be 1 to ${BRAND_NAME_MAX} plain characters.`, 'SETUP_BAD_NAME');
        }
        // Same rule as Site admin: the env / built-in default is saved as "" (inherit), so a
        // later BRAND_NAME change still applies.
        if (name === brandDefaults().name) name = '';
        next.branding = { ...next.branding, productName: name };
      }
      if (body.logo !== undefined) {
        const url = body.logo ? files?.url(String(body.logo)) : '';
        if (body.logo && !url) throw bad('The logo is not there any more; choose it again.');
        next.branding = { ...next.branding, logoUrl: url };
      }
      if (body.colour !== undefined) {
        const colour = String(body.colour || '').trim();
        if (colour && !/^#[0-9a-f]{6}$/i.test(colour)) throw bad('The colour must look like #1d4ed8.');
        const light = { ...next.theme?.light };
        if (colour) light.project = colour;
        else delete light.project;
        next.theme = { ...next.theme, light };
      }
      let contact = null;
      if (body.contactEmail !== undefined) {
        try {
          contact = parseIdentityInput({ contactEmail: body.contactEmail });
        } catch (err) {
          throw bad(err.message, 'SETUP_BAD_IDENTITY');
        }
      }
      if (body.language !== undefined && !settings?.view('DEFAULT_LANGUAGE').fixed) await settings.save('DEFAULT_LANGUAGE', body.language, req.user);
      if (JSON.stringify(next) !== JSON.stringify(before)) {
        await layoutService.save(next);
        const seen = ({ branding, theme }) => ({ productName: branding?.productName || null, logoUrl: branding?.logoUrl || null, colour: theme?.light?.project || null });
        await appendSiteAudit(store, { actor: req.user, area: 'layout', action: 'layout.update', method: req.method, path: req.originalUrl, before: seen(before), after: seen(next) });
      }
      if (contact && contact.contactEmail !== (store.data.siteIdentity?.contactEmail || '')) {
        const was = { ...(store.data.siteIdentity || {}) };
        store.data.siteIdentity = { ...was, ...contact };
        await appendSiteAudit(store, { actor: req.user, method: req.method, path: req.originalUrl, area: 'setup', action: 'site identity saved', before: was, after: store.data.siteIdentity });
      }
      res.json(setupStatus(deps, req));
    }),
  );

  router.post(
    '/complete',
    requireSuperAdmin,
    asyncHandler(async (req, res) => {
      const setup = setupMeta(store);
      if (!setup.completedAt) {
        const info = chainIdInfo(config, store);
        // Pin the chain id the install launched with, so a later default
        // change cannot move an existing deployment.
        if (!info.fixed && setup.chainId == null) setup.chainId = info.chainId;
        setup.completedAt = new Date().toISOString();
        await store.persist();
      }
      res.json(setupStatus(deps, req));
    }),
  );

  return router;
}

async function rollupSetupStatus(deps) {
  const cfg = deps.config.rollup || {};
  const rollup = deps.rollup || null;
  const client = rollup?.client || null;
  const out = {
    configured: Boolean(rollup?.enabled),
    address: client?.address || cfg.address || null,
    chainId: client?.chainId ?? cfg.chainId ?? null,
    l2Id: client?.l2Id || null,
    nodeAccount: client?.account || null,
    funding: null,
    l2: null,
    problems: [],
  };
  if (!client) {
    out.problems.push(cfg.address ? 'the rollup settings are not complete' : 'no rollup contract is chosen');
    return out;
  }
  if (!client.account) out.problems.push('this site has no Ethereum account of its own (ROLLUP_PRIVATE_KEY)');
  if (client.version === 2 && !client.l2Id) out.problems.push('this site has no L2 on the contract yet');
  try {
    const funding = await rollup.funding();
    if (funding) out.funding = { ...funding, accountWei: String(funding.accountWei ?? ''), operatorWei: String(funding.operatorWei ?? '') };
  } catch (err) {
    out.problems.push(`Ethereum does not answer: ${err?.shortMessage || err?.message || 'error'}`);
  }
  const health = await rollup.l2Health();
  out.l2 = { status: health.status || 'unreachable', reason: typeof health.reason === 'string' ? health.reason : null };
  if (out.l2.status !== 'ok') out.problems.push(`the L2 operator is not ready (${out.l2.reason || out.l2.status})`);
  return out;
}
