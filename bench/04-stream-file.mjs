// End-to-end pipeline: read file -> SHA-256 -> TLS 1.3 -> SHA-256 -> write file + fsync, constant memory.
// Reports throughput, peak RSS of each side for a small and a large file, and checks the hash.
// Receiver modes separate the disk from the rest:
//   discard   : hash only, nothing written
//   direct    : write every network buffer as it arrives (many small writes)
//   coalesced : gather 1 MiB, then write
import fs from 'node:fs';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stats, save, backgroundCpu, makeCert, makeRandomFile, tmp, rm, MiB, REPS } from './lib.mjs';

const SELF = fileURLToPath(import.meta.url);
const CHUNK = 1 * MiB;
const once = (e, ev) => new Promise((r) => e.once(ev, r));

if (process.argv[2]) {
  // Fixed-size reused read buffer and stream back-pressure keep memory independent of the file size.
  const { key, cert } = makeCert();
  const opts = { key, cert, minVersion: 'TLSv1.3', ciphers: 'TLS_AES_128_GCM_SHA256', rejectUnauthorized: false };
  const h = crypto.createHash('sha256');
  const base = process.memoryUsage().rss;
  const peak = () => process.resourceUsage().maxRSS * 1024;
  if (process.argv[2] === 'recv') {
    const [, , , file, mode] = process.argv;
    const srv = tls.createServer(opts, async (s) => {
      const fd = mode === 'discard' ? null : fs.openSync(file, 'w');
      const big = Buffer.allocUnsafeSlow(CHUNK); let fill = 0, writes = 0;
      const put = (b) => { fs.writeSync(fd, b); writes++; };
      for await (const d of s) {
        h.update(d);
        if (mode === 'direct') put(d);
        else if (mode === 'coalesced') for (let o = 0; o < d.length;) {
          const n = d.copy(big, fill, o); fill += n; o += n;
          if (fill === CHUNK) { put(big); fill = 0; }
        }
      }
      if (fd !== null) { if (fill) put(big.subarray(0, fill)); fs.fsyncSync(fd); fs.closeSync(fd); }
      srv.close();
      process.send({ sha: h.digest('hex'), base, peak: peak(), writes }, () => process.disconnect());
    }).listen(0, '127.0.0.1', () => process.send({ port: srv.address().port }));
  } else {
    const s = tls.connect({ ...opts, host: '127.0.0.1', port: Number(process.argv[4]) });
    // The receiver may exit as soon as it has everything, which can surface here as a late reset.
    // That is harmless after the last byte (the hashes are compared); any earlier error must fail the run.
    let allSent = false;
    s.on('error', (e) => { if (!allSent) throw e; });
    s.resume();
    await once(s, 'secureConnect');
    const fd = fs.openSync(process.argv[3], 'r');
    // Two buffers in rotation: one may still be in flight inside the socket while the other is filled.
    const bufs = [Buffer.allocUnsafeSlow(CHUNK), Buffer.allocUnsafeSlow(CHUNK)];
    let prev = Promise.resolve();
    for (let i = 0; ; i++) {
      const b = bufs[i % 2], n = fs.readSync(fd, b, 0, CHUNK, null);
      if (!n) break;
      h.update(b.subarray(0, n));
      const sent = new Promise((r) => s.write(b.subarray(0, n), r));
      await prev; prev = sent;
    }
    await prev; allSent = true; fs.closeSync(fd); s.end();
    process.send({ sha: h.digest('hex'), base, peak: peak() }, () => process.disconnect());
  }
} else {
  const bg = await backgroundCpu();
  const src = tmp('src.bin'), dst = tmp('dst.bin'), results = {};
  try {
    const LARGE = Number(process.env.FILE_MIB || 900) * MiB;
    for (const [size, modes] of [[100 * MiB, ['direct']], [LARGE, ['coalesced', 'direct', 'discard']]]) {
      await makeRandomFile(src, size);
      const runs = {};
      // Interleave the modes so that load and disk state affect all of them alike.
      for (let r = 0; r < REPS; r++) for (const mode of modes) {
        rm(dst);
        const R = fork(SELF, ['recv', dst, mode]);
        const { port } = await once(R, 'message');
        const t0 = performance.now(), rd = once(R, 'message');
        const S = fork(SELF, ['send', src, String(port)]);
        const s = await once(S, 'message'), d = await rd;
        const dt = (performance.now() - t0) / 1000;
        if (s.sha !== d.sha || (mode !== 'discard' && fs.statSync(dst).size !== size)) throw new Error('hash mismatch');
        (runs[mode] ??= []).push({ mbps: size / 1e6 / dt, sPeak: s.peak / MiB, dPeak: d.peak / MiB, sBase: s.base / MiB, dBase: d.base / MiB, writes: d.writes });
      }
      for (const [mode, xs] of Object.entries(runs)) {
        const name = `${size / MiB} MiB ${mode}`;
        results[name] = {
          allHashesMatch: true, receiverWriteCalls: xs[0].writes, throughputMBps: stats(xs.map((x) => x.mbps)),
          senderPeakRssMiB: stats(xs.map((x) => x.sPeak)), receiverPeakRssMiB: stats(xs.map((x) => x.dPeak)),
          senderBaseRssMiB: stats(xs.map((x) => x.sBase)), receiverBaseRssMiB: stats(xs.map((x) => x.dBase)) };
        const v = results[name];
        console.log(name.padEnd(20), 'MB/s', v.throughputMBps.samples, 'peak RSS MiB send/recv', v.senderPeakRssMiB.median, v.receiverPeakRssMiB.median);
      }
    }
    await save('stream-file', { unit: 'MB/s; RSS in MiB (includes the ~40 MiB Node runtime)', chunkBytes: CHUNK, results }, bg);
  } finally { rm(src); rm(dst); }
}
