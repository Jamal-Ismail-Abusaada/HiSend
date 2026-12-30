import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, chmod, access } from 'node:fs/promises';
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { isIP } from 'node:net';
import path from 'node:path';
import { AppError, requireValue } from './validation.mjs';

const run = promisify(execFile);
async function exists(file) { try { await access(file); return true; } catch { return false; } }
async function openssl(args) {
  const candidates = [process.env.OPENSSL_BIN, 'openssl', 'C:/Program Files/Git/usr/bin/openssl.exe', 'C:/Program Files/Git/mingw64/bin/openssl.exe'].filter(Boolean);
  for (const executable of candidates) {
    try { await run(executable, args, { windowsHide: true, timeout: 15000, maxBuffer: 64 * 1024 }); return; }
    catch (error) { if (error.code !== 'ENOENT') throw new AppError(503, 'certificate_generation_failed'); }
  }
  throw new AppError(503, 'openssl_required');
}

// Private keys never leave the local data directory. This does not modify any trust store.
export async function prepareCertificates(directory, addresses) {
  requireValue(path.isAbsolute(directory) && addresses.length > 0 && addresses.every(ip => isIP(ip) === 4), 500, 'invalid_certificate_configuration');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const caKey = path.join(directory, 'ca.key'), caFile = path.join(directory, 'ca.crt');
  const key = path.join(directory, 'server.key'), csr = path.join(directory, 'server.csr'), cert = path.join(directory, 'server.crt');
  const extensions = path.join(directory, 'server.ext');
  const hasCa = await exists(caFile), hasKey = await exists(caKey);
  requireValue(hasCa === hasKey, 503, 'certificate_invalid');
  if (!hasCa) {
    // OpenSSL's established X.509 implementation; no custom cryptographic protocol.
    await openssl(['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-keyout', caKey, '-out', caFile, '-days', '365', '-subj', '/CN=HiSend Local Development CA',
      '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0', '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
    await chmod(caKey, 0o600);
  }
  const ca = await readFile(caFile);
  let authority;
  try {
    authority = new X509Certificate(ca);
    requireValue(authority.ca && Date.parse(authority.validFrom) <= Date.now() && authority.verify(authority.publicKey) &&
      authority.checkPrivateKey(createPrivateKey(await readFile(caKey))), 503, 'certificate_invalid');
  } catch { throw new AppError(503, 'certificate_invalid'); }
  requireValue(Date.parse(authority.validTo) > Date.now() + 31 * 86400000, 503, 'certificate_expired');
  // Reuse a valid leaf on the same interface. Trust and identity do not change on every restart.
  if (await exists(cert) && await exists(key)) {
    try {
      const pem = await readFile(cert), privatePem = await readFile(key), leaf = new X509Certificate(pem);
      if (Date.parse(leaf.validFrom) <= Date.now() && Date.parse(leaf.validTo) > Date.now() + 86400000 &&
          leaf.verify(authority.publicKey) && leaf.checkPrivateKey(createPrivateKey(privatePem)) && addresses.every(ip => leaf.checkIP(ip))) {
        return { key: privatePem, cert: pem, ca, fingerprint: authority.fingerprint256 };
      }
    } catch { /* Reissue only the leaf; keep the user's existing CA and trust installation. */ }
  }
  await writeFile(extensions, [
    'basicConstraints=critical,CA:FALSE', 'keyUsage=critical,digitalSignature', 'extendedKeyUsage=serverAuth',
    `subjectAltName=${[...new Set(addresses)].map(ip => `IP:${ip}`).join(',')}`,
  ].join('\n'), { mode: 0o600 });
  await openssl(['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', key, '-out', csr, '-subj', '/CN=HiSend Local Server']);
  await chmod(key, 0o600);
  await openssl(['x509', '-req', '-in', csr, '-CA', caFile, '-CAkey', caKey, '-CAcreateserial', '-out', cert, '-days', '30', '-sha256', '-extfile', extensions]);
  return { key: await readFile(key), cert: await readFile(cert), ca, fingerprint: authority.fingerprint256 };
}
