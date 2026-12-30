import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { mkdtemp, rm } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { isPrivateAddress } from '../server/network.mjs';
import { prepareCertificates } from '../server/certificates.mjs';

let certificateDirectory, credentials;
before(async () => {
  certificateDirectory = await mkdtemp(path.join(os.tmpdir(), 'hisend-test-ca-'));
  credentials = await prepareCertificates(certificateDirectory, ['127.0.0.1']);
});
after(async () => { if (certificateDirectory) await rm(certificateDirectory, { recursive: true, force: true }); });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function client(origin, trustedCa = credentials.ca) {
  let cookie = '';
  return {
    async request(route, method = 'GET', body, headers = {}) {
      const url = new URL(route, origin), data = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
      return new Promise((resolve, reject) => {
        const request = (url.protocol === 'https:' ? https : http).request(url, {
          method, agent: false, ...(url.protocol === 'https:' ? { ca: trustedCa } : {}),
          headers: { 'X-HiSend-Client': '1', Cookie: cookie, ...(data ? { 'Content-Length': data.length } : {}), ...headers },
        }, response => {
          if (response.headers['set-cookie']) cookie = response.headers['set-cookie'][0].split(';')[0];
          const chunks = [], protocol = response.socket.getProtocol?.();
          response.on('data', chunk => chunks.push(chunk));
          response.on('end', () => {
            const bytes = Buffer.concat(chunks);
            resolve({ status: response.statusCode, headers: response.headers, bytes, protocol,
              body: response.headers['content-type']?.includes('application/json') ? JSON.parse(bytes.toString()) : null });
          });
          response.on('error', reject);
        });
        request.on('error', reject); request.end(data);
      });
    },
    async init(name = 'هاتف الاختبار', invitation) { return this.request('/api/session', 'POST', { name, invitation }); },
    cookie() { return cookie; },
  };
}
async function setup(context, { port = 0 } = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'hisend-network-'));
  let now = Date.now();
  const app = await createApp({ dataDir, clock: () => now, networkOptions: {
    addresses: () => [{ name: 'Isolated test loopback', address: '127.0.0.1' }],
    credentials: async () => credentials, port,
  } });
  context.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const localOrigin = await app.listen(), owner = client(localOrigin);
  const initial = await owner.init('الحاسوب');
  async function start() {
    const response = await owner.request('/api/network/start', 'POST', { address: '127.0.0.1' });
    assert.equal(response.status, 200, JSON.stringify(response.body)); return response.body.network.origin;
  }
  async function invite() {
    const response = await owner.request('/api/network/invite', 'POST', {});
    assert.equal(response.status, 200);
    return new URL(response.body.network.invitation.url).hash.slice('#join='.length);
  }
  async function join(origin, approve = true) {
    const remote = client(origin), invitation = await invite();
    const result = await remote.init('هاتف الاختبار', invitation);
    assert.equal(result.status, 200);
    if (approve) assert.equal((await owner.request(`/api/network/devices/${result.body.me.id}/approve`, 'POST', {})).status, 200);
    return { remote, id: result.body.me.id, result };
  }
  return { app, owner, initial: initial.body, start, invite, join, advance(ms) { now += ms; } };
}

test('network mode is off by default and accepts only explicitly listed interfaces', async context => {
  const { owner, initial } = await setup(context);
  assert.equal(initial.network.enabled, false);
  assert.equal(initial.network.invitation, null);
  assert.equal((await owner.request('/api/network/start', 'POST', { address: '0.0.0.0' })).status, 400);
  assert.equal((await owner.request('/api/network/start', 'POST', { address: '8.8.8.8' })).status, 400);
  for (const address of ['10.0.0.1', '192.168.2.1', '172.16.0.1', '172.31.255.254']) assert.ok(isPrivateAddress(address));
  for (const address of ['127.0.0.1', '172.32.0.1', '169.254.2.1', '8.8.8.8', '192.168.1.999', '::1']) assert.equal(isPrivateAddress(address), false);
});
test('restarting on the same address reuses the valid certificate and private key', async () => {
  const reused = await prepareCertificates(certificateDirectory, ['127.0.0.1']);
  assert.deepEqual(reused.cert, credentials.cert); assert.deepEqual(reused.key, credentials.key);
  assert.equal(reused.fingerprint, credentials.fingerprint);
});
test('LAN endpoint uses a validated certificate and TLS 1.3; untrusted CA fails normally', async context => {
  const { start } = await setup(context), origin = await start();
  const result = await client(origin).request('/');
  assert.equal(result.status, 200);
  assert.equal(result.protocol, 'TLSv1.3');
  assert.ok(result.bytes.toString().includes('HiSend'));
  await assert.rejects(client(origin, null).request('/'));
});
test('the network endpoint rejects uninvited registration and origin/host mismatches', async context => {
  const { start } = await setup(context), remote = client(await start());
  assert.equal((await remote.init()).status, 403);
  assert.equal((await remote.init('هاتف', 'wrong')).status, 403);
  assert.equal((await remote.request('/', 'GET', undefined, { Host: '127.0.0.1:1' })).status, 403);
  assert.equal((await remote.request('/api/session', 'POST', { name: 'هاتف' }, { Origin: 'https://example.test' })).status, 403);
});
test('invites are single-use, expire, and rotating an invite invalidates the previous one', async context => {
  const { start, invite, advance } = await setup(context), origin = await start();
  const first = await invite(), second = await invite();
  assert.equal((await client(origin).init('هاتف', first)).status, 403);
  assert.equal((await client(origin).init('هاتف', second)).status, 200);
  assert.equal((await client(origin).init('هاتف آخر', second)).status, 403);
  const expired = await invite(); advance(5 * 60000 + 1);
  assert.equal((await client(origin).init('هاتف', expired)).status, 403);
});
test('pending devices see no peers or transfers and cannot enable receiving or send', async context => {
  const { owner, start, join } = await setup(context), origin = await start();
  const { remote, id, result } = await join(origin, false);
  assert.equal(result.body.me.approved, false);
  assert.deepEqual(result.body.peers, []); assert.deepEqual(result.body.transfers, []);
  assert.equal(result.body.network, undefined);
  assert.equal((await remote.request('/api/device', 'PATCH', { receiving: true })).status, 403);
  assert.equal((await remote.request('/api/transfers', 'POST', {})).status, 403);
  const state = (await owner.request('/api/state')).body;
  assert.equal(state.network.devices.find(device => device.id === id).approved, false);
  assert.equal((await remote.request(`/api/network/devices/${id}/approve`, 'POST', {})).status, 403);
});
test('approved devices use Secure HttpOnly cookies and cannot control the host or fetch private keys', async context => {
  const { owner, start, join } = await setup(context), origin = await start(), { remote, result } = await join(origin);
  assert.match(result.headers['set-cookie'][0], /^__Host-hisend=/);
  for (const flag of ['Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/']) assert.ok(result.headers['set-cookie'][0].includes(flag));
  assert.equal((await remote.request('/api/network/stop', 'POST', {})).status, 403);
  assert.equal((await remote.request('/api/network/certificate')).status, 403);
  for (const route of ['/.hisend/certificates/ca.key', '/ca.key', '/server/certificates.mjs']) assert.equal((await remote.request(route)).status, 404);
  const certificate = await owner.request('/api/network/certificate');
  assert.equal(certificate.status, 200); assert.deepEqual(certificate.bytes, credentials.ca);
  assert.equal((await remote.request('/api/state', 'GET', undefined, { Cookie: owner.cookie() })).status, 401);
});
test('encrypted transfers work both directions, require file approval, and preserve exact bytes', async context => {
  const { owner, initial, start, join } = await setup(context), origin = await start(), { remote, id } = await join(origin);
  await remote.request('/api/device', 'PATCH', { receiving: true });
  await owner.request('/api/device', 'PATCH', { receiving: true });
  for (const [sender, receiver, receiverId] of [[owner, remote, id], [remote, owner, initial.me.id]]) {
    let stage = 'offer';
    try {
    const bytes = randomBytes(1024 * 1024 + 17);
    const offer = await sender.request('/api/transfers', 'POST', { receiver: receiverId, files: [{ name: 'أصل 📄.bin', size: bytes.length }] });
    assert.equal(offer.status, 201);
    const fileRoute = `/api/transfers/${offer.body.id}/files/0`;
    const chunk = bytes.subarray(0, 1024 * 1024), headers = { 'X-Offset': '0', 'X-Chunk-SHA256': sha(chunk) };
    stage = 'upload before approval';
    // Send a small forbidden body; a server may close a large rejected upload early at the socket level.
    assert.equal((await sender.request(fileRoute, 'PUT', Buffer.from('not-approved'), headers)).status, 409);
    stage = 'approval';
    assert.equal((await receiver.request(`/api/transfers/${offer.body.id}/accept`, 'POST', {})).status, 200);
    stage = 'first chunk';
    assert.equal((await sender.request(fileRoute, 'PUT', chunk, headers)).status, 200);
    const tail = bytes.subarray(chunk.length);
    stage = 'last chunk';
    const complete = await sender.request(fileRoute, 'PUT', tail, { 'X-Offset': String(chunk.length), 'X-Chunk-SHA256': sha(tail) });
    assert.equal(complete.body.status, 'completed'); assert.equal(complete.body.files[0].sha256, sha(bytes));
    stage = 'download';
    const download = await receiver.request(fileRoute);
    assert.deepEqual(download.bytes, bytes);
    } catch (error) { error.message = `${sender === owner ? 'host to phone' : 'phone to host'}, ${stage}: ${error.message}`; throw error; }
  }
});
test('revoking a device cancels active transfers and invalidates its session', async context => {
  const { owner, start, join } = await setup(context), origin = await start(), { remote, id } = await join(origin);
  await remote.request('/api/device', 'PATCH', { receiving: true });
  const offer = await owner.request('/api/transfers', 'POST', { receiver: id, files: [{ name: 'a', size: 3 }] });
  await remote.request(`/api/transfers/${offer.body.id}/accept`, 'POST', {});
  const revoked = await owner.request(`/api/network/devices/${id}/revoke`, 'POST', {});
  assert.equal(revoked.status, 200); assert.equal(revoked.body.transfers[0].status, 'cancelled');
  assert.equal((await remote.request('/api/state')).status, 401);
  assert.equal((await owner.request('/api/state')).body.peers.length, 0);
});
test('stopping LAN closes its listener and keeps the loopback app working', async context => {
  const { owner, start, join } = await setup(context), origin = await start();
  await join(origin);
  const stopped = await owner.request('/api/network/stop', 'POST', {});
  assert.equal(stopped.status, 200); assert.equal(stopped.body.network.enabled, false);
  assert.equal(stopped.body.network.devices.length, 0); assert.equal(stopped.body.network.invitation, null);
  await assert.rejects(client(origin).request('/'));
  assert.equal((await owner.request('/api/state')).status, 200);
});
test('join registration is rate limited without disabling certificate validation', async context => {
  const { start, advance } = await setup(context), remote = client(await start());
  for (let attempt = 0; attempt < 10; attempt++) assert.equal((await remote.init()).status, 403);
  assert.equal((await remote.init()).status, 429);
  advance(60001);
  assert.equal((await remote.init()).status, 403);
});
test('pending device approval expires without depending on the cleanup timer', async context => {
  const { owner, start, join, advance } = await setup(context), { remote, id } = await join(await start(), false);
  advance(120001);
  assert.equal((await remote.request('/api/state')).status, 401);
  assert.equal((await owner.request(`/api/network/devices/${id}/approve`, 'POST', {})).status, 404);
});
test('an occupied HTTPS port produces a useful error without disrupting local control', async context => {
  const blocker = http.createServer();
  await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise(resolve => blocker.close(resolve)));
  const { owner } = await setup(context, { port: blocker.address().port });
  const failed = await owner.request('/api/network/start', 'POST', { address: '127.0.0.1' });
  assert.equal(failed.status, 503); assert.equal(failed.body.error, 'network_bind_failed');
  assert.equal((await owner.request('/api/state')).body.network.enabled, false);
});
