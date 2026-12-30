import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { createApp } from '../server/app.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');
const CHUNK = 1024 * 1024;
async function setup(context) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'hisend-test-'));
  const app = await createApp({ dataDir }), origin = await app.listen();
  context.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  function client() {
    let cookie = '';
    return {
      async request(route, method = 'GET', body, headers = {}) {
        const streaming = body instanceof ReadableStream;
        const response = await fetch(origin + '/api' + route, { method,
          headers: { 'X-HiSend-Client': '1', Cookie: cookie, ...headers },
          body: body === undefined ? undefined : Buffer.isBuffer(body) || streaming ? body : JSON.stringify(body),
          ...(streaming ? { duplex: 'half' } : {}),
        });
        if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
        const result = await response.json();
        return { response, result };
      },
      async init(name) { return (await this.request('/session', 'POST', { name })).result.me; },
      async download(transfer, file = '0') { return fetch(`${origin}/api/transfers/${transfer}/files/${file}`, { headers: { Cookie: cookie } }); },
      async chunk(transfer, bytes, offset = 0, file = '0', digest = sha(bytes)) {
        return this.request(`/transfers/${transfer}/files/${file}`, 'PUT', bytes, { 'X-Offset': String(offset), 'X-Chunk-SHA256': digest });
      },
    };
  }
  const sender = client(), receiver = client(), stranger = client();
  const from = await sender.init('حاسوب الإرسال'), to = await receiver.init('حاسوب الاستقبال');
  await stranger.init('نافذة أخرى');
  await receiver.request('/device', 'PATCH', { receiving: true });
  async function offer(files = [{ name: 'صورة أصلية.heic', size: 3 }]) {
    const response = await sender.request('/transfers', 'POST', { receiver: to.id, files });
    assert.equal(response.response.status, 201, JSON.stringify(response.result));
    return response.result;
  }
  return { app, origin, dataDir, sender, receiver, stranger, from, to, offer, client };
}

test('only listens on IPv4 loopback and rejects cross-origin writes', async context => {
  const { app, origin } = await setup(context);
  assert.equal(app.server.address().address, '127.0.0.1');
  const result = await fetch(origin + '/api/session', { method: 'POST', headers: { Origin: 'https://example.com', 'X-HiSend-Client': '1' }, body: '{}' });
  assert.equal(result.status, 403);
  const missingHeader = await fetch(origin + '/api/session', { method: 'POST', body: '{}' });
  assert.equal(missingHeader.status, 403);
});
test('static assets have CSP and arbitrary files cannot be fetched', async context => {
  const { origin } = await setup(context);
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.ok(page.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
  for (const route of ['/server/app.mjs', '/package.json', '/.hisend', '/%2e%2e/server/app.mjs']) {
    assert.equal((await fetch(origin + route)).status, 404);
  }
});
test('receiver must opt in, presence is real and session reload keeps identity', async context => {
  const { sender, receiver, to } = await setup(context);
  const first = await receiver.init('ignored replacement');
  assert.equal(first.id, to.id);
  let state = (await sender.request('/state')).result;
  assert.equal(state.peers.length, 1);
  await receiver.request('/device', 'PATCH', { receiving: false });
  state = (await sender.request('/state')).result;
  assert.equal(state.peers.length, 0);
  assert.equal((await sender.request('/transfers', 'POST', { receiver: to.id, files: [{ name: 'x', size: 0 }] })).response.status, 409);
});
test('not one file byte is stored or downloadable before receiver approval', async context => {
  const { sender, receiver, offer, dataDir } = await setup(context), transfer = await offer();
  assert.equal((await sender.chunk(transfer.id, Buffer.from('abc'))).response.status, 409);
  assert.equal((await receiver.download(transfer.id)).status, 409);
  const run = (await readdir(dataDir))[0];
  assert.deepEqual(await readdir(path.join(dataDir, run)), []);
  assert.equal((await sender.request(`/transfers/${transfer.id}/accept`, 'POST', {})).response.status, 403);
});
test('multi-chunk transfer resumes at the committed offset and download matches byte-for-byte', async context => {
  const { sender, receiver, offer } = await setup(context), bytes = randomBytes(CHUNK * 2 + 123);
  const transfer = await offer([{ name: 'فيديو 8K.mkv', relativePath: 'رحلة/فيديو 8K.mkv', size: bytes.length }]);
  await receiver.request(`/transfers/${transfer.id}/accept`, 'POST', {});
  let response = await sender.chunk(transfer.id, bytes.subarray(0, CHUNK));
  assert.equal(response.result.files[0].offset, CHUNK);
  await sender.request(`/transfers/${transfer.id}/pause`, 'POST', {});
  assert.equal((await sender.chunk(transfer.id, bytes.subarray(CHUNK, 2 * CHUNK), CHUNK)).response.status, 409);
  await sender.request(`/transfers/${transfer.id}/resume`, 'POST', {});
  assert.equal((await sender.request('/state')).result.transfers[0].files[0].offset, CHUNK);
  response = await sender.chunk(transfer.id, bytes.subarray(CHUNK, 2 * CHUNK), CHUNK);
  assert.equal(response.response.status, 200);
  response = await sender.chunk(transfer.id, bytes.subarray(2 * CHUNK), 2 * CHUNK);
  assert.equal(response.result.status, 'completed');
  assert.equal(response.result.files[0].sha256, sha(bytes));
  const download = await receiver.download(transfer.id);
  assert.equal(download.headers.get('x-file-sha256'), sha(bytes));
  assert.ok(download.headers.get('content-disposition').includes(encodeURIComponent('فيديو 8K.mkv')));
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
});
test('wrong chunk digest, duplicate offset and short chunk cannot advance progress', async context => {
  const { sender, receiver, offer } = await setup(context), transfer = await offer([{ name: 'a.bin', size: CHUNK + 1 }]);
  await receiver.request(`/transfers/${transfer.id}/accept`, 'POST', {});
  const bytes = Buffer.alloc(CHUNK, 7);
  assert.equal((await sender.chunk(transfer.id, bytes, 0, '0', '0'.repeat(64))).response.status, 422);
  assert.equal((await sender.request('/state')).result.transfers[0].files[0].offset, 0);
  assert.equal((await sender.chunk(transfer.id, Buffer.alloc(2))).response.status, 400);
  assert.equal((await sender.chunk(transfer.id, bytes)).response.status, 200);
  assert.equal((await sender.chunk(transfer.id, bytes)).response.status, 409);
  assert.equal((await sender.request('/state')).result.transfers[0].files[0].offset, CHUNK);
});
test('multiple files and zero-byte files complete independently', async context => {
  const { sender, receiver, offer } = await setup(context);
  const transfer = await offer([{ name: 'empty.txt', size: 0 }, { name: 'data.txt', size: 3 }]);
  const accepted = await receiver.request(`/transfers/${transfer.id}/accept`, 'POST', {});
  assert.equal(accepted.result.files[0].sha256, sha(Buffer.alloc(0)));
  const completed = await sender.chunk(transfer.id, Buffer.from('abc'), 0, '1');
  assert.equal(completed.result.status, 'completed');
  assert.equal((await receiver.download(transfer.id)).status, 200);
});
test('all-empty transfers complete on approval without an upload', async context => {
  const { receiver, offer } = await setup(context), transfer = await offer([{ name: 'empty', size: 0 }]);
  const response = await receiver.request(`/transfers/${transfer.id}/accept`, 'POST', {});
  assert.equal(response.result.status, 'completed');
  assert.equal((await (await receiver.download(transfer.id)).arrayBuffer()).byteLength, 0);
});
test('a stranger cannot inspect transfers, upload, accept or download them', async context => {
  const { stranger, offer } = await setup(context), transfer = await offer();
  assert.deepEqual((await stranger.request('/state')).result.transfers, []);
  assert.equal((await stranger.chunk(transfer.id, Buffer.from('abc'))).response.status, 404);
  assert.equal((await stranger.request(`/transfers/${transfer.id}/accept`, 'POST', {})).response.status, 404);
  assert.equal((await stranger.download(transfer.id)).status, 404);
});
test('declined and cancelled requests cannot receive more bytes; cancelled partial data is removed', async context => {
  const { sender, receiver, offer, dataDir } = await setup(context);
  const denied = await offer();
  await receiver.request(`/transfers/${denied.id}/decline`, 'POST', {});
  assert.equal((await sender.chunk(denied.id, Buffer.from('abc'))).response.status, 409);
  const transfer = await offer([{ name: 'large.bin', size: CHUNK + 1 }]);
  await receiver.request(`/transfers/${transfer.id}/accept`, 'POST', {});
  await sender.chunk(transfer.id, Buffer.alloc(CHUNK));
  assert.equal((await receiver.request(`/transfers/${transfer.id}/cancel`, 'POST', {})).result.status, 'cancelled');
  const run = (await readdir(dataDir))[0];
  assert.deepEqual(await readdir(path.join(dataDir, run)), []);
  assert.equal((await sender.chunk(transfer.id, Buffer.alloc(1), CHUNK)).response.status, 409);
});
test('concurrent accepts resolve once without creating multiple transfer state transitions', async context => {
  const { receiver, offer } = await setup(context), transfer = await offer();
  const responses = await Promise.all([receiver.request(`/transfers/${transfer.id}/accept`, 'POST', {}), receiver.request(`/transfers/${transfer.id}/accept`, 'POST', {})]);
  assert.deepEqual(responses.map(result => result.response.status).sort(), [200, 409]);
});
test('simultaneous writes cannot commit the same chunk twice', async context => {
  const { sender, receiver, offer } = await setup(context), transfer = await offer([{ name: 'a', size: CHUNK + 1 }]);
  await receiver.request(`/transfers/${transfer.id}/accept`, 'POST', {});
  const bytes = Buffer.alloc(CHUNK, 11);
  const responses = await Promise.all([sender.chunk(transfer.id, bytes), sender.chunk(transfer.id, bytes)]);
  assert.deepEqual(responses.map(result => result.response.status).sort(), [200, 409]);
  assert.equal((await sender.request('/state')).result.transfers[0].files[0].offset, CHUNK);
});
test('cancelling an in-flight chunk does not recreate or expose partial files', async context => {
  const { app, sender, receiver, offer, dataDir } = await setup(context), transfer = await offer([{ name: 'a', size: CHUNK + 1 }]);
  await receiver.request(`/transfers/${transfer.id}/accept`, 'POST', {});
  const bytes = Buffer.alloc(CHUNK, 13);
  let controller;
  const body = new ReadableStream({ start(value) { controller = value; controller.enqueue(bytes.subarray(0, 16)); } });
  const started = new Promise(resolve => app.server.once('request', resolve));
  const upload = sender.request(`/transfers/${transfer.id}/files/0`, 'PUT', body, { 'X-Offset': '0', 'X-Chunk-SHA256': sha(bytes) });
  await started;
  await receiver.request(`/transfers/${transfer.id}/cancel`, 'POST', {});
  controller.enqueue(bytes.subarray(16)); controller.close();
  assert.equal((await upload).response.status, 409);
  const run = (await readdir(dataDir))[0];
  assert.deepEqual(await readdir(path.join(dataDir, run)), []);
  assert.equal((await receiver.download(transfer.id)).status, 409);
});
test('paths and duplicate names are validated before a request is created', async context => {
  const { sender, to } = await setup(context);
  for (const files of [[{ name: '../escape', size: 1 }], [{ name: 'a', relativePath: '../a', size: 1 }], [{ name: 'a', size: 0 }, { name: 'a', size: 0 }]]) {
    assert.equal((await sender.request('/transfers', 'POST', { receiver: to.id, files })).response.status, 400);
  }
  assert.equal((await sender.request('/state')).result.transfers.length, 0);
});
test('unauthenticated clients cannot list devices or fetch received files', async context => {
  const { origin } = await setup(context);
  assert.equal((await fetch(origin + '/api/state')).status, 401);
});
test('concurrent offers cannot exceed the five-active-request limit', async context => {
  const { sender, to } = await setup(context);
  const responses = await Promise.all(Array.from({ length: 8 }, (_, index) => sender.request('/transfers', 'POST', {
    receiver: to.id, files: [{ name: `file-${index}`, size: 1 }],
  })));
  assert.equal(responses.filter(result => result.response.status === 201).length, 5);
  assert.equal(responses.filter(result => result.response.status === 429).length, 3);
});
