// Writes both apps' texts and icons from design/strings.json and design/icons.json.
// `node scripts/strings.mjs --check` only reports files that are out of date.
import { readFileSync, writeFileSync } from 'node:fs';
const root = new URL('../', import.meta.url);
const read = (path) => { try { return readFileSync(new URL(path, root), 'utf8').replaceAll('\r\n', '\n'); } catch { return ''; } };
const words = JSON.parse(read('design/strings.json'));
const icons = JSON.parse(read('design/icons.json'));
const windowsOnly = new Set(['drop', 'drop_now', 'or_choose', 'choose_files', 'saved_pc', 'save_folder', 'change', 'leave_title', 'leave_sub', 'stay', 'leave', 'n0', 'n1', 'n2', 'n_few', 'n_many', 'n_other']);
const xml = (t) => t.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll("'", "\\'");
const out = {};
for (const [lang, folder, kinds] of [['ar', 'values-ar', { zero: 'n0', one: 'n1', two: 'n2', few: 'n_few', many: 'n_many', other: 'n_other' }], ['en', 'values', { one: 'n1', other: 'n_other' }]]) {
  const t = words[lang];
  out[`android/app/src/main/res/${folder}/strings.xml`] = ['<resources>',
    ...Object.entries(t).filter(([k]) => !windowsOnly.has(k)).map(([k, v]) => `    <string name="${k}">${xml(v)}</string>`),
    '    <plurals name="n_files">', ...Object.entries(kinds).map(([q, k]) => `        <item quantity="${q}">${xml(t[k])}</item>`), '    </plurals>',
    `    <string-array name="units">${words.units[lang].map((u) => `<item>${u}</item>`).join('')}</string-array>`, '</resources>', ''].join('\n');
}
out['windows/ui/strings.js'] = `// Written by scripts/strings.mjs\nwindow.WORDS = ${JSON.stringify(words)};\nwindow.ICONS = ${JSON.stringify(icons)};\n`;
const missing = Object.keys(words.ar).filter((k) => !words.en[k]).concat(Object.keys(words.en).filter((k) => !words.ar[k]));
if (missing.length) throw new Error(`Missing translation: ${missing}`);
let stale = 0;
for (const [path, text] of Object.entries(out)) {
  if (read(path) === text) continue;
  stale++;
  if (process.argv.includes('--check')) console.error(`Out of date: ${path}`); else { writeFileSync(new URL(path, root), text); console.log(`Wrote ${path}`); }
}
if (process.argv.includes('--check') && stale) process.exit(1);
