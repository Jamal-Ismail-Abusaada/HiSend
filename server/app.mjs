import http from 'node:http';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { mkdir, open, rm, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError, requireValue, displayName, manifestFiles } from './validation.mjs';
import { createNetwork, isPrivateAddress } from './network.mjs';

const WEB = fileURLToPath(new URL('../app/', import.meta.url));
const CHUNK = 1024 * 1024;
const TERMINAL = new Set(['completed', 'declined', 'cancelled', 'expired']);
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const ASSETS = new Set(['index.html', 'app.js', 'connection.js', 'transport.js', 'i18n.js', 'styles.css', 'tokens.css', 'logo.svg']);

async function readBody(req, limit) {
  let length = 0;
  const parts = [];
  for await (const part of req) {
    length += part.length;
    requireValue(length <= limit, 413, 'body_too_large');
    parts.push(part);
  }
  return Buffer.concat(parts, length);
}
async function jsonBody(req) {
  try { return JSON.parse((await readBody(req, 512 * 1024)).toString('utf8')); }
  catch (e) { if (e instanceof AppError) throw e; throw new AppError(400, 'invalid_json'); }
}
function json(res, status, body) {
  if (!res.destroyed) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); }
}

export async function createApp({ dataDir, clock = Date.now, networkOptions = {} } = {}) {
  requireValue(dataDir && path.isAbsolute(dataDir), 500, 'data_directory_required');
  // Each run owns only its own random directory. Existing/user files are never touched.
  const runDir = path.join(dataDir, randomUUID());
  await mkdir(runDir, { recursive: true, mode: 0o700 });
  const sessions = new Map(), transfers = new Map();
  let localOrigin;
  const visible = session => [...transfers.values()].filter(t => t.sender === session.id || t.receiver === session.id);
  const online = s => clock() - s.lastSeen < 15000;
  const publicTransfer = t => ({
    id: t.id, sender: t.sender, receiver: t.receiver, senderName: t.senderName, receiverName: t.receiverName,
    status: t.status, total: t.total, created: t.created, updated: t.updated, revision: t.revision,
    files: t.files.map(({ hash, busy, ...file }) => file),
  });
  function state(s, surface) {
    return {
      me: { id: s.id, name: s.name, receiving: s.receiving, approved: s.approved },
      peers: s.approved ? [...sessions.values()].filter(peer => peer.id !== s.id && peer.approved && peer.receiving && online(peer))
        .map(peer => ({ id: peer.id, name: peer.name })) : [],
      transfers: s.approved ? visible(s).map(publicTransfer) : [], chunkBytes: CHUNK,
      mode: surface === 'local' ? 'loopback-development' : 'lan-companion',
      ...(surface === 'local' ? { network: { ...network.status(), devices: [...sessions.values()].filter(peer => peer.surface === 'network')
        .map(peer => ({ id: peer.id, name: peer.name, approved: peer.approved, online: online(peer), created: peer.created })) } } : {}),
    };
  }
  function authenticate(req, surface) {
    const cookieName = surface === 'local' ? 'hisend' : '__Host-hisend';
    const token = new RegExp(`(?:^|;\\s*)${cookieName}=([a-f0-9]{64})(?:;|$)`).exec(req.headers.cookie || '')?.[1];
    const session = sessions.get(token);
    requireValue(session && session.surface === surface && clock() - session.lastSeen < 12 * 60 * 60 * 1000 && (session.approved || clock() - session.created <= 2 * 60000), 401, 'session_expired');
    session.lastSeen = clock();
    return session;
  }
  function member(id, session) {
    const t = transfers.get(id);
    requireValue(t && (t.sender === session.id || t.receiver === session.id), 404, 'transfer_not_found');
    return t;
  }
  async function discard(t) {
    // A chunk in flight owns an open file. Its finally block performs deferred cleanup.
    if (!t.files.some(f => f.busy)) await rm(path.join(runDir, t.id), { recursive: true, force: true });
  }
  async function revokeDevice(id) {
    const entry = [...sessions.entries()].find(([, peer]) => peer.id === id && peer.surface === 'network');
    requireValue(entry, 404, 'device_not_found');
    sessions.delete(entry[0]);
    for (const transfer of transfers.values()) if ((transfer.sender === id || transfer.receiver === id) && !TERMINAL.has(transfer.status)) {
      transfer.status = 'cancelled'; transfer.revision++; transfer.updated = clock(); await discard(transfer);
    }
  }
  async function finishFile(t, f) {
    const location = path.join(runDir, t.id, f.id);
    const handle = await open(location, 'a', 0o600);
    try { await handle.sync(); } finally { await handle.close(); }
    // Read back the stored file with bounded memory, compare with the incoming stream.
    const diskHash = createHash('sha256');
    for await (const bytes of createReadStream(location)) diskHash.update(bytes);
    const received = f.hash.copy().digest('hex');
    requireValue(diskHash.digest('hex') === received, 500, 'disk_verification_failed');
    f.sha256 = received;
  }
  const handler = surface => async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const origin = surface === 'local' ? localOrigin : network.origin();
      requireValue(origin && req.headers.host === new URL(origin).host, 403, 'invalid_host');
      if (surface === 'network') {
        const remote = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
        requireValue(isPrivateAddress(remote) || remote.startsWith('127.'), 403, 'private_network_required');
      }
      if (req.headers.origin) requireValue(req.headers.origin === origin, 403, 'invalid_origin');
      requireValue(req.headers['sec-fetch-site'] !== 'cross-site', 403, 'invalid_origin');
      const url = new URL(req.url, origin), method = req.method;
      if (url.pathname.startsWith('/api/')) {
        if (method !== 'GET') requireValue(req.headers['x-hisend-client'] === '1', 403, 'client_header_required');
        if (url.pathname === '/api/session' && method === 'POST') {
          const body = await jsonBody(req);
          // Reuse an existing cookie session on reload; closing a tab doesn't accumulate devices.
          let s;
          try { s = authenticate(req, surface); } catch { /* new browser */ }
          if (!s) {
            requireValue(sessions.size < 32, 429, 'session_limit');
            const name = displayName(body.name || 'HiSend');
            if (surface === 'network') network.consume(body.invitation, req.socket.remoteAddress);
            const token = randomBytes(32).toString('hex');
            s = { id: randomUUID(), name, receiving: false, lastSeen: clock(), created: clock(), surface, approved: surface === 'local' };
            sessions.set(token, s);
            res.setHeader('Set-Cookie', `${surface === 'local' ? 'hisend' : '__Host-hisend'}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${surface === 'network' ? '; Secure' : ''}`);
          }
          return json(res, 200, state(s, surface));
        }
        const s = authenticate(req, surface);
        if (url.pathname === '/api/state' && method === 'GET') return json(res, 200, state(s, surface));
        requireValue(s.approved, 403, 'device_approval_required');
        if (url.pathname.startsWith('/api/network')) {
          requireValue(surface === 'local', 403, 'local_control_only');
          if (url.pathname === '/api/network/start' && method === 'POST') {
            const body = await jsonBody(req); await network.start(body.address); return json(res, 200, state(s, surface));
          }
          if (url.pathname === '/api/network/stop' && method === 'POST') {
            await network.stop(); return json(res, 200, state(s, surface));
          }
          if (url.pathname === '/api/network/invite' && method === 'POST') {
            network.invite(); return json(res, 200, state(s, surface));
          }
          if (url.pathname === '/api/network/certificate' && method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="HiSend-local-ca.crt"' });
            res.end(network.certificate()); return;
          }
          const deviceAction = /^\/api\/network\/devices\/([a-f0-9-]+)\/(approve|revoke)$/.exec(url.pathname);
          if (deviceAction && method === 'POST') {
            const peer = [...sessions.values()].find(entry => entry.id === deviceAction[1] && entry.surface === 'network');
            requireValue(peer, 404, 'device_not_found');
            if (deviceAction[2] === 'approve') {
              requireValue(clock() - peer.created <= 2 * 60000, 404, 'device_not_found');
              requireValue(!peer.approved, 409, 'invalid_state'); peer.approved = true;
            }
            else await revokeDevice(peer.id);
            return json(res, 200, state(s, surface));
          }
          throw new AppError(404, 'not_found');
        }
        if (url.pathname === '/api/device' && method === 'PATCH') {
          const body = await jsonBody(req);
          if (body.name !== undefined) s.name = displayName(body.name);
          if (body.receiving !== undefined) { requireValue(typeof body.receiving === 'boolean', 400, 'invalid_value'); s.receiving = body.receiving; }
          return json(res, 200, state(s, surface));
        }
        if (url.pathname === '/api/transfers' && method === 'POST') {
          const body = await jsonBody(req);
          const receiver = [...sessions.values()].find(peer => peer.id === body.receiver && peer.id !== s.id && peer.approved && peer.receiving && online(peer));
          requireValue(receiver, 409, 'receiver_unavailable');
          requireValue(visible(s).filter(t => !TERMINAL.has(t.status)).length < 5, 429, 'transfer_limit');
          requireValue(visible(receiver).filter(t => !TERMINAL.has(t.status)).length < 5 && transfers.size < 200, 429, 'transfer_limit');
          const manifest = manifestFiles(body.files);
          const available = await statfsAvailable(runDir);
          // Disk probing yields to other requests. Recheck limits immediately before committing the offer.
          const participants = [...sessions.values()];
          requireValue(participants.includes(s) && participants.includes(receiver) && receiver.approved && receiver.receiving && online(receiver), 409, 'receiver_unavailable');
          requireValue(visible(s).filter(t => !TERMINAL.has(t.status)).length < 5, 429, 'transfer_limit');
          requireValue(visible(receiver).filter(t => !TERMINAL.has(t.status)).length < 5 && transfers.size < 200, 429, 'transfer_limit');
          const reserved = [...transfers.values()].filter(t => !TERMINAL.has(t.status)).reduce((n, t) => n + t.total, 0);
          requireValue(manifest.total + reserved + 64 * 1024 * 1024 < available, 507, 'not_enough_space');
          const t = { ...manifest, id: randomUUID(), sender: s.id, receiver: receiver.id, senderName: s.name, receiverName: receiver.name,
            status: 'pending', created: clock(), updated: clock(), revision: 0 };
          t.files.forEach(f => { f.hash = createHash('sha256'); f.busy = false; });
          transfers.set(t.id, t);
          return json(res, 201, publicTransfer(t));
        }
        const action = /^\/api\/transfers\/([a-f0-9-]+)\/(accept|decline|cancel|pause|resume)$/.exec(url.pathname);
        if (action && method === 'POST') {
          const t = member(action[1], s), verb = action[2];
          requireValue(!TERMINAL.has(t.status), 409, 'transfer_finished');
          requireValue(!t.actionBusy, 409, 'invalid_state');
          if (verb === 'accept' || verb === 'decline') {
            requireValue(s.id === t.receiver, 403, 'receiver_only');
            requireValue(t.status === 'pending', 409, 'invalid_state');
            if (verb === 'accept') {
              t.actionBusy = true;
              try {
                await mkdir(path.join(runDir, t.id), { mode: 0o700, recursive: true });
                for (const f of t.files) if (f.size === 0) await finishFile(t, f);
                t.status = t.total === 0 ? 'completed' : 'uploading';
              } finally { t.actionBusy = false; }
            } else t.status = 'declined';
          } else if (verb === 'cancel') {
            t.status = 'cancelled'; await discard(t);
          } else {
            requireValue(s.id === t.sender, 403, 'sender_only');
            requireValue(verb === 'pause' ? t.status === 'uploading' : t.status === 'paused', 409, 'invalid_state');
            t.status = verb === 'pause' ? 'paused' : 'uploading';
          }
          t.updated = clock();
          t.revision++;
          return json(res, 200, publicTransfer(t));
        }
        const fileRoute = /^\/api\/transfers\/([a-f0-9-]+)\/files\/(\d+)$/.exec(url.pathname);
        if (fileRoute) {
          const t = member(fileRoute[1], s), f = t.files.find(file => file.id === fileRoute[2]);
          requireValue(f, 404, 'file_not_found');
          const location = path.join(runDir, t.id, f.id);
          if (method === 'PUT') {
            requireValue(s.id === t.sender, 403, 'sender_only');
            requireValue(t.status === 'uploading', 409, 'not_accepted');
            requireValue(!f.busy && !f.sha256, 409, 'file_busy');
            requireValue(req.headers['x-offset'] === String(f.offset), 409, 'offset_mismatch');
            const expected = req.headers['x-chunk-sha256'];
            requireValue(/^[a-f0-9]{64}$/.test(expected || ''), 400, 'invalid_digest');
            f.busy = true;
            try {
              const bytes = await readBody(req, Math.min(CHUNK, f.size - f.offset));
              requireValue(bytes.length > 0 && bytes.length === Math.min(CHUNK, f.size - f.offset), 400, 'invalid_chunk_size');
              requireValue(createHash('sha256').update(bytes).digest('hex') === expected, 422, 'chunk_mismatch');
              requireValue(!TERMINAL.has(t.status), 409, 'transfer_finished');
              const handle = await open(location, f.offset === 0 ? 'w' : 'r+', 0o600);
              try {
                let written = 0;
                while (written < bytes.length) {
                  const result = await handle.write(bytes, written, bytes.length - written, f.offset + written);
                  requireValue(result.bytesWritten > 0, 500, 'disk_write_failed');
                  written += result.bytesWritten;
                }
              } finally { await handle.close(); }
              const previousHash = f.hash.copy(), previousOffset = f.offset;
              f.hash.update(bytes); f.offset += bytes.length;
              try { if (f.offset === f.size) await finishFile(t, f); }
              catch (error) { f.hash = previousHash; f.offset = previousOffset; throw error; }
              t.updated = clock(); t.revision++;
              if (!TERMINAL.has(t.status) && t.files.every(file => file.sha256)) t.status = 'completed';
              return json(res, 200, publicTransfer(t));
            } finally { f.busy = false; if (TERMINAL.has(t.status) && t.status !== 'completed') await discard(t); }
          }
          if (method === 'GET') {
            requireValue(s.id === t.receiver, 403, 'receiver_only');
            requireValue(t.status === 'completed' && f.sha256, 409, 'not_complete');
            const fallback = f.name.replace(/[^a-zA-Z0-9._-]/g, '_');
            res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': f.size,
              'Content-Disposition': `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16))}`,
              'X-File-SHA256': f.sha256 });
            await pipeline(createReadStream(location), res);
            return;
          }
        }
        throw new AppError(404, 'not_found');
      }
      requireValue(method === 'GET' || method === 'HEAD', 405, 'method_not_allowed');
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      requireValue(ASSETS.has(name), 404, 'not_found');
      const location = path.join(WEB, name), info = await stat(location);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(name)] || 'application/octet-stream', 'Content-Length': info.size });
      if (method === 'HEAD') return res.end();
      await pipeline(createReadStream(location), res);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      json(res, error.status || 500, { error: error.code && error instanceof AppError ? error.code : 'internal_error' });
    }
  };
  const server = http.createServer(handler('local'));
  const network = createNetwork({ ...networkOptions, dataDir, clock, handler: handler('network'), stopped: async () => {
    for (const peer of [...sessions.values()]) if (peer.surface === 'network') await revokeDevice(peer.id);
  } });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.on('clientError', (_error, socket) => socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'));
  const expiry = setInterval(() => {
    for (const t of transfers.values()) if (!TERMINAL.has(t.status) && clock() - t.updated > 15 * 60 * 1000) {
      t.status = 'expired'; t.revision++; void discard(t).catch(() => {});
    }
    for (const [token, s] of sessions) if (clock() - s.lastSeen > 12 * 60 * 60 * 1000 || (!s.approved && clock() - s.created > 2 * 60000)) sessions.delete(token);
  }, 30_000);
  expiry.unref();
  return {
    server,
    async listen(port = 0) {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
      localOrigin = `http://127.0.0.1:${server.address().port}`;
      return localOrigin;
    },
    async close() {
      clearInterval(expiry);
      await network.close();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await rm(runDir, { recursive: true, force: true });
    },
  };
}

async function statfsAvailable(location) {
  const { statfs } = await import('node:fs/promises');
  const info = await statfs(location);
  return info.bavail * info.bsize;
}
