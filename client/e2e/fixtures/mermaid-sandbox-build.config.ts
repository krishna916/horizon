import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { mermaidSandboxPlugin } from '../../vite.mermaid-sandbox';

const fixtureDirectory = dirname(fileURLToPath(import.meta.url));
const fixtureRoot = resolve(fixtureDirectory, 'production');
const projectRoot = resolve(fixtureDirectory, '../..');

export default defineConfig({
  root: fixtureRoot,
  plugins: [react(), tailwindcss(), mermaidSandboxPlugin()],
  resolve: {
    alias: { '@': resolve(projectRoot, 'src') },
  },
  build: {
    rollupOptions: {
      input: {
        runtime: resolve(fixtureRoot, 'index.html'),
        component: resolve(fixtureRoot, 'component.html'),
        integratedPreview: resolve(fixtureRoot, 'integrated-preview.html'),
      },
    },
    outDir: '/tmp/horizon-issue-80-mermaid-sandbox-proof',
    emptyOutDir: true,
    sourcemap: false,
  },
});
