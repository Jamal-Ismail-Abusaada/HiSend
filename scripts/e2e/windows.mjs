// Drives the real Windows program (through its own WebView2) against a real second device.
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const [exe, peer, shots] = process.argv.slice(2).map((p) => resolve(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => createHash('sha256').update(b).digest('hex');
let count = 0;
const ok = (what, good) => { console.log(`${good ? 'PASS' : 'FAIL'} ${what}`); if (!good) process.exit(1); count++; };
mkdirSync(shots, { recursive: true });

const start = () => spawn(exe, { stdio: 'inherit' });
const app = start();
app.on('exit', (code) => console.log(`INFO the program left with code ${code}`));
let target;
const probes = new Map();
const deadline = Date.now() + 60_000;
while (!target && Date.now() < deadline) {
  for (const host of ['127.0.0.1', '[::1]']) {
    try {
      const response = await fetch(`http://${host}:9333/json/list`, { signal: AbortSignal.timeout(1000) });
      const list = await response.json();
      probes.set(host, { status: response.status, types: Array.isArray(list) ? list.map((x) => x.type) : [] });
      target = Array.isArray(list) && list.find((x) => x.type === 'page' && x.webSocketDebuggerUrl);
      if (target) break;
    } catch (error) { probes.set(host, { error: error.cause?.code || error.name }); }
  }
  if (!target) await sleep(500);
}
if (!target) {
  console.log('INFO WebView2 debugging probes', Object.fromEntries(probes));
  execFileSync('powershell', ['-NoProfile', '-Command', `Get-NetTCPConnection -LocalPort 9333 -ErrorAction SilentlyContinue | Select-Object LocalAddress,State; Get-CimInstance Win32_Process -Filter "name='msedgewebview2.exe'" | ForEach-Object { [regex]::Matches($_.CommandLine, '--remote-debugging[^ ]*') | ForEach-Object Value }`], { stdio: 'inherit' });
  // The page cannot be asked, so photograph the whole screen.
  const file = join(shots, 'desktop.png');
  execFileSync('powershell', ['-c', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save('${file}'); Get-Process hisend,msedgewebview2 -ErrorAction SilentlyContinue | Format-Table Id,ProcessName,MainWindowTitle`], { stdio: 'inherit' });
}
ok('the real app exposes its test-only UI control endpoint', target);
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let id = 0; const waiting = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { waiting.get(d.id)?.(d.result); waiting.delete(d.id); } };
const cdp = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const js = async (expression) => {
  const reply = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (reply.exceptionDetails) throw new Error(`${expression}: ${reply.exceptionDetails.exception?.description}`);
  return reply.result?.value;
};
const until = async (what, expression, seconds = 40) => { for (let i = 0; i < seconds * 4; i++) { if (await js(expression)) return; await sleep(250); } console.log(await js('document.body.innerText')); await shot('missing'); ok(what, false); };
const shot = async (name) => writeFileSync(join(shots, `${name}.png`), Buffer.from((await cdp('Page.captureScreenshot')).data, 'base64'));
const click = (action) => js(`document.querySelector('[data-act="${action}"]').click()`);

await until('page', `typeof state === 'object' && state.version > 0 && !!document.querySelector('[data-value=settings]')`);
await js(`document.querySelector('[data-act=go][data-value=settings]').click()`);
await js(`document.querySelector('[data-act=lang][data-value=ar]').click()`);
await js(`document.querySelector('[data-act=go][data-value=home]').click()`);
await until('home', `state.me.receiving && document.body.innerText.includes('اسحب الملفات إلى هنا')`);
ok('it starts in Arabic and receiving is on', await js(`document.documentElement.dir === 'rtl'`)); await shot('1-home');

const second = start();
ok('a second copy leaves at once', (await new Promise((r) => { second.on('exit', r); setTimeout(() => r('still running'), 8000); })) === 0);

mkdirSync('e2e/out/رحلة', { recursive: true });
const big = randomBytes(60_000_000);
writeFileSync('e2e/out/big.bin', big); writeFileSync('e2e/out/رحلة/صورة.jpg', big.subarray(0, 5000)); utimesSync('e2e/out/big.bin', 1.6e9, 1.6e9);
const run = (...args) => { const p = spawn(peer, args); let text = ''; p.stdout.on('data', (d) => { text += d; }); return new Promise((r) => p.on('exit', (code) => { console.log(text.trim()); r(code); })); };
const inbox = join(homedir(), 'Downloads', 'HiSend');
let sending = run('send', '127.0.0.1:47655', 'e2e/out/big.bin', 'e2e/out/رحلة');
await until('request', `document.querySelector('[data-act=yes]') && state.transfers[0].status === 'request'`); await shot('2-request');
ok('nothing is saved before consent', !existsSync(join(inbox, 'big.bin')));
await click('yes');
ok('the sender saw success', (await sending) === 0);
await until('done', `document.body.innerText.includes('استلمت كل شيء كاملًا')`); await shot('3-received');
ok('60 MB arrived byte for byte', sha(readFileSync(join(inbox, 'big.bin'))) === sha(big));
ok('a folder with an Arabic name arrived', sha(readFileSync(join(inbox, 'رحلة', 'صورة.jpg'))) === sha(big.subarray(0, 5000)));
ok('the date was kept', Math.round(statSync(join(inbox, 'big.bin')).mtimeMs) === 1.6e12);
ok('Windows knows it came from another device', readFileSync(join(inbox, 'big.bin:Zone.Identifier'), 'utf8').includes('ZoneId=3'));

await click('dismiss');
const receiving = run('receive', resolve('e2e/in'), '7000'); await sleep(1000);
await js(`load('dropped', { paths: [${JSON.stringify(resolve('e2e/out/big.bin'))}] })`);
await until('devices', `document.querySelector('[data-act=help]')`); await shot('4-devices'); await click('help');
await js(`{ const a = document.getElementById('address'); a.value = '127.0.0.1:7000'; a.dispatchEvent(new Event('input', { bubbles: true })); }`);
await click('address');
await until('compare', `state.transfers[0]?.status === 'compare' && document.querySelector('.code')`); await shot('5-compare'); await click('yes');
ok('the receiver saw success', (await receiving) === 0);
await until('sent', `document.body.innerText.includes('وصل كل شيء كاملًا')`); await shot('6-sent');
ok('60 MB left byte for byte', sha(readFileSync('e2e/in/big.bin')) === sha(big));
console.log('INFO memory MB', execFileSync('powershell', ['-c', `[math]::Round((Get-Process -Id ${app.pid}).WorkingSet64/1MB)`]).toString().trim());
console.log(`${count} checks passed`);
app.kill(); process.exit(0);
