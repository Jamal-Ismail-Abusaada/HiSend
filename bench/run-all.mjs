// Runs the suite one benchmark at a time (parallel runs would disturb each other), then removes the temp data.
// Usage: node run-all.mjs [run label]     PYTHON=<python with blake3 installed> to include BLAKE3
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { BENCH_DIR, TMP, tmp, rm, backgroundCpu, sleep } from './lib.mjs';

const RUN = process.argv[2] || 'run1', py = process.env.PYTHON || 'python';
const STEPS = [
  ['node', '01-crypto.mjs', { REPS: 5 }], [py, '01b-blake3.py', { REPS: 7 }],
  ['node', '02-loopback.mjs', { REPS: 3, TOTAL_MIB: 256 }], [py, '03-disk.py', { REPS: 3, DISK_MIB: 512 }],
  ['node', '04-stream-file.mjs', { REPS: 3, FILE_MIB: 900 }], ['node', '05-small-files.mjs', { REPS: 3, FILES: 300 }],
  ['node', '06-resume.mjs', {}],
];
const only = process.env.ONLY?.split(',');
for (const [cmd, file, env] of STEPS) {
  if (only && !only.some((o) => file.startsWith(o))) continue;
  // Wait up to a minute for a quiet machine, then run anyway and record the load.
  let bg = await backgroundCpu(3000);
  for (let i = 0; bg > 30 && i < 8; i++) { await sleep(4000); bg = await backgroundCpu(3000); }
  console.log(`\n=== ${file} (${RUN}), background CPU ${bg}%`);
  const e = { ...process.env, RUN, HISEND_BENCH_TMP: TMP, BG_CPU: String(bg) };
  for (const [k, v] of Object.entries(env)) e[k] = process.env[k] || String(v);
  const r = spawnSync(cmd === 'node' ? process.execPath : cmd, [path.join(BENCH_DIR, file)], { stdio: 'inherit', env: e });
  if (r.error || r.status !== 0) { console.error(`${file} failed (${r.error?.message || r.status})`); process.exitCode = 1; }
}
for (const f of ['key.pem', 'cert.pem']) rm(tmp(f));
