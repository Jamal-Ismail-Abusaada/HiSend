// Shared helpers: temp dir, statistics, background-load probe, JSON output.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

export const MiB = 1024 * 1024;
export const BENCH_DIR = path.dirname(fileURLToPath(import.meta.url));
// All temporary data lives here. Override with HISEND_BENCH_TMP.
export const TMP = process.env.HISEND_BENCH_TMP || path.join(os.tmpdir(), 'hisend-bench');
export const REPS = Number(process.env.REPS || 5);
// Label for the output file, so the whole suite can be repeated (RUN=run2).
export const RUN = process.env.RUN || 'run1';

export function tmp(name) {
  fs.mkdirSync(TMP, { recursive: true });
  return path.join(TMP, name);
}

export function stats(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => {
    const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
    return s[lo] + (s[hi] - s[lo]) * (i - lo);
  };
  const r = (v) => Math.round(v * 100) / 100;
  return { median: r(q(0.5)), min: r(s[0]), max: r(s.at(-1)), iqr: r(q(0.75) - q(0.25)), n: s.length, samples: xs.map(r) };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Percent of total CPU used by everything else while we are idle.
export async function backgroundCpu(ms = 2000) {
  const snap = () => os.cpus().reduce((a, c) => {
    const t = c.times; a.idle += t.idle; a.total += t.user + t.nice + t.sys + t.irq + t.idle; return a;
  }, { idle: 0, total: 0 });
  const a = snap(); await sleep(ms); const b = snap();
  return Math.round(1000 * (1 - (b.idle - a.idle) / (b.total - a.total))) / 10;
}

export async function save(name, data, bgBefore) {
  const out = {
    benchmark: name, run: RUN, date: new Date().toISOString(),
    env: {
      cpu: os.cpus()[0].model, logicalCpus: os.cpus().length,
      ramGB: +(os.totalmem() / 1e9).toFixed(1), freeRamGB: +(os.freemem() / 1e9).toFixed(1),
      os: `${os.type()} ${os.release()}`, node: process.version, openssl: process.versions.openssl,
      backgroundCpuPctBefore: bgBefore, backgroundCpuPctAfter: await backgroundCpu(1000),
    },
    caveat: 'Loopback / single machine, Node + OpenSSL. Relative indicators only: not Wi-Fi, not Rust.',
    ...data,
  };
  const dir = path.join(BENCH_DIR, 'results');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.${RUN}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log('saved', file);
}

// Throwaway self-signed certificate (ECDSA P-256) for the TLS tests.
export function makeCert() {
  const key = tmp('key.pem'), cert = tmp('cert.pem');
  if (!fs.existsSync(cert)) {
    const candidates = [process.env.OPENSSL_BIN, 'openssl', 'C:/Program Files/Git/mingw64/bin/openssl.exe', 'C:/Program Files/Git/usr/bin/openssl.exe'].filter(Boolean);
    let ok = false;
    for (const bin of candidates) {
      try {
        execFileSync(bin, ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
          '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=hisend-bench'], { stdio: 'ignore' });
        ok = true; break;
      } catch { /* try the next one */ }
    }
    if (!ok) throw new Error('openssl not found; set OPENSSL_BIN');
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

// Write a file of incompressible data without holding it in RAM.
export async function makeRandomFile(file, size) {
  const { randomBytes, createCipheriv } = await import('node:crypto');
  const c = createCipheriv('aes-128-ctr', randomBytes(16), randomBytes(16));
  const zero = Buffer.alloc(4 * MiB);
  const fd = fs.openSync(file, 'w');
  for (let left = size; left > 0;) {
    const n = Math.min(left, zero.length);
    fs.writeSync(fd, c.update(n === zero.length ? zero : zero.subarray(0, n)));
    left -= n;
  }
  fs.fsyncSync(fd); fs.closeSync(fd);
}

export function rm(p) { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
