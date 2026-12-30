export class AppError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
export function requireValue(value, status, code) {
  if (!value) throw new AppError(status, code);
}
// These are display names, never filesystem paths. Reject ambiguous control characters.
export function displayName(value, maximum = 80) {
  requireValue(typeof value === 'string', 400, 'invalid_name');
  const result = value.trim();
  requireValue(result.length > 0 && result.length <= maximum && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(result), 400, 'invalid_name');
  return result;
}
export function manifestFiles(files) {
  requireValue(Array.isArray(files) && files.length > 0 && files.length <= 500, 400, 'invalid_files');
  let total = 0;
  const paths = new Set();
  const result = files.map((file, index) => {
    const name = displayName(file.name, 240);
    requireValue(!/[\\/:]/.test(name) && name !== '.' && name !== '..', 400, 'invalid_name');
    const relativePath = file.relativePath || name;
    requireValue(typeof relativePath === 'string' && relativePath.length <= 2000, 400, 'invalid_path');
    requireValue(!relativePath.includes('\\') && !relativePath.includes(':') && !relativePath.startsWith('/'), 400, 'invalid_path');
    const parts = relativePath.split('/');
    requireValue(parts.every(part => part !== '.' && part !== '..' && displayName(part, 240) === part), 400, 'invalid_path');
    requireValue(parts.at(-1) === name && !paths.has(relativePath), 400, 'duplicate_path');
    requireValue(Number.isSafeInteger(file.size) && file.size >= 0, 400, 'invalid_size');
    total += file.size;
    requireValue(Number.isSafeInteger(total), 400, 'invalid_size');
    paths.add(relativePath);
    return { id: String(index), name, relativePath, size: file.size, offset: 0, sha256: null };
  });
  return { files: result, total };
}
