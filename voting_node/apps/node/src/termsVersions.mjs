// NOT FOR PROFIT — civic public good, not a commercial product.
// The site's own Terms of Use, written in Site admin > Terms. The software comes with a template
// (legal/terms.md) that nobody should publish as it is: it has blanks for who runs the site, where,
// and under which law.
//
// Each published version is kept for good, with its PDF: what somebody has agreed to can always be
// shown, whatever the software makes of the same words later. A version either asks everybody to
// agree again, or is only a correction. An update of the software never touches a site's own text.

import { randomUUID } from 'node:crypto';

import { brandName, DEFAULT_BRAND_NAME } from './branding.mjs';
import { HttpError } from './http.mjs';
import { buildDeterministicPdf, fontHas } from './pdf.mjs';
import { getTermsDocument, markdownToBlocks, markdownToPdfLines, sha256Hex, TERMS_HASH_ALGO, TERMS_HASH_OF } from './terms.mjs';

const MAX = 200_000;
const refused = (text, code = 'TERMS_REFUSED') => new HttpError(400, text, { code });

/** [OPERATOR LEGAL NAME], [ENTITY TYPE, e.g. municipality]: what is left to fill in. */
export const blanksIn = (markdown) => [...new Set([...String(markdown).matchAll(/\[[A-Z][A-Z][^\]\n]{0,120}\](?!\()/g)].map((m) => m[0]))];
const isTemplate = (markdown) => /PLACEHOLDER TEMPLATE/.test(markdown);

/** The template as a first draft: with the site's name, and without the note to whoever installs it. */
function firstDraft(shipped) {
  const own = (text) => text.replaceAll('ZK-Voting', brandName());
  return {
    title: own(shipped.title),
    markdown: own(shipped.markdown.replace(/\*\*PLACEHOLDER TEMPLATE[^\n]*\n+/, '').replace(/^(Effective date: [^\n]*?\.) Last updated:[^\n]*$/m, '$1')),
  };
}

/** The file that people get: a PDF, or the text itself where the PDF's letters do not have it. */
function fileOf({ title, markdown, date }) {
  if (fontHas(`${title}\n${markdown}`)) {
    return { bytes: buildDeterministicPdf({ title, lines: markdownToPdfLines(markdown, { skipTitle: title }), created: date, author: DEFAULT_BRAND_NAME }), type: 'application/pdf', ext: 'pdf' };
  }
  return { bytes: Buffer.from(`${markdown}`, 'utf8'), type: 'text/plain; charset=utf-8', ext: 'txt' };
}

/** @param {{ store: object, config: object, files: object }} deps `files`: files.mjs */
export function createTermsVersions({ store, config, files }) {
  const list = () => (Array.isArray(store.data.termsVersions) ? store.data.termsVersions : []);
  /** version → the document, as terms.mjs wants it. */
  const documents = new Map();

  async function documentOf(row) {
    if (documents.has(row.version)) return documents.get(row.version);
    const bytes = row.ext === 'pdf' ? await files.read(row.fileSha256) : Buffer.from(row.markdown, 'utf8');
    if (!bytes) throw new Error(`the PDF of version ${row.version} of the Terms is missing`);
    const doc = {
      title: row.title,
      version: row.version,
      lastUpdated: row.date,
      filename: `terms-v${row.version}.${row.ext}`,
      type: row.type,
      markdown: row.markdown,
      markdownBytes: Buffer.from(row.markdown, 'utf8'),
      plainText: row.markdown,
      markdownSha256: row.textSha256,
      plainTextSha256: row.textSha256,
      pdf: bytes,
      pdfSha256: row.fileSha256,
      hashOf: row.ext === 'pdf' ? TERMS_HASH_OF : 'text-bytes',
      hashAlgo: TERMS_HASH_ALGO,
      blocks: markdownToBlocks(row.markdown),
      changes: row.changes,
      path: null,
    };
    documents.set(row.version, doc);
    return doc;
  }

  let current = null;
  const latest = () => list().at(-1) || null;

  const api = {
    /** Called at the start, and when another process has changed the data. */
    async load() {
      const row = latest();
      current = row ? await documentOf(row) : null;
    },
    /** What counts now: the site's own Terms, or the template that comes with the software. */
    document: () => current || getTermsDocument(),
    own: () => Boolean(current),
    /** The version that somebody has to have agreed to: later ones were only corrections. */
    asked: () => list().findLast((v) => v.askAgain)?.version ?? null,

    /** Has this person agreed to what counts now? `record`: their latest acceptance. */
    agreed(record) {
      if (!record) return false;
      const doc = api.document();
      if (record.pdfSha256 === doc.pdfSha256) return true;
      const asked = api.asked();
      return asked != null && list().some((v) => v.fileSha256 === record.pdfSha256 && Number(v.version) >= Number(asked));
    },

    /** Everything for the page in Site admin. */
    admin() {
      const shipped = getTermsDocument();
      const draft = store.data.termsDraft || (current ? { title: current.title, markdown: current.markdown } : firstDraft(shipped));
      return {
        template: !current,
        current: { version: api.document().version, date: api.document().lastUpdated, title: api.document().title },
        draft: { title: draft.title, markdown: draft.markdown, savedAt: draft.at || null, savedBy: draft.by || null },
        blanks: blanksIn(draft.markdown),
        printable: fontHas(`${draft.title}\n${draft.markdown}`),
        versions: api.versions(),
      };
    },
    versions: () => list().map(({ markdown: _long, ...v }) => v).reverse(),
    async version(number) {
      const row = list().find((v) => v.version === String(number));
      return row ? { ...(await documentOf(row)), publishedAt: row.publishedAt, askAgain: row.askAgain } : null;
    },

    check({ title, markdown }) {
      const t = String(title ?? '').replace(/\s+/g, ' ').trim();
      const m = `${String(markdown ?? '').replace(/\r\n?/g, '\n').trim()}\n`;
      if (!t || t.length > 200) throw refused('The Terms need a title of at most 200 characters.');
      if (m.length < 50) throw refused('That is too short to be Terms of Use.');
      if (m.length > MAX) throw refused(`At most ${MAX} characters.`);
      return { title: t, markdown: m };
    },
    look({ title, markdown }) {
      return { title: String(title ?? ''), blocks: markdownToBlocks(markdown), blanks: blanksIn(markdown), printable: fontHas(`${title}\n${markdown}`) };
    },
    draftFile(input) {
      return fileOf({ ...api.check(input), date: new Date(config.nowFn() * 1000).toISOString().slice(0, 10) });
    },
    async saveDraft(input, user) {
      store.data.termsDraft = { ...api.check(input), at: new Date().toISOString(), by: user?.handle || null };
      await store.persist();
      return api.admin();
    },

    /** From now on these count. `changes`: a sentence for the email. */
    async publish({ title, markdown, changes = '', askAgain = true }, user) {
      const text = api.check({ title, markdown });
      const left = blanksIn(text.markdown);
      if (left.length) throw refused(`Still to fill in: ${left.slice(0, 5).join(', ')}${left.length > 5 ? ` and ${left.length - 5} more` : ''}.`, 'TERMS_BLANKS');
      if (isTemplate(text.markdown)) throw refused('The note that this is a template is still in the text.', 'TERMS_BLANKS');
      const before = api.document();
      const textSha256 = sha256Hex(Buffer.from(text.markdown, 'utf8'));
      if (current && textSha256 === current.plainTextSha256 && text.title === current.title) throw refused('Nothing has changed.');
      const date = new Date(config.nowFn() * 1000).toISOString().slice(0, 10);
      const { bytes, type, ext } = fileOf({ ...text, date });
      if (ext === 'pdf') await files.add(bytes, { name: 'Terms.pdf', user, only: ['document'] });
      const row = {
        id: randomUUID(),
        version: String(Math.max(Number(before.version) || 0, ...list().map((v) => Number(v.version))) + 1),
        ...text,
        date,
        type,
        ext,
        textSha256,
        fileSha256: sha256Hex(bytes),
        changes: String(changes).replace(/\s+/g, ' ').trim().slice(0, 1000),
        // The first text of a site's own replaces a template: nobody has agreed to it yet.
        askAgain: askAgain !== false || !current,
        publishedAt: new Date().toISOString(),
        publishedBy: user?.handle || null,
      };
      store.data.termsVersions = [...list(), row];
      delete store.data.termsDraft;
      await store.persist();
      await api.load();
      return { row, before };
    },
  };
  return api;
}
