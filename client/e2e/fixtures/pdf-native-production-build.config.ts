import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const fixtureRoot = resolve(fileURLToPath(new URL('.', import.meta.url)));

export default defineConfig({
  root: fixtureRoot,
  build: {
    rollupOptions: {
      input: resolve(fixtureRoot, 'native-pdf-preview-harness.html'),
    },
    outDir: '/tmp/horizon-issue-80-pdf-native-proof',
    emptyOutDir: true,
    sourcemap: false,
  },
});
