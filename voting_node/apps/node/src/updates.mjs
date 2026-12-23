// NOT FOR PROFIT — civic public good, not a commercial product.
// Which version this site runs, and whether there is a newer one. The version is a state of the source
// code: its date and commit, which setup.sh, update.sh and Coolify know. Once a day the site asks
// GitHub how many changes there are after it, on the branch that it was installed from. That tells
// GitHub this server's address and the commit, nothing else; the setting LOOK_FOR_UPDATES switches it
// off. Code that is somewhere else than on GitHub is not looked up.

import { resolveSiteIdentity } from './siteIdentity.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

/** @returns {{ number: string, commit: string | null, date: string | null }} */
export const versionOf = (config) => ({ number: config.appVersion, commit: config.commit || null, date: config.commitDate || null });

/** "https://github.com/owner/repo(.git)" → "owner/repo", else null. */
export function githubRepo(url) {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/.exec(String(url || ''));
  return m && !/^\.+$/.test(m[2]) ? `${m[1]}/${m[2]}` : null;
}

/**
 * @param {{ config: object, store: object }} deps
 * @param {{ fetchImpl?: typeof fetch, now?: () => number }} [opts]
 */
export function createUpdates({ config, store }, { fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  /** { at, changes, latest, url } or { at, problem } */
  let found = null;
  let asking = null;

  async function look() {
    const repo = githubRepo(resolveSiteIdentity({ saved: store.data.siteIdentity }).sourceUrl);
    if (!config.commit || !repo) return null;
    const branch = config.branch || 'HEAD';
    const url = `https://api.github.com/repos/${repo}/compare/${config.commit}...${encodeURIComponent(branch)}?per_page=1`;
    try {
      const res = await fetchImpl(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'zk-voting-site' }, signal: AbortSignal.timeout(15_000), redirect: 'follow' });
      if (!res.ok) throw new Error(`GitHub answers HTTP ${res.status}`);
      const body = await res.json();
      const changes = Number(body.ahead_by);
      if (!Number.isInteger(changes) || changes < 0) throw new Error('GitHub gave an answer that is not understood');
      const page = `https://github.com/${repo}/compare/${config.commit.slice(0, 12)}...${branch}`;
      return { at: new Date(now()).toISOString(), changes, url: page };
    } catch (err) {
      return { at: new Date(now()).toISOString(), problem: String(err?.message || err).slice(0, 200) };
    }
  }

  return {
    /** Asks at most once a day, except when somebody presses the button. */
    async check({ force = false } = {}) {
      if (!force && (config.lookForUpdates === false || (found && now() - Date.parse(found.at) < DAY_MS))) return found;
      asking ??= look().finally(() => {
        asking = null;
      });
      found = await asking;
      return found;
    },
    view: () => ({ version: versionOf(config), looks: config.lookForUpdates !== false, found }),
  };
}
