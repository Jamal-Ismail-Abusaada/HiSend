import { mkdir, writeFile } from 'node:fs/promises';
const dir = new URL('../output/playwright/fixtures/', import.meta.url);
await mkdir(dir, { recursive: true });
const bytes = Buffer.alloc(2 * 1024 * 1024 + 123);
for (let index = 0; index < bytes.length; index++) bytes[index] = index % 251;
// Synthetic binary payload; not a real HEIC image. Tests transport and Unicode naming only.
await writeFile(new URL('صورة أصلية.heic', dir), bytes);
console.log('Prepared synthetic transport fixture for browser QA.');
