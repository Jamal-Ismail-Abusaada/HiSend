import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
const root = new URL('../', import.meta.url);
let files = ['playwright.config.mjs'];
async function collect(dir) {
  for (const entry of await readdir(new URL(dir + '/', root), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) await collect(path);
    else if (/\.(mjs|js)$/.test(entry.name)) files.push(path);
  }
}
for (const dir of ['app', 'server', 'scripts', 'tests', 'windows/ui']) await collect(dir);
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { cwd: root, encoding: 'utf8' });
  if (result.error || result.status !== 0) { console.error(result.stderr || result.error); process.exit(1); }
}
console.log(`Syntax checked ${files.length} JavaScript modules.`);
