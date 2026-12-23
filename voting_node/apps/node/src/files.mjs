// NOT FOR PROFIT — civic public good, not a commercial product.
// Files that belong to the site: pictures and fonts that somebody has uploaded in Site admin, and
// the PDFs of its Terms. Each has its SHA-256 as its name, so a file never changes under an
// address, and browsers may keep it for good.
//
// They are in the site's Postgres (table zkv_files), so they are part of every backup and survive a
// new container; without Postgres they are in DATA_DIR/files. Name, size and who uploaded them are
// in store.data.files.

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { getPool, usingPostgres } from './db.mjs';
import { HttpError } from './http.mjs';

export const TYPES = Object.freeze({
  png: { type: 'image/png', kind: 'picture' },
  jpg: { type: 'image/jpeg', kind: 'picture' },
  webp: { type: 'image/webp', kind: 'picture' },
  woff2: { type: 'font/woff2', kind: 'font' },
  woff: { type: 'font/woff', kind: 'font' },
  pdf: { type: 'application/pdf', kind: 'document' },
});
export const LIMITS = Object.freeze({ picture: 2 * 1024 * 1024, font: 400 * 1024, document: 4 * 1024 * 1024, all: 24 * 1024 * 1024, count: 300, side: 4096 });

const refused = (text) => new HttpError(400, text, { code: 'FILE_REFUSED' });
const isSha = (text) => /^[0-9a-f]{64}$/.test(String(text || ''));

/** What a file is, from its first bytes. Never from its name, which anybody can choose. */
export function kindOf(bytes) {
  const head = bytes.subarray(0, 16).toString('latin1');
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (head.startsWith('\xff\xd8\xff')) return 'jpg';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'webp';
  if (head.startsWith('wOF2')) return 'woff2';
  if (head.startsWith('wOFF')) return 'woff';
  if (head.startsWith('%PDF-')) return 'pdf';
  return null;
}

/** Width and height as the file says them: a small file can unpack to a huge picture. */
export function sizeOf(ext, b) {
  try {
    if (ext === 'png') return b.toString('latin1', 12, 16) === 'IHDR' ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null;
    if (ext === 'webp') {
      const chunk = b.toString('latin1', 12, 16);
      if (chunk === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
      if (chunk === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
      if (chunk === 'VP8L') {
        const bits = b.readUInt32LE(21);
        return [1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff)];
      }
      return null;
    }
    for (let at = 2; at + 9 < b.length; ) {
      if (b[at] !== 0xff) return null;
      const marker = b[at + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return [b.readUInt16BE(at + 7), b.readUInt16BE(at + 5)];
      at += 2 + b.readUInt16BE(at + 2);
    }
  } catch {
    /* cut off in the middle */
  }
  return null;
}

/** A photo without what its camera wrote into it: where and when it was taken. */
export function withoutTags(bytes) {
  const out = [bytes.subarray(0, 2)];
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda) {
    const next = at + 2 + bytes.readUInt16BE(at + 2);
    const marker = bytes[at + 1];
    // APP1 to APP15 and comments, but for the colour profile and Adobe's note on the colours.
    const keep = !((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) || marker === 0xe2 || marker === 0xee;
    if (keep) out.push(bytes.subarray(at, next));
    at = next;
  }
  out.push(bytes.subarray(at));
  return Buffer.concat(out);
}

/** @param {{ store: object, config: object }} deps */
export function createFiles({ store, config }) {
  const postgres = usingPostgres(config);
  const dir = path.join(config.dataDir, 'files');
  const list = () => (store.data.files && typeof store.data.files === 'object' ? store.data.files : {});
  const kept = new Map();

  async function write(sha, type, bytes) {
    if (postgres) {
      await getPool(config).query('INSERT INTO zkv_files (sha256, type, bytes) VALUES ($1, $2, $3) ON CONFLICT (sha256) DO NOTHING', [sha, type, bytes]);
      return;
    }
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `${sha}.new`), bytes);
    await fs.rename(path.join(dir, `${sha}.new`), path.join(dir, sha));
  }

  const api = {
    url: (sha) => (list()[sha] ? `/files/${sha}.${list()[sha].ext}` : null),
    info: (sha) => list()[sha] || null,
    list: (kind) => Object.entries(list()).filter(([, f]) => !kind || f.kind === kind).map(([sha, f]) => ({ sha, url: api.url(sha), ...f })).sort((a, b) => String(b.at).localeCompare(String(a.at))),

    /** @returns {Promise<Buffer | null>} */
    async read(sha) {
      if (!isSha(sha) || !list()[sha]) return null;
      if (kept.has(sha)) return kept.get(sha);
      let bytes;
      if (postgres) bytes = (await getPool(config).query('SELECT bytes FROM zkv_files WHERE sha256 = $1', [sha])).rows[0]?.bytes ?? null;
      else bytes = await fs.readFile(path.join(dir, sha)).catch(() => null);
      // A few small ones, such as the logo: every page asks for it.
      if (bytes && bytes.length <= 512 * 1024) {
        if (kept.size > 40) kept.delete(kept.keys().next().value);
        kept.set(sha, bytes);
      }
      return bytes;
    },

    /**
     * Keeps a file. The same bytes again are the same file.
     * @param {Buffer} given
     * @param {{ name?: string, user?: object, only?: string[] }} [how] `only`: kinds that fit here
     */
    async add(given, { name = '', user = null, only = ['picture', 'font'] } = {}) {
      const ext = Buffer.isBuffer(given) ? kindOf(given) : null;
      const { type, kind } = TYPES[ext] || {};
      if (!kind || !only.includes(kind)) throw refused(only.includes('font') ? 'A picture (PNG, JPEG, WebP) or a font (WOFF2, WOFF), please.' : 'A picture, please: PNG, JPEG or WebP.');
      const bytes = ext === 'jpg' ? withoutTags(given) : given;
      if (bytes.length > LIMITS[kind]) throw refused(`At most ${Math.round(LIMITS[kind] / 1024)} KB.`);
      const size = kind === 'picture' ? sizeOf(ext, bytes) : null;
      if (kind === 'picture' && !(size && size.every((n) => n >= 1 && n <= LIMITS.side))) throw refused(`A picture of at most ${LIMITS.side} by ${LIMITS.side} points.`);
      const sha = createHash('sha256').update(bytes).digest('hex');
      if (list()[sha]) return api.list().find((f) => f.sha === sha);
      const all = Object.values(list());
      if (all.length >= LIMITS.count || all.reduce((n, f) => n + f.bytes, bytes.length) > LIMITS.all) throw refused('There is no room for more files. Delete some that you do not need.');
      await write(sha, type, bytes);
      store.data.files = {
        ...list(),
        [sha]: { name: String(name).replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 100) || `${kind}.${ext}`, ext, kind, type, bytes: bytes.length, ...(size ? { width: size[0], height: size[1] } : {}), at: new Date().toISOString(), by: user?.handle || null },
      };
      await store.persist();
      return api.list().find((f) => f.sha === sha);
    },

    /** Where the site uses it, in words. */
    usedBy(sha) {
      const places = { layout: 'the look of the site', landing: 'the landing page or the custom HTML', pages: 'a page', elections: 'a vote', polls: 'a token poll', termsVersions: 'the Terms' };
      return Object.entries(places).filter(([key]) => JSON.stringify(store.data[key] ?? '').includes(sha)).map(([, text]) => text);
    },

    async remove(sha) {
      if (!list()[sha]) throw new HttpError(404, 'there is no such file', { code: 'FILE_UNKNOWN' });
      const used = api.usedBy(sha);
      if (used.length) throw new HttpError(409, `It is in use: ${used.join(', ')}.`, { code: 'FILE_IN_USE' });
      const { [sha]: _gone, ...rest } = list();
      store.data.files = rest;
      kept.delete(sha);
      await store.persist();
      if (postgres) await getPool(config).query('DELETE FROM zkv_files WHERE sha256 = $1', [sha]);
      else await fs.rm(path.join(dir, sha), { force: true });
    },
  };
  return api;
}
