// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

import tailwindcss from '@tailwindcss/vite';

// https://astro.build/config
export default defineConfig({
  // canonical origin: agarwalvivek.com redirects here
  site: 'https://www.agarwalvivek.com',
  trailingSlash: 'ignore',
  integrations: [sitemap()],
  markdown: {
    // mermaid blocks are rendered client-side in BlogPost.astro
    syntaxHighlight: { type: 'shiki', excludeLangs: ['mermaid'] },
  },
  vite: {
    plugins: [tailwindcss()],
    // Pre-bundle mermaid up front. Otherwise Vite discovers its lazily loaded
    // diagram chunks (sequence, state, …) mid-session, re-optimizes, and serves
    // them as "504 Outdated Optimize Dep" — which Mermaid shows as a syntax error.
    optimizeDeps: { include: ['mermaid'] },
  }
});
