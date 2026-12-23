#!/usr/bin/env node
// NOT FOR PROFIT — civic public good, not a commercial product.
// Writes the table of settings in docs/self-hosting/configuration.md from src/settings.mjs, so
// that the guide says what the software does. test/site-settings.test.mjs compares them.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { inWords } from '../public/site-settings.js';
import { GROUPS, SETTINGS } from '../src/settings.mjs';

const START = '<!-- settings: written by apps/node/scripts/settings-guide.mjs -->';
const END = '<!-- /settings -->';
const cell = (text) => String(text).replaceAll('|', '\\|').replaceAll('\n', ' ');

/** What the variable in the environment wants. */
function values(s) {
  if (s.type === 'boolean') return '`1` or `0`';
  if (s.type === 'choice') return s.options.map(([id]) => (id ? `\`${id}\`` : 'empty')).join(', ');
  if (s.type === 'several') return `${s.options.map(([id]) => `\`${id}\``).join(', ')}, with commas`;
  if (s.type === 'threshold') return '`0.01%` to `100%`, or smallest units';
  if (s.type === 'origins') return 'https addresses, with commas';
  const unit = { seconds: ' seconds', milliseconds: ' milliseconds' }[s.type] || '';
  return `${s.min} to ${s.max}${unit}`;
}

export function settingsTable() {
  const out = [];
  for (const g of GROUPS) {
    const mine = SETTINGS.filter((s) => s.group === g.id);
    out.push(`### ${g.title}`, '', '| Setting | Variable | Default | Values | What it does |', '| --- | --- | --- | --- | --- |');
    for (const s of mine) {
      const notes = [s.help, s.voting ? 'Stays as it is while people vote.' : '', s.owner ? 'Super admin only, shortly after signing in.' : ''].filter(Boolean).join(' ');
      out.push(`| ${cell(s.title)} | \`${s.name}\` | ${cell(inWords(s, s.default))} | ${cell(values(s))} | ${cell(notes)} |`);
    }
    out.push('');
  }
  return out.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const file = fileURLToPath(new URL('../../../docs/self-hosting/configuration.md', import.meta.url));
  const text = readFileSync(file, 'utf8');
  const [a, b] = [text.indexOf(START), text.indexOf(END)];
  if (a < 0 || b < a) throw new Error(`there is no place for the table in ${file}`);
  writeFileSync(file, `${text.slice(0, a)}${START}\n\n${settingsTable()}\n${text.slice(b)}`);
  console.log(`${SETTINGS.length} settings written into ${file}`);
}
