import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
const root = new URL('../', import.meta.url);
let files = [];
for (const dir of ['app', 'server', 'scripts', 'tests']) {
  for (const entry of await readdir(new URL(dir + '/', root))) if (/\.(mjs|js)$/.test(entry)) files.push(`${dir}/${entry}`);
}
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { cwd: root, encoding: 'utf8' });
  if (result.error || result.status !== 0) { console.error(result.stderr || result.error); process.exit(1); }
}
console.log(`Syntax checked ${files.length} JavaScript modules.`);
