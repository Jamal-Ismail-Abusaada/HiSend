// Resume simulation. The receiver process is killed hard (no clean-up) mid-transfer, garbage is appended to emulate a
// torn write, then a new receiver re-verifies its journal and asks for the first missing chunk.
// The final SHA-256 must match the source. The chunk list (manifest) is sent first; chunks are hashed individually.
import fs from 'node:fs';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stats, save, backgroundCpu, makeCert, makeRandomFile, tmp, rm, MiB } from './lib.mjs';

const SELF = fileURLToPath(import.meta.url);
const sha = (b) => crypto.createHash('sha256').update(b).digest();
const once = (e, ev) => new Promise((r) => e.once(ev, r));
const tlsOpts = () => ({ ...makeCert(), minVersion: 'TLSv1.3', rejectUnauthorized: false });

if (process.argv[2] === 'recv') {
  const [, , , part, journal, sizeS, chunkS, manifestFile] = process.argv;
  const size = +sizeS, chunk = +chunkS, manifest = fs.readFileSync(manifestFile); // 32 bytes per chunk
  const t0 = performance.now();
  // Recovery: trust nothing. Re-hash every chunk the journal claims, stop at the first bad one, truncate the rest.
  let next = 0;
  const fd = fs.openSync(part, fs.existsSync(part) ? 'r+' : 'w+');
  const claimed = fs.existsSync(journal) ? fs.statSync(journal).size : 0; // one byte per completed chunk
  const buf = Buffer.allocUnsafe(chunk);
  while (next < claimed) {
    const len = Math.min(chunk, size - next * chunk);
    const n = fs.readSync(fd, buf, 0, len, next * chunk);
    if (n !== len || !sha(buf.subarray(0, len)).equals(manifest.subarray(next * 32, next * 32 + 32))) break;
    next++;
  }
  const partBefore = fs.fstatSync(fd).size;
  fs.ftruncateSync(fd, Math.min(size, next * chunk));
  fs.writeFileSync(journal, Buffer.alloc(next, 1));
  const jfd = fs.openSync(journal, 'a');
  const verifyMs = performance.now() - t0;
  const srv = tls.createServer(tlsOpts(), async (s) => {
    s.on('error', () => {});
    s.write(JSON.stringify({ from: next }) + '\n');
    let fill = 0, received = 0;
    for await (const d of s) {
      received += d.length;
      for (let o = 0; o < d.length;) {
        const want = Math.min(chunk, size - next * chunk), n = Math.min(want - fill, d.length - o);
        d.copy(buf, fill, o, o + n); fill += n; o += n;
        if (fill === want) {
          if (!sha(buf.subarray(0, want)).equals(manifest.subarray(next * 32, next * 32 + 32))) throw new Error('bad chunk');
          fs.writeSync(fd, buf, 0, want, next * chunk);
          fs.fdatasyncSync(fd);      // data first ...
          fs.writeSync(jfd, '\x01'); // ... journal entry second
          fill = 0; next++; process.send({ progress: next });
        }
      }
    }
    fs.closeSync(fd); fs.closeSync(jfd); srv.close();
    process.send({ finished: next * chunk >= size, received }, () => process.disconnect());
  }).listen(0, '127.0.0.1', () => process.send({ port: srv.address().port, from: next, verifyMs, partBefore }));
} else {
  const bg = await backgroundCpu();
  const SIZE = 256 * MiB + 12345; // deliberately not a multiple of the chunk size
  const src = tmp('resume-src.bin'), part = tmp('resume.part'), journal = tmp('resume.journal'), mf = tmp('resume.manifest');
  const results = [];
  try {
    await makeRandomFile(src, SIZE);
    const whole = crypto.createHash('sha256'); for await (const d of fs.createReadStream(src)) whole.update(d);
    const expected = whole.digest('hex');

    async function attempt(chunk, killAt) {
      const R = fork(SELF, ['recv', part, journal, String(SIZE), String(chunk), mf]);
      const hello = await once(R, 'message');
      let dead = false, fin = null, tResume = null; const t0 = performance.now();
      const gone = once(R, 'exit').then(() => { dead = true; });
      R.on('message', (m) => { if (m.finished !== undefined) fin = m; if (m.progress) { tResume ??= performance.now() - t0; if (killAt && m.progress >= killAt) R.kill('SIGKILL'); } });
      const s = tls.connect({ ...tlsOpts(), host: '127.0.0.1', port: hello.port });
      s.on('error', () => {}); s.on('close', () => { dead = true; });
      const from = JSON.parse((await once(s, 'data')).toString()).from; s.resume();
      const fd = fs.openSync(src, 'r'); let sent = 0;
      for (let off = from * chunk; off < SIZE && !dead;) {
        const b = Buffer.allocUnsafe(Math.min(chunk, SIZE - off)); fs.readSync(fd, b, 0, b.length, off); off += b.length;
        await Promise.race([new Promise((r) => s.write(b, r)), gone]); if (!dead) sent += b.length;
      }
      fs.closeSync(fd); if (!dead) s.end();
      await gone; s.destroy();
      return { ...hello, sent, fin, firstChunkMs: tResume };
    }

    for (const chunkMiB of [1, 4, 16]) {
      const chunk = chunkMiB * MiB, count = Math.ceil(SIZE / chunk);
      const m = [], fd = fs.openSync(src, 'r');
      for (let i = 0; i < count; i++) { const b = Buffer.allocUnsafe(Math.min(chunk, SIZE - i * chunk)); fs.readSync(fd, b, 0, b.length, i * chunk); m.push(sha(b)); }
      fs.closeSync(fd); fs.writeFileSync(mf, Buffer.concat(m));
      for (const point of [0.1, 0.5, 0.9]) {
        rm(part); rm(journal);
        const killAt = Math.max(1, Math.round(count * point));
        await attempt(chunk, killAt);
        // Torn write: corrupt the last chunk the journal claims, and add a partial tail.
        const claimed = fs.statSync(journal).size;
        const pfd = fs.openSync(part, 'r+'); fs.writeSync(pfd, crypto.randomBytes(512), 0, 512, (claimed - 1) * chunk + 1000);
        fs.closeSync(pfd); fs.appendFileSync(part, crypto.randomBytes(100000));
        const second = await attempt(chunk, 0);
        const h = crypto.createHash('sha256'); for await (const d of fs.createReadStream(part)) h.update(d);
        const row = { chunkMiB, killedAtPct: point * 100, chunksInJournal: claimed, resumedFromChunk: second.from,
          corruptionDetected: second.from === claimed - 1, verifyMs: Math.round(second.verifyMs), verifyMBps: Math.round(second.from * chunk / 1e3 / second.verifyMs),
          connectToFirstVerifiedChunkMs: Math.round(second.firstChunkMs), resentAfterResumeMiB: Math.round(second.fin.received / MiB),
          resentPctOfFile: Math.round(1000 * second.fin.received / SIZE) / 10, hashMatches: h.digest('hex') === expected && fs.statSync(part).size === SIZE };
        console.log(JSON.stringify(row)); results.push(row);
      }
    }
    await save('resume', { fileBytes: SIZE, allHashesMatch: results.every((r) => r.hashMatches), allCorruptionDetected: results.every((r) => r.corruptionDetected), results }, bg);
    if (!results.every((r) => r.hashMatches && r.corruptionDetected)) process.exitCode = 1;
  } finally { for (const f of [src, part, journal, mf]) rm(f); }
}
