import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { displayName, manifestFiles } from '../server/validation.mjs';
import { messages, formatFileCount } from '../app/i18n.js';

test('Arabic filenames, nested paths and zero-byte files retain their metadata', () => {
  const result = manifestFiles([{ name: 'صورة.heic', relativePath: 'رحلة/صورة.heic', size: 0 }, { name: 'film 8K.mkv', size: 2 ** 34 }]);
  assert.equal(result.files[0].relativePath, 'رحلة/صورة.heic');
  assert.equal(result.total, 2 ** 34);
});
test('reject paths and control characters rather than using them as storage locations', () => {
  for (const name of ['..', '.', '../a', 'a/b', 'a\\b', 'C:a', '\u202Egpj.exe', 'a\u0000b'])
    assert.throws(() => manifestFiles([{ name, size: 1 }]));
  for (const relativePath of ['/x/a', '../a', 'folder/../a', 'x\\a', 'C:/a', 'a//a', 'folder/b'])
    assert.throws(() => manifestFiles([{ name: 'a', relativePath, size: 1 }]));
});
test('reject duplicate paths, unsafe sizes and oversized manifests', () => {
  for (const size of [-1, 0.5, NaN, Infinity, 2 ** 53]) assert.throws(() => manifestFiles([{ name: 'a', size }]));
  assert.throws(() => manifestFiles([{ name: 'a', size: 0 }, { name: 'a', size: 0 }]));
  assert.throws(() => manifestFiles(Array.from({ length: 501 }, (_, i) => ({ name: String(i), size: 0 }))));
  assert.throws(() => manifestFiles([]));
});
test('device names are readable, bounded and cannot contain control characters', () => {
  assert.equal(displayName('  حاسوبي  '), 'حاسوبي');
  for (const name of ['', 'x'.repeat(81), 'a\nb', '\u2066a']) assert.throws(() => displayName(name));
});
test('Arabic and English provide exactly the same translation keys', () => {
  assert.deepEqual(Object.keys(messages.ar).sort(), Object.keys(messages.en).sort());
});
test('file counts use Arabic singular, dual and plural forms', () => {
  assert.equal(formatFileCount('ar', 1), 'ملف واحد');
  assert.equal(formatFileCount('ar', 2), 'ملفان');
  assert.ok(formatFileCount('ar', 3).endsWith('ملفات'));
  assert.ok(formatFileCount('ar', 11).endsWith('ملفًا'));
  assert.ok(formatFileCount('ar', 100).endsWith('ملف'));
  assert.equal(formatFileCount('en', 1), '1 file');
});

function luminance(hex) {
  const values = hex.slice(1).match(/../g).map(part => parseInt(part, 16) / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
  return values[0] * .2126 + values[1] * .7152 + values[2] * .0722;
}
test('design colors meet the declared text, focus and control contrast thresholds', async () => {
  const tokens = JSON.parse(await readFile(new URL('../design/tokens.v1.json', import.meta.url)));
  for (const [theme, colors] of Object.entries(tokens.color)) for (const [fore, back, minimum] of tokens.contrastPairs) {
    const values = [luminance(colors[fore]), luminance(colors[back])].sort((a, b) => b - a);
    const ratio = (values[0] + .05) / (values[1] + .05);
    assert.ok(ratio >= minimum, `${theme} ${fore}/${back}: ${ratio.toFixed(2)} < ${minimum}`);
  }
});
