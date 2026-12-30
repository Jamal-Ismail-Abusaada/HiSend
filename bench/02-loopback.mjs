// Memory-to-memory throughput over 127.0.0.1: TCP vs TLS 1.3, cipher suites, 1/2/4 connections, write size.
// One process per side; every connection has its own worker thread on both sides, so extra connections
// can use extra cores (otherwise Node's single thread would hide any gain).
import net from 'node:net';
import tls from 'node:tls';
import { fork } from 'node:child_process';
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { stats, save, backgroundCpu, makeCert, MiB, REPS } from './lib.mjs';

const SELF = fileURLToPath(import.meta.url);
const TOTAL = Number(process.env.TOTAL_MIB || 512) * MiB;
const once = (e, ev) => new Promise((r) => e.once(ev, r));

if (!isMainThread) {
  const { side, cfg, port, bytes, key, cert } = workerData;
  const pem = { key: Buffer.from(key), cert: Buffer.from(cert) };
  const common = { ...pem, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ciphers: cfg.cipher || 'TLS_AES_128_GCM_SHA256' };
  if (side === 'recv') {
    let got = 0;
    const onSock = (s) => {
      s.on('data', (d) => { got += d.length; if (got >= bytes) { s.end('k'); srv.close(); parentPort.postMessage({ done: true }); } });
      s.on('error', () => {});
    };
    // Mutual TLS: the client certificate is requested; identity pinning is irrelevant to throughput.
    const srv = cfg.tls ? tls.createServer({ ...common, requestCert: true, rejectUnauthorized: false }, onSock) : net.createServer(onSock);
    srv.listen(0, '127.0.0.1', () => parentPort.postMessage({ port: srv.address().port }));
  } else {
    const s = cfg.tls ? tls.connect({ ...common, host: '127.0.0.1', port, rejectUnauthorized: false }) : net.connect(port, '127.0.0.1');
    await once(s, cfg.tls ? 'secureConnect' : 'connect');
    if (!cfg.tls) s.setNoDelay(true);
    s.on('error', () => {}); s.resume();
    parentPort.postMessage({ ready: true });
    await once(parentPort, 'message');
    const buf = crypto.randomBytes(cfg.buf);
    for (let left = bytes; left > 0;) {
      const n = Math.min(left, buf.length); left -= n;
      if (!s.write(n === buf.length ? buf : buf.subarray(0, n))) await once(s, 'drain');
    }
    await once(s, 'end'); s.destroy(); parentPort.close();
  }
} else if (process.argv[2] === 'side') {
  // Child process hosting all workers of one side.
  process.on('message', async ({ side, cfg, ports, pem }) => {
    if (side === undefined) return;
    let cpu0; // taken once the workers are connected, so start-up is excluded
    const ws = Array.from({ length: cfg.conns }, (_, i) => new Worker(SELF, {
      workerData: { side, cfg, port: ports?.[i], bytes: Math.floor(TOTAL / cfg.conns), key: pem.key, cert: pem.cert } }));
    const first = await Promise.all(ws.map((w) => once(w, 'message')));
    if (side === 'recv') {
      const done = Promise.all(ws.map((w) => once(w, 'message')));
      process.send({ ports: first.map((m) => m.port) });
      cpu0 = process.cpuUsage();
      await done;
    } else {
      cpu0 = process.cpuUsage();
      process.send({ ready: true });
      await new Promise((r) => process.once('message', r)); // "go"
      ws.forEach((w) => w.postMessage('go'));
      await Promise.all(ws.map((w) => once(w, 'exit')));
    }
    const c = process.cpuUsage(cpu0);
    process.send({ finished: true, cpuS: (c.user + c.system) / 1e6 }, () => process.disconnect());
  });
} else {
  const { key, cert } = makeCert();
  const pem = { key: key.toString(), cert: cert.toString() };
  async function run(cfg) {
    const R = fork(SELF, ['side']), S = fork(SELF, ['side']);
    R.send({ side: 'recv', cfg, pem });
    const { ports } = await once(R, 'message');
    S.send({ side: 'send', cfg, pem, ports });
    await once(S, 'message');
    const rd = once(R, 'message'), sd = once(S, 'message');
    const t0 = performance.now();
    S.send({ go: true });
    const r = await rd; const dt = (performance.now() - t0) / 1000; const s = await sd;
    const gb = TOTAL / 1e9;
    return { mbps: TOTAL / 1e6 / dt, sendCpuPerGB: s.cpuS / gb, recvCpuPerGB: r.cpuS / gb };
  }
  const B = 256 * 1024;
  const CONFIGS = {
    ...Object.fromEntries([1, 2, 4].map((n) => [`tcp ${n} conn`, { tls: false, conns: n, buf: B }])),
    ...Object.fromEntries([1, 2, 4].map((n) => [`tls13 aes128 ${n} conn`, { tls: true, conns: n, buf: B }])),
    'tls13 aes256 1 conn': { tls: true, conns: 1, buf: B, cipher: 'TLS_AES_256_GCM_SHA384' },
    'tls13 chacha20 1 conn': { tls: true, conns: 1, buf: B, cipher: 'TLS_CHACHA20_POLY1305_SHA256' },
    ...Object.fromEntries([4, 16, 64, 1024, 4096].flatMap((k) => [
      [`tcp 1 conn write=${k}KiB`, { tls: false, conns: 1, buf: k * 1024 }],
      [`tls13 aes128 1 conn write=${k}KiB`, { tls: true, conns: 1, buf: k * 1024 }]])),
  };
  const bg = await backgroundCpu();
  const acc = {};
  for (let r = 0; r < REPS; r++) for (const [n, cfg] of Object.entries(CONFIGS)) (acc[n] ??= []).push(await run(cfg));
  const results = Object.fromEntries(Object.entries(acc).map(([n, xs]) => [n, {
    config: CONFIGS[n], throughputMBps: stats(xs.map((x) => x.mbps)),
    senderCpuSecPerGB: stats(xs.map((x) => x.sendCpuPerGB)), receiverCpuSecPerGB: stats(xs.map((x) => x.recvCpuPerGB)) }]));
  console.table(Object.fromEntries(Object.entries(results).map(([n, v]) => [n, {
    MBps: v.throughputMBps.median, min: v.throughputMBps.min, max: v.throughputMBps.max, sCPU: v.senderCpuSecPerGB.median, rCPU: v.receiverCpuSecPerGB.median }])));
  await save('loopback', { unit: 'MB/s', bytesPerRun: TOTAL, defaultWriteBytes: B, results }, bg);
}
