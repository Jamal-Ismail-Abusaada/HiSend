// Serves the Windows frontend for browser regression tests. No transfer engine runs here.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
const root = new URL('../windows/ui/', import.meta.url);
const allowed = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/strings.js', ['strings.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/logo.svg', ['logo.svg', 'image/svg+xml']],
]);
createServer(async (req, res) => {
  const entry = allowed.get(req.url);
  if (!entry) { res.writeHead(404).end(); return; }
  try { res.writeHead(200, { 'Content-Type': `${entry[1]}; charset=utf-8` }).end(await readFile(new URL(entry[0], root))); }
  catch { res.writeHead(500).end(); }
}).listen(5334, '127.0.0.1');
