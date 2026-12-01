// Parses every ```mermaid block in src/content with the same Mermaid version the
// site ships, and fails if any diagram has a syntax error.
// Runs on `npm run lint` and before every `npm run build` (so Vercel fails too).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { JSDOM } from 'jsdom';

const ROOT = new URL('..', import.meta.url).pathname;
const CONTENT = join(ROOT, 'src/content');

// Mermaid needs a DOM even to parse (it sanitises labels with DOMPurify).
const { window } = new JSDOM('<!doctype html><html><body></body></html>');
for (const key of ['window', 'document', 'DOMParser', 'Element', 'HTMLElement', 'Node', 'navigator']) {
  if (!(key in globalThis)) Object.defineProperty(globalThis, key, { value: key === 'window' ? window : window[key], configurable: true });
}
const { default: mermaid } = await import('mermaid');
mermaid.initialize({ startOnLoad: false });

const walk = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : /\.mdx?$/.test(f) ? [p] : [];
});

let blocks = 0;
const failures = [];
for (const file of walk(CONTENT)) {
  const lines = readFileSync(file, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*```mermaid\s*$/.test(lines[i])) continue;
    const start = i + 1;
    const body = [];
    for (i = start; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) body.push(lines[i]);
    if (i >= lines.length) {
      failures.push(`${relative(ROOT, file)}:${start}  unclosed \`\`\`mermaid fence`);
      break;
    }
    blocks++;
    try {
      await mermaid.parse(body.join('\n'));
    } catch (err) {
      const msg = String(err?.message ?? err).split('\n').slice(0, 4).join('\n    ');
      failures.push(`${relative(ROOT, file)}:${start}  mermaid syntax error\n    ${msg}`);
    }
  }
}

if (failures.length) {
  console.error(`✖ ${failures.length} broken mermaid diagram(s):\n\n${failures.join('\n\n')}\n`);
  process.exit(1);
}
console.log(`✔ mermaid: ${blocks} diagram(s) parsed cleanly`);
