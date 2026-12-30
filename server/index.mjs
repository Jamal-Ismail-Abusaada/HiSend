import path from 'node:path';
import { createApp } from './app.mjs';

const app = await createApp({ dataDir: path.resolve('.hisend'), networkOptions: { port: Number(process.env.LAN_PORT || 5331) } });
let origin;
try { origin = await app.listen(Number(process.env.PORT || 5330)); }
catch (error) {
  await app.close();
  console.error(error.code === 'EADDRINUSE'
    ? 'HiSend could not start: this port is already in use. Open the running instance or choose another PORT.'
    : `HiSend could not start: ${error.message}`);
  process.exit(1);
}
console.log(`HiSend: ${origin}`);
console.log('Experimental version. Use "Link a phone" for HTTPS connections or a private browser window for a local test.');
console.log('LAN is off until enabled from "Link a phone". LAN uses HTTPS and requires a trusted local certificate.');
console.log('Files are temporary and removed on a clean shutdown.');
let closing = false;
async function stop() { if (closing) return; closing = true; await app.close(); process.exit(0); }
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
