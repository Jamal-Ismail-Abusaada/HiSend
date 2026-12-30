import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { prepareCertificates } from './certificates.mjs';
import { AppError, requireValue } from './validation.mjs';

export function isPrivateAddress(address) {
  if (isIP(address) !== 4) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
export function localAddresses() {
  return Object.entries(os.networkInterfaces()).flatMap(([name, entries]) => entries
    .filter(entry => entry.family === 'IPv4' && !entry.internal && isPrivateAddress(entry.address))
    .map(entry => ({ name, address: entry.address })));
}

export function createNetwork({ dataDir, handler, stopped, clock = Date.now, addresses = localAddresses, credentials = prepareCertificates, port = 5331 }) {
  let server, origin, certificate, invitation, changing = false;
  const failureCounts = new Map();
  const status = () => ({
    enabled: Boolean(server?.listening), changing, origin: server?.listening ? origin : null,
    addresses: addresses(), fingerprint: certificate?.fingerprint || null,
    invitation: server?.listening && invitation && invitation.expires > clock() ? {
      url: `${origin}/#join=${invitation.token}`, expires: invitation.expires,
    } : null,
  });
  async function closeServer() {
    const previous = server;
    server = undefined; origin = undefined; invitation = undefined; failureCounts.clear();
    if (previous) {
      previous.closeAllConnections();
      await new Promise(resolve => previous.close(resolve));
    }
  }
  return {
    status,
    matches(req) { return Boolean(server?.listening && req.headers.host === new URL(origin).host); },
    origin() { return origin; },
    certificate() { requireValue(certificate, 409, 'network_disabled'); return certificate.ca; },
    async start(address) {
      requireValue(!changing, 409, 'network_busy');
      requireValue(!server?.listening, 409, 'network_already_enabled');
      requireValue(addresses().some(entry => entry.address === address), 400, 'invalid_network_address');
      changing = true;
      try {
        certificate = await credentials(path.join(dataDir, 'certificates'), [address]);
        const candidate = https.createServer({ key: certificate.key, cert: certificate.cert, minVersion: 'TLSv1.3' }, handler);
        candidate.requestTimeout = 30000; candidate.headersTimeout = 10000;
        candidate.maxConnections = 32;
        try {
          await new Promise((resolve, reject) => {
            candidate.once('error', reject);
            candidate.listen(port, address, resolve);
          });
        } catch {
          candidate.closeAllConnections(); candidate.close();
          throw new AppError(503, 'network_bind_failed');
        }
        server = candidate; origin = `https://${address}:${candidate.address().port}`;
        return status();
      } finally { changing = false; }
    },
    invite() {
      requireValue(server?.listening, 409, 'network_disabled');
      invitation = { token: randomBytes(32).toString('base64url'), expires: clock() + 5 * 60000 };
      return status();
    },
    consume(token, address) {
      // Fixed per-IP budget, including invalid requests. Entries are bounded and expire.
      for (const [ip, entry] of failureCounts) if (clock() - entry.since > 60000) failureCounts.delete(ip);
      requireValue(failureCounts.size < 128 || failureCounts.has(address), 429, 'join_rate_limit');
      const counter = failureCounts.get(address) || { since: clock(), count: 0 };
      counter.count++; failureCounts.set(address, counter);
      requireValue(counter.count <= 10, 429, 'join_rate_limit');
      requireValue(typeof token === 'string' && invitation && invitation.expires > clock() && token === invitation.token, 403, 'invitation_required');
      invitation = undefined; // One use, consumed synchronously before another request can join.
    },
    async stop() {
      requireValue(!changing, 409, 'network_busy'); changing = true;
      try { await stopped(); await closeServer(); } finally { changing = false; }
      return status();
    },
    async close() { await closeServer(); },
  };
}
