// NOT FOR PROFIT — civic public good, not a commercial product.
// The site's settings: what each of them is, its limits and its default, and what is saved here.
// Site admin > Settings shows and changes them (routes/siteSettings.mjs). They are saved with the
// site's other data, so in its Postgres, and an update of the software leaves them alone.
//
// Which value counts: one that somebody has put into the environment (.env, Coolify), then the one
// saved here, then the default. A value in the environment is shown as fixed. If it says the same
// as the default it is taken for what it mostly is, a line of an older example file, and does not
// fix anything.
//
// Things with a page of their own are not in this list, but the page leads to them: name, colours
// and logo (layout.mjs), contact and links (siteIdentity.mjs), the network for civic votes
// (votingSetup.mjs), the token for token polls (pollsSetup.mjs), the mail service (mailSetup.mjs).

import { getConfig } from './config.mjs';
import { ELECTION_TYPE_VOTE, electionTypeOf } from './electionType.mjs';
import { HttpError } from './http.mjs';
import { pollPhase } from './polls.mjs';
import { SIGN_IN_WAYS } from './signInWays.mjs';

/** Each in its own words, as in the menu of the pages. */
export const LANGUAGE_NAMES = Object.freeze({
  en: 'English',
  es: 'Espa\u00f1ol',
  zh: '\u7b80\u4f53\u4e2d\u6587',
  fil: 'Filipino',
  vi: 'Ti\u1ebfng Vi\u1ec7t',
  ar: '\u0627\u0644\u0639\u0631\u0628\u064a\u0629',
  fr: 'Fran\u00e7ais',
  ko: '\ud55c\uad6d\uc5b4',
  pt: 'Portugu\u00eas (Brasil)',
  hi: '\u0939\u093f\u0928\u094d\u0926\u0940',
});

export const GROUPS = Object.freeze([
  { id: 'language', title: 'Language' },
  { id: 'privacy', title: 'What people see while a poll runs' },
  { id: 'voting', title: 'Votes and polls' },
  { id: 'tokenPolls', title: 'Token polls' },
  { id: 'accounts', title: 'Signing in' },
  { id: 'mail', title: 'Email' },
  { id: 'contact', title: 'Contact form' },
  { id: 'security', title: 'Security' },
]);

const HOUR = 3600;
const DAY = 24 * HOUR;

/**
 * name      the variable in the environment that means the same
 * key       where config has it; or `apply(config, fresh)`
 * type      seconds, milliseconds, integer, boolean, choice, several, threshold, origins
 * voting    true: it stays as it is while people vote, because it would change what they were told
 * owner     true: for the super admin alone, and only after a recent sign-in
 * expert    true: shown when somebody asks for everything
 */
export const SETTINGS = Object.freeze(
  [
    {
      name: 'DEFAULT_LANGUAGE',
      group: 'language',
      key: 'defaultLanguage',
      type: 'choice',
      default: 'en',
      options: Object.entries(LANGUAGE_NAMES),
      title: 'Language of the site',
      help: 'For everybody who has not chosen another one, and for emails to people whose language is not known.',
    },
    {
      name: 'LANGUAGES',
      group: 'language',
      key: 'languages',
      type: 'several',
      default: '',
      options: Object.entries(LANGUAGE_NAMES),
      title: 'Languages to choose from',
      help: 'Only one: there is no choice, and no menu for it. None marked: all of them.',
    },
    {
      name: 'RESULTS_MIN_VOTES',
      group: 'privacy',
      key: 'resultsMinVotes',
      type: 'integer',
      default: 100,
      min: 0,
      max: 1_000_000,
      voting: true,
      title: 'Votes before a poll shows how it stands',
      help: 'The count for each answer stays hidden until so many people have voted, or the poll ends. 0 shows it from the first vote. With few votes a count can give away how somebody voted. Civic votes never show it before the end.',
    },
    {
      name: 'DISCLOSURE_INTERVAL_SECONDS',
      group: 'privacy',
      key: 'disclosureIntervalSeconds',
      type: 'seconds',
      default: HOUR,
      min: 0,
      max: DAY,
      voting: true,
      title: 'New votes become public in steps of',
      help: 'Somebody who sees a person vote and then looks at the public list must not find that vote there. Short steps make that easier. 0 publishes every vote at once.',
    },
    {
      name: 'DISCLOSURE_DELAY_SECONDS',
      group: 'privacy',
      key: 'disclosureDelaySeconds',
      type: 'seconds',
      default: 1800,
      min: 0,
      max: DAY,
      voting: true,
      title: 'And after a further wait of',
      help: 'So long after each step its votes become public. Token polls do not wait.',
    },
    {
      name: 'DISCLOSURE_MIN_BLOCK_VOTES',
      group: 'privacy',
      key: 'disclosureMinBlockVotes',
      type: 'integer',
      default: 10,
      min: 0,
      max: 100_000,
      voting: true,
      title: 'Fewest votes that become public together',
      help: 'A step with fewer votes waits for the next one. A group of one would show how that person voted.',
    },
    {
      name: 'ROLL_CLOSES_BEFORE_SECONDS',
      group: 'voting',
      apply: (config, fresh) => {
        if (config.rollup && fresh.rollup) config.rollup.rollLeadSeconds = fresh.rollup.rollLeadSeconds;
      },
      type: 'seconds',
      default: HOUR,
      min: 60,
      max: 30 * DAY,
      title: 'Registration for a civic vote closes before its start by',
      help: 'The list of voters has to be on Ethereum before the vote starts. On the practice chain two minutes are enough, and that is the default there. Votes whose questions are fixed already keep the time that they have.',
    },
    {
      name: 'ALLOW_REVOTE',
      group: 'voting',
      key: 'allowRevote',
      type: 'boolean',
      default: false,
      voting: true,
      title: 'In polls, people may change their vote until the end',
      help: 'The last one counts. Token polls have a switch of their own for each poll. In a civic vote nobody can vote again.',
    },
    {
      name: 'TALLY_CHALLENGE_SECONDS',
      group: 'voting',
      key: 'tallyChallengeSeconds',
      type: 'seconds',
      default: DAY,
      min: HOUR,
      max: 30 * DAY,
      voting: true,
      title: 'Time for objections before a poll is counted',
      help: 'From the end of a poll until its result is made.',
    },
    {
      name: 'POLL_PROPOSERS',
      group: 'tokenPolls',
      key: 'pollProposals',
      type: 'choice',
      default: 'super_admin',
      options: [
        ['super_admin', 'Only whoever runs this site'],
        ['holders', 'Only holders of the token'],
        ['both', 'Both'],
      ],
      title: 'Who may start a token poll',
      help: 'Holders sign their proposal with their wallet. Whoever runs the site can cancel a poll of a holder, and has to give a public reason.',
    },
    {
      name: 'POLL_PROPOSAL_THRESHOLD',
      group: 'tokenPolls',
      key: 'pollProposals',
      type: 'threshold',
      default: '1%',
      title: 'Tokens that a holder needs to propose',
      help: 'A share of all tokens, such as 1%, or a number of the smallest units (1 token with 18 decimals is 1000000000000000000).',
    },
    {
      name: 'POLL_PROPOSAL_WEIGHT',
      group: 'tokenPolls',
      key: 'pollProposals',
      type: 'choice',
      default: 'balance',
      options: [
        ['balance', 'The tokens that somebody holds'],
        ['votes', 'The votes that somebody has, delegated ones too'],
      ],
      title: 'What counts towards that',
      help: '',
    },
    {
      name: 'POLL_PROPOSAL_MIN_DELAY_SECONDS',
      group: 'tokenPolls',
      key: 'pollProposals',
      type: 'seconds',
      default: HOUR,
      min: 0,
      max: 30 * DAY,
      title: 'A holder\u2019s poll starts at the earliest after',
      help: 'Time for others to hear of it.',
    },
    {
      name: 'POLL_PROPOSAL_MIN_DURATION_SECONDS',
      group: 'tokenPolls',
      key: 'pollProposals',
      type: 'seconds',
      default: DAY,
      min: 60,
      max: 365 * DAY,
      title: 'Shortest poll that a holder may propose',
      help: '',
    },
    {
      name: 'POLL_PROPOSAL_MAX_DURATION_SECONDS',
      group: 'tokenPolls',
      key: 'pollProposals',
      type: 'seconds',
      default: 30 * DAY,
      min: 60,
      max: 365 * DAY,
      title: 'Longest poll that a holder may propose',
      help: '',
    },
    {
      name: 'POLL_PROPOSAL_MAX_ACTIVE',
      group: 'tokenPolls',
      key: 'pollProposals',
      type: 'integer',
      default: 3,
      min: 1,
      max: 1000,
      title: 'Polls of one holder at the same time',
      help: 'Waiting and running ones.',
    },
    {
      name: 'POLL_PROPOSAL_MAX_TOTAL',
      group: 'tokenPolls',
      key: 'pollProposals',
      type: 'integer',
      default: 50,
      min: 1,
      max: 10_000,
      title: 'Polls of all holders at the same time',
      help: 'Tokens can move on to another wallet, so one holder alone could otherwise start any number.',
    },
    {
      name: 'POLL_MAX_OPTIONS',
      group: 'tokenPolls',
      key: 'pollMaxOptions',
      type: 'integer',
      default: 32,
      min: 2,
      max: 200,
      title: 'Most answers to a question in a token poll',
      help: '',
    },
    {
      name: 'POLL_AUTO_TALLY',
      group: 'tokenPolls',
      key: 'pollAutoTally',
      type: 'boolean',
      default: true,
      title: 'Count token polls by themselves when they end',
      help: 'Off: somebody presses a button for each.',
    },
    {
      name: 'LOOK_FOR_UPDATES',
      group: 'security',
      key: 'lookForUpdates',
      type: 'boolean',
      default: true,
      title: 'Look for newer versions of this software',
      help: 'At most once a day, when an administrator opens Site admin, the site asks GitHub how many changes there are after its own version. GitHub sees the address of this server, and nothing about your site or its votes.',
    },
    {
      name: 'SIGN_IN_METHODS',
      group: 'accounts',
      key: 'signInMethods',
      type: 'several',
      default: '',
      options: SIGN_IN_WAYS,
      owner: true,
      title: 'Ways to sign in',
      help: 'What people can register and sign in with. Passkeys always work. Taking a way away keeps out everybody who has no other. None marked: all of them.',
    },
    {
      name: 'REQUIRE_EMAIL_MFA',
      group: 'accounts',
      key: 'requireEmailMfa',
      type: 'choice',
      default: '',
      options: [
        ['', 'Yes, as soon as this site can send email'],
        ['1', 'Yes'],
        ['0', 'No'],
      ],
      owner: true,
      title: 'Signing in also takes a code from an email',
      help: 'It protects accounts whose sign-in method somebody else has got hold of. \u201cYes\u201d without a working mail service locks everybody out, you too.',
    },
    {
      name: 'NOTIFY_DIGEST_MINUTES',
      group: 'mail',
      key: 'notifyDigestMinutes',
      type: 'integer',
      default: 15,
      min: 0,
      max: 1440,
      title: 'Minutes between two notices to the same person',
      help: 'What happens in between comes in one message. Codes and receipts go out at once.',
    },
    {
      name: 'NOTIFY_EMAIL_PER_MINUTE',
      group: 'mail',
      key: 'notifyEmailPerMinute',
      type: 'integer',
      default: 60,
      min: 1,
      max: 10_000,
      title: 'Most notices sent in a minute',
      help: 'Your mail service has a limit of its own; stay below it.',
    },
    {
      name: 'FEEDBACK_RATE_WINDOW_SECONDS',
      group: 'contact',
      key: 'feedbackRateWindowSeconds',
      type: 'seconds',
      default: HOUR,
      min: HOUR,
      max: 30 * DAY,
      title: 'One message from the same internet address in',
      help: 'Against floods of messages through the contact form.',
    },
    {
      name: 'FEEDBACK_MIN_SUBMIT_MS',
      group: 'contact',
      key: 'feedbackMinSubmitMs',
      type: 'milliseconds',
      default: 3000,
      min: 0,
      max: 60_000,
      expert: true,
      title: 'Refuse messages that are written faster than this',
      help: 'Programs fill in a form at once, people do not.',
    },
    {
      name: 'FEEDBACK_MAX_BODY_BYTES',
      group: 'contact',
      key: 'feedbackMaxBodyBytes',
      type: 'integer',
      default: 16_384,
      min: 1024,
      max: 262_144,
      expert: true,
      title: 'Longest message, in bytes',
      help: '',
    },
    {
      name: 'FRAME_ANCESTORS',
      group: 'security',
      key: 'frameAncestors',
      type: 'origins',
      default: '',
      owner: true,
      voting: true,
      title: 'Other sites that may show these pages inside their own',
      help: 'Addresses such as https://www.example.org, one per line. Each of them could lay something over a ballot, so name only sites that you run yourself.',
    },
    {
      name: 'CORS_ALLOWED_ORIGINS',
      group: 'security',
      key: 'corsOrigins',
      type: 'origins',
      default: '',
      owner: true,
      expert: true,
      title: 'Other sites that may act for somebody who is signed in here',
      help: 'For a front end of your own on another address. A page there can do everything that its visitor may do here.',
    },
    {
      name: 'PLUGIN_UPDATE_INTERVAL_MS',
      group: 'security',
      key: 'pluginUpdateIntervalMs',
      type: 'milliseconds',
      default: 12 * HOUR * 1000,
      min: 0,
      max: 7 * DAY * 1000,
      expert: true,
      title: 'Look for updates of plugins every',
      help: '0: never.',
    },
  ].map(Object.freeze),
);

const BY_NAME = new Map(SETTINGS.map((s) => [s.name, s]));
const blank = (v) => v == null || String(v).trim() === '';

/** A value as the environment has it. */
function asText(value) {
  if (typeof value === 'boolean') return value ? '1' : '0';
  return Array.isArray(value) ? value.join(',') : String(value ?? '');
}

/** What the environment says, as a value of that type; undefined when it makes no sense. */
function fromText(s, text) {
  const t = String(text ?? '').trim();
  if (s.type === 'boolean') return /^(1|true|yes|on)$/i.test(t) ? true : /^(0|false|no|off)$/i.test(t) ? false : undefined;
  if (['seconds', 'milliseconds', 'integer'].includes(s.type)) return /^\d+$/.test(t) ? Number(t) : undefined;
  if (s.type === 'origins' || s.type === 'several') return t.split(/[\s,]+/).filter(Boolean);
  return t;
}

const same = (a, b) => asText(a) === asText(b);

/** Checks what somebody has typed. Throws HttpError in words that they can act on. */
export function checkSetting(s, raw) {
  const wrong = (text) => new HttpError(400, `${s.title}: ${text}`, { code: 'SETTING_REFUSED', setting: s.name });
  if (s.type === 'boolean') {
    if (typeof raw !== 'boolean') throw wrong('choose yes or no');
    return raw;
  }
  if (['seconds', 'milliseconds', 'integer'].includes(s.type)) {
    const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
    if (!Number.isSafeInteger(n)) throw wrong('a whole number, please');
    if (n < s.min || n > s.max) throw wrong(`between ${s.min} and ${s.max}`);
    return n;
  }
  const text = String(raw ?? '').trim();
  if (s.type === 'choice') {
    if (!s.options.some(([id]) => id === text)) throw wrong('choose one of the answers');
    return text;
  }
  if (s.type === 'several') {
    const chosen = (Array.isArray(raw) ? raw : text.split(',')).map((x) => String(x).trim()).filter(Boolean);
    if (!chosen.every((id) => s.options.some(([o]) => o === id))) throw wrong('choose from the list');
    return s.options.map(([id]) => id).filter((id) => chosen.includes(id));
  }
  if (s.type === 'threshold') {
    const share = /^(\d{1,3}(?:\.\d{1,2})?)\s*%$/.exec(text);
    if (share && Number(share[1]) >= 0.01 && Number(share[1]) <= 100) return `${Number(share[1])}%`;
    if (/^[1-9]\d{0,77}$/.test(text)) return text;
    throw wrong('a share such as 1%, or a whole number of the smallest units');
  }
  // origins
  const list = (Array.isArray(raw) ? raw : text.split(/[\s,]+/)).map((x) => String(x).trim()).filter(Boolean);
  if (list.length > 50) throw wrong('at most 50 addresses');
  const origins = list.map((item) => {
    let url = null;
    try {
      url = new URL(item);
    } catch {
      /* told below */
    }
    if (!url || !['https:', 'http:'].includes(url.protocol) || (url.protocol === 'http:' && !/^(localhost|127\.0\.0\.1)$/.test(url.hostname)) || url.pathname !== '/' || url.search || url.username) {
      throw wrong(`"${item.slice(0, 100)}" is not an address like https://www.example.org`);
    }
    return url.origin;
  });
  return [...new Set(origins)];
}

/** Polls that people can vote in now; some settings must not change under them. */
export function runningPolls(store, now) {
  const here = (store.listElections?.() || []).filter(
    (e) => electionTypeOf(e) !== ELECTION_TYPE_VOTE && !e.cancelled && !e.tally && Number(e.startTime) <= now && now < Number(e.cutoffTime),
  );
  const token = (store.listPolls?.() || []).filter((p) => pollPhase(p, now) === 'OPEN');
  return [...here, ...token].map((e) => ({ id: e.id, title: e.title }));
}

/**
 * @param {{ config: object, overrides?: object, env?: object }} opts `overrides` as for getConfig():
 *   tests set values with it, and those count more than anything saved
 */
export function createSettings({ config, overrides = {}, env = process.env }) {
  let store = null;
  const listeners = [];
  /** What somebody has fixed in the environment. */
  const fixed = new Map();
  for (const s of SETTINGS) if (!blank(env[s.name]) && !same(fromText(s, env[s.name]), s.default)) fixed.set(s.name, fromText(s, env[s.name]));
  const saved = () => (store?.data.settings && typeof store.data.settings === 'object' ? store.data.settings : {});

  function apply() {
    const filled = { ...env };
    for (const s of SETTINGS) {
      if (fixed.has(s.name)) continue;
      const row = saved()[s.name];
      if (row) filled[s.name] = asText(row.value);
    }
    const fresh = getConfig(overrides, filled);
    for (const s of SETTINGS) {
      if (s.apply) s.apply(config, fresh);
      else config[s.key] = fresh[s.key];
    }
    if (store) {
      store.allowRevote = config.allowRevote === true;
      store.resultsMinVotes = Number(config.resultsMinVotes) || 0;
      store.disclosureIntervalSeconds = Number(config.disclosureIntervalSeconds) || 0;
    }
    for (const f of listeners) f();
  }

  function find(name) {
    const s = BY_NAME.get(String(name));
    if (!s) throw new HttpError(404, 'there is no such setting', { code: 'SETTING_UNKNOWN' });
    return s;
  }

  const api = {
    /** The site's data is there: use what is saved in it. Called when the store opens. */
    attach(opened) {
      store = opened;
      // The super admin API saved this one in a place of its own.
      const older = store.data.runtime?.feedbackRateWindowSeconds;
      if (older && !saved().FEEDBACK_RATE_WINDOW_SECONDS && Number(older) !== HOUR) {
        store.data.settings = { ...saved(), FEEDBACK_RATE_WINDOW_SECONDS: { value: Number(older), at: new Date().toISOString(), by: null } };
      }
      if (store.data.runtime) delete store.data.runtime.feedbackRateWindowSeconds;
      apply();
    },
    /** For things that keep a copy: called after every change. */
    onChange: (f) => listeners.push(f),

    /** Everything about one setting, for the page. */
    view(name, now = config.nowFn()) {
      const s = find(name);
      const row = saved()[s.name] || null;
      const isFixed = fixed.has(s.name);
      const { apply: _f, key: _k, ...about } = s;
      return {
        ...about,
        value: isFixed ? fixed.get(s.name) : row ? row.value : s.default,
        changed: !isFixed && Boolean(row) && !same(row.value, s.default),
        fixed: isFixed,
        savedAt: row?.at || null,
        savedBy: row?.by || null,
        waitsFor: s.voting && !isFixed && store ? runningPolls(store, now) : [],
      };
    },
    list: () => SETTINGS.map((s) => api.view(s.name)),
    get: find,

    /**
     * Saves one, or takes it back to the default (`undefined`). In use when this returns.
     * @returns {Promise<{ before: unknown, after: unknown }>}
     */
    async save(name, raw, user = null) {
      const s = find(name);
      const now = api.view(name);
      if (now.fixed) {
        throw new HttpError(409, `${s.title}: fixed by ${s.name} in the server\u2019s environment. Remove it there to choose it here.`, { code: 'SETTING_FIXED_BY_ENV', setting: s.name });
      }
      const value = raw === undefined ? s.default : checkSetting(s, raw);
      if (now.waitsFor.length && !same(value, now.value)) {
        throw new HttpError(409, `${s.title}: this cannot change while people vote (${now.waitsFor.map((e) => e.title).join(', ')}).`, { code: 'SETTING_WAITS', setting: s.name });
      }
      const all = { ...saved() };
      if (same(value, s.default)) delete all[s.name];
      else all[s.name] = { value, at: new Date().toISOString(), by: user?.handle || null };
      store.data.settings = all;
      apply();
      await store.persist();
      return { before: now.value, after: value };
    },
  };
  return api;
}
