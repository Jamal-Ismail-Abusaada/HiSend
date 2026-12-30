// Thousands of small files over TLS 1.3 on loopback, three protocols:
//   newconn : one connection + one request + wait for ack, per file
//   perfile : one connection, one request per file, wait for each ack
//   batch   : one connection, all files streamed back to back, one final ack
// The receiver either discards data or writes real files. An artificial ack delay emulates Wi-Fi round trips.
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { stats, save, backgroundCpu, makeCert, tmp, rm, REPS } from './lib.mjs';

const N = Number(process.env.FILES || 2000), SIZE = 8 * 1024;
const { key, cert } = makeCert();
const opts = { key, cert, minVersion: 'TLSv1.3', rejectUnauthorized: false };
const src = tmp('small-src'), dst = tmp('small-dst');
const once = (e, ev) => new Promise((r) => e.once(ev, r));
// Spin on setImmediate: Windows timers are too coarse (~15 ms) to emulate a 5 ms round trip.
const delay = (ms) => new Promise((r) => { const t = performance.now(); const f = () => (performance.now() - t >= ms ? r() : setImmediate(f)); f(); });

// Frame: u32 length + payload. The receiver acks each frame (or only the last one for batch).
async function run(mode, toDisk, rtt) {
  if (toDisk) { rm(dst); fs.mkdirSync(dst, { recursive: true }); }
  let idx = 0;
  const srv = tls.createServer(opts, async (s) => {
    s.setNoDelay(true); s.on('error', () => {});
    let q = Buffer.alloc(0);
    for await (const d of s) {
      q = q.length ? Buffer.concat([q, d]) : d;
      while (q.length >= 4 && q.length >= 4 + q.readUInt32BE(0)) {
        const len = q.readUInt32BE(0), body = q.subarray(4, 4 + len); q = q.subarray(4 + len);
        const i = idx++;
        if (toDisk) fs.writeFileSync(path.join(dst, `${i}.bin`), body);
        if (mode !== 'batch' || i === N - 1) { if (rtt) await delay(rtt); s.write('k'); }
      }
    }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const open = async () => { const s = tls.connect({ ...opts, host: '127.0.0.1', port: srv.address().port }); s.on('error', () => {}); await once(s, 'secureConnect'); s.setNoDelay(true); return s; };
  const frame = (i) => { const b = fs.readFileSync(path.join(src, `${i}.bin`)); const h = Buffer.alloc(4); h.writeUInt32BE(b.length); return Buffer.concat([h, b]); };
  const t0 = performance.now();
  let s = mode === 'newconn' ? null : await open();
  for (let i = 0; i < N; i++) {
    if (mode === 'newconn') { s = await open(); }
    const ok = s.write(frame(i));
    if (mode !== 'batch') await once(s, 'data'); else if (!ok) await once(s, 'drain');
    if (mode === 'newconn') s.destroy();
  }
  if (mode === 'batch') await once(s, 'data');
  const dt = (performance.now() - t0) / 1000;
  s.destroy(); srv.close();
  if (idx !== N) throw new Error(`received ${idx} of ${N}`);
  return { filesPerSec: N / dt, sec: dt };
}

const bg = await backgroundCpu();
try {
  rm(src); fs.mkdirSync(src, { recursive: true });
  for (let i = 0; i < N; i++) fs.writeFileSync(path.join(src, `${i}.bin`), crypto.randomBytes(SIZE));
  for (let i = 0; i < N; i++) fs.readFileSync(path.join(src, `${i}.bin`)); // warm the cache (and the antivirus)
  const CASES = [];
  for (const rtt of [0, 5]) for (const disk of [false, true]) for (const mode of ['newconn', 'perfile', 'batch'])
    if (!(rtt && disk)) CASES.push([`${mode} | ${disk ? 'write files' : 'discard'} | rtt+${rtt}ms`, mode, disk, rtt]);
  const acc = {};
  for (let r = 0; r < REPS; r++) for (const [n, ...a] of CASES) (acc[n] ??= []).push(await run(...a));
  const results = Object.fromEntries(Object.entries(acc).map(([n, x]) => [n, { filesPerSec: stats(x.map((v) => v.filesPerSec)), seconds: stats(x.map((v) => v.sec)) }]));
  console.table(Object.fromEntries(Object.entries(results).map(([n, v]) => [n, { filesPerSec: v.filesPerSec.median, sec: v.seconds.median, min: v.seconds.min, max: v.seconds.max }])));
  await save('small-files', { files: N, fileBytes: SIZE, note: 'Client and server share one Node process/thread. rtt+5ms delays each ack; TCP/TLS handshake round trips are not delayed, so newconn is flattered.', results }, bg);
} finally { rm(src); rm(dst); }
