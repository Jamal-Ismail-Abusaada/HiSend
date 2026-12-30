// The UI depends on this adapter, not on the development HTTP protocol.
// A future Tauri adapter can implement the same contract over native IPC.
export class LocalTransport {
  async request(route, method = 'GET', body, headers = {}) {
    const response = await fetch(`/api${route}`, {
      method, credentials: 'same-origin', headers: { 'X-HiSend-Client': '1', ...headers },
      body: body === undefined ? undefined : (body instanceof Blob || body instanceof ArrayBuffer ? body : JSON.stringify(body)),
    });
    const result = await response.json();
    if (!response.ok) { const error = new Error(result.error); error.code = result.error; error.status = response.status; throw error; }
    return result;
  }
  connect(name, invitation) { return this.request('/session', 'POST', { name, invitation }); }
  state() { return this.request('/state'); }
  device(changes) { return this.request('/device', 'PATCH', changes); }
  offer(receiver, files) { return this.request('/transfers', 'POST', { receiver, files }); }
  action(id, action) { return this.request(`/transfers/${id}/${action}`, 'POST', {}); }
  network(action, body = {}) { return this.request(`/network/${action}`, 'POST', body); }
  deviceApproval(id, action) { return this.request(`/network/devices/${id}/${action}`, 'POST', {}); }
  async chunk(id, file, offset, bytes) {
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
    return this.request(`/transfers/${id}/files/${file}`, 'PUT', bytes, { 'X-Offset': String(offset), 'X-Chunk-SHA256': hex });
  }
  downloadUrl(id, file) { return `/api/transfers/${id}/files/${file}`; }
}
