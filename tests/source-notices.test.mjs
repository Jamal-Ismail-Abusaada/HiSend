import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preserveSourceNotices } from '../scripts/source-notices.mjs';

test('original copyrights survive lowercase, underscore, and nested legal filenames', () => {
  const root = mkdtempSync(join(tmpdir(), 'hisend-notices-'));
  try {
    mkdirSync(join(root, 'vendor'));
    writeFileSync(join(root, 'license-mit'), 'Copyright (c) Original author A');
    writeFileSync(join(root, 'LICENSE_MIT'), 'Copyright (c) Original author B');
    writeFileSync(join(root, 'vendor', 'NOTICE.txt'), 'Third-party attribution');
    const output = join(root, 'output.txt');
    preserveSourceNotices({ packages: [{ name: 'fixture', version: '1.0.0', source: 'registry+https://example.test', manifest_path: join(root, 'Cargo.toml'), license: 'MIT', repository: 'https://example.test/project' }] }, output);
    const text = readFileSync(output, 'utf8');
    assert.ok(text.includes('Original author A') && text.includes('Original author B') && text.includes('Third-party attribution'));
    const index = JSON.parse(readFileSync(join(root, 'output.json')));
    assert.equal(index[0].files.length, 3);
    assert.ok(!JSON.stringify(index).includes(root));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
