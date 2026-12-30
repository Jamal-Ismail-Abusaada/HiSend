// Single-thread hash and AEAD throughput (MB/s, 1 MB = 1e6 bytes) at several buffer sizes.
//
// AEADs are measured in two ways, because the difference is large in Node:
//   stream : one long-lived cipher object fed many buffers  -> close to the cipher's own speed
//   percall: a new cipher object, nonce and tag per buffer   -> mostly Node object overhead, NOT cipher speed
// `openssl speed` runs as an independent reference for 16 KiB blocks (the TLS record size).
//
// Every sample gives two rates: per wall-clock second, and per CPU second of this process.
// The second one is much less sensitive to other programs using the machine.
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { stats, save, backgroundCpu, REPS } from './lib.mjs';

const SIZES = [16 * 1024, 64 * 1024, 1024 * 1024];
const TARGET_MS = 300; // measured time per sample

const hash = (algo) => (buf) => { const h = crypto.createHash(algo); return { step: () => h.update(buf), end: () => h.digest() }; };
const stream = (algo, keyLen) => (buf) => {
  const c = crypto.createCipheriv(algo, crypto.randomBytes(keyLen), Buffer.alloc(12), { authTagLength: 16 });
  return { step: () => c.update(buf), end: () => { c.final(); c.getAuthTag(); } };
};
const percall = (algo, keyLen) => (buf) => {
  const key = crypto.randomBytes(keyLen), nonce = Buffer.alloc(12); let n = 0;
  return {
    step: () => {
      nonce.writeUInt32BE(n++, 8);
      const c = crypto.createCipheriv(algo, key, nonce, { authTagLength: 16 });
      c.update(buf); c.final(); c.getAuthTag();
    }, end: () => {},
  };
};
const ALGOS = { sha256: hash('sha256') };
for (const [a, k] of [['aes-128-gcm', 16], ['aes-256-gcm', 32], ['chacha20-poly1305', 32]]) {
  ALGOS[`${a} stream`] = stream(a, k); ALGOS[`${a} percall`] = percall(a, k);
}

function sample(make, buf) {
  const { step, end } = make(buf);
  for (let i = 0; i < 20; i++) step(); // warm-up
  let bytes = 0, t; const c0 = process.cpuUsage(), t0 = performance.now();
  do { for (let i = 0; i < 4; i++) step(); bytes += 4 * buf.length; t = performance.now() - t0; } while (t < TARGET_MS);
  const c = process.cpuUsage(c0);
  end();
  return { wall: bytes / 1e6 / (t / 1000), cpu: bytes / (c.user + c.system) }; // bytes per microsecond = MB/s
}

// "+R" lines hold bytes per second. Default timing counts CPU time, `-elapsed` counts wall time.
function opensslSpeed(name, elapsed) {
  try {
    const out = execFileSync(process.env.OPENSSL_BIN || 'openssl',
      ['speed', ...(elapsed ? ['-elapsed'] : []), '-mr', '-seconds', '2', '-bytes', '16384', '-evp', name], { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    const f = out.match(/^\+F:\d+:[^:]+:([\d.]+)/m);
    return f ? Math.round(Number(f[1]) / 1e6) : `unparsed: ${out.slice(0, 200)}`;
  } catch (e) { return `not available: ${e.message.slice(0, 80)}`; }
}

const bg = await backgroundCpu();
const acc = {};
// Interleave the algorithms so that background load drifts affect all of them alike.
for (let r = 0; r < REPS; r++)
  for (const size of SIZES)
    for (const [name, make] of Object.entries(ALGOS))
      ((acc[name] ??= {})[size] ??= []).push(sample(make, crypto.randomBytes(size)));

const results = {}, table = {};
for (const [n, by] of Object.entries(acc)) {
  results[n] = {}; table[n] = {};
  for (const [s, xs] of Object.entries(by)) {
    results[n][s] = { perCpuSecond: stats(xs.map((x) => x.cpu)), perWallSecond: stats(xs.map((x) => x.wall)) };
    table[n][`${s / 1024}K cpu`] = Math.round(results[n][s].perCpuSecond.median);
    table[n][`${s / 1024}K wall`] = Math.round(results[n][s].perWallSecond.median);
  }
}
const reference = {};
for (const n of ['sha256', 'aes-128-gcm', 'aes-256-gcm', 'chacha20-poly1305'])
  reference[n] = { cpuTimeMBps: opensslSpeed(n, false), elapsedMBps: opensslSpeed(n, true) };
console.table(table); console.table(reference);
await save('crypto', { unit: 'MB/s, single thread', bufferSizesBytes: SIZES, results, opensslSpeed16KiB: reference }, bg);
