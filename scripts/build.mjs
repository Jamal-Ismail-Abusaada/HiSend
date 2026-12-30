import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
const tokens = JSON.parse(await readFile(new URL('../design/tokens.v1.json', import.meta.url)));
const css = Object.entries(tokens.color).map(([theme, values]) =>
  `:root[data-theme="${theme}"] {\n${Object.entries(values).map(([key, value]) => `  --${key}: ${value};`).join('\n')}\n  color-scheme: ${theme};\n}`,
).join('\n');
await writeFile(new URL('../app/tokens.css', import.meta.url), `/* Generated from design/tokens.v1.json. */\n${css}\n`);
await mkdir(new URL('../dist', import.meta.url), { recursive: true });
for (const name of ['index.html', 'app.js', 'connection.js', 'transport.js', 'i18n.js', 'styles.css', 'tokens.css', 'logo.svg'])
  await copyFile(new URL(`../app/${name}`, import.meta.url), new URL(`../dist/${name}`, import.meta.url));
console.log('Built dependency-free UI in dist/. Transport requires the local server; this is not a native installer.');
