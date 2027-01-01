// Preserve original legal text as well as cargo-about's interpreted report.
// This also covers nonstandard license filenames that some scanners miss.
import { dirname, join, relative } from 'node:path';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export function preserveSourceNotices(metadata, destination) {
  const sections = ['HiSend — original notices shipped in resolved Rust crates\n'];
  const index = [];
  for (const pkg of metadata.packages.filter((p) => p.source?.startsWith('registry+')).sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`))) {
    const root = dirname(pkg.manifest_path);
    const paths = new Set();
    function scan(directory) {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) scan(path);
        else if (entry.isFile() && /^(?:licen[cs]e|notice|copying|copyright)(?:$|[._-])/i.test(entry.name)) paths.add(path);
      }
    }
    scan(root);
    if (pkg.license_file) {
      const path = join(root, pkg.license_file);
      if (!relative(root, path).startsWith('..') && existsSync(path)) paths.add(path);
    }
    const files = [];
    sections.push(`\n${'='.repeat(80)}\n${pkg.name} ${pkg.version}\nDeclared license: ${pkg.license || 'see packaged text'}\nRepository: ${pkg.repository || ''}\n`);
    for (const path of [...paths].sort()) {
      const bytes = readFileSync(path);
      const name = relative(root, path).replaceAll('\\', '/');
      sections.push(`\n--- ${name} ---\n${bytes.toString('utf8')}\n`);
      files.push({ path: name, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    if (!files.length) sections.push('No license text packaged in this crate; consult the companion cargo-about report.\n');
    index.push({ name: pkg.name, version: pkg.version, license: pkg.license, repository: pkg.repository, files });
  }
  if (!index.length) throw new Error('No registry dependencies found for notice preservation');
  writeFileSync(destination, sections.join(''));
  writeFileSync(destination.replace(/\.txt$/, '.json'), JSON.stringify(index, null, 2) + '\n');
  console.log(`Preserved original license/notice files from ${index.length} resolved Rust crates`);
}
