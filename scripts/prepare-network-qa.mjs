// Isolated browser QA trust, never loaded by the app or installed in the OS trust store.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { X509Certificate, createHash } from 'node:crypto';
const certificate = new X509Certificate(await readFile(new URL('../.hisend/certificates/server.crt', import.meta.url)));
const pin = createHash('sha256').update(certificate.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
await mkdir(new URL('../output/playwright/', import.meta.url), { recursive: true });
const config = {
  browser: { browserName: 'chromium', isolated: true,
    // Trust only this local server key for browser interaction tests. Independent HTTPS tests validate the CA chain.
    launchOptions: { channel: 'chrome', args: [`--ignore-certificate-errors-spki-list=${pin}`] },
    contextOptions: { viewport: { width: 1440, height: 1000 } },
  },
};
await writeFile(new URL('../output/playwright/network-cli.json', import.meta.url), JSON.stringify(config, null, 2));
console.log('Prepared isolated browser configuration pinned to the current local server certificate. No OS trust changes.');
