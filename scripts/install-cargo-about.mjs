// Download the pinned upstream release and verify its published SHA-256 before use.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const version = '0.9.3';
if (process.arch !== 'x64' || !['win32', 'linux'].includes(process.platform)) throw new Error('License tooling supports x64 Windows/Linux runners.');
const target = process.platform === 'win32' ? 'x86_64-pc-windows-msvc' : 'x86_64-unknown-linux-musl';
const dir = join(process.env.RUNNER_TEMP || tmpdir(), `hisend-cargo-about-${version}-${target}`);
const archive = `cargo-about-${version}-${target}.tar.gz`;
const exe = join(dir, `cargo-about-${version}-${target}`, process.platform === 'win32' ? 'cargo-about.exe' : 'cargo-about');
mkdirSync(dir, { recursive: true });
if (!existsSync(exe)) {
  execFileSync('gh', ['release', 'download', version, '--repo', 'EmbarkStudios/cargo-about', '--pattern', archive, '--pattern', `${archive}.sha256`, '--dir', dir, '--clobber'], { stdio: 'inherit' });
  const expected = readFileSync(join(dir, `${archive}.sha256`), 'utf8').trim().split(/\s+/)[0];
  const actual = createHash('sha256').update(readFileSync(join(dir, archive))).digest('hex');
  if (!/^[a-f0-9]{64}$/.test(expected) || actual !== expected) throw new Error('cargo-about checksum mismatch');
  // A Windows drive prefix is a remote-host separator to GNU tar in Git Bash.
  // A relative archive path works with both GNU tar and Windows' BSD tar.
  execFileSync('tar', ['-xzf', archive], { cwd: dir });
}
if (!existsSync(exe)) throw new Error('The cargo-about archive did not contain its expected executable');
process.stdout.write(exe);
