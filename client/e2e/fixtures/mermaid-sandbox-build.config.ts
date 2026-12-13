import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { mermaidSandboxPlugin } from '../../vite.mermaid-sandbox';

const fixtureRoot = resolve(dirname(fileURLToPath(import.meta.url)), 'production');

export default defineConfig({
  root: fixtureRoot,
  plugins: [mermaidSandboxPlugin()],
  build: {
    outDir: '/tmp/horizon-issue-80-mermaid-sandbox-proof',
    emptyOutDir: true,
    sourcemap: false,
  },
});
