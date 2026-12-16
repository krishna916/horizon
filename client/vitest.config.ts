import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

// Cap test workers so full runs don't overload the dev machine; override with VITEST_MAX_WORKERS.
const maxWorkers = Number(process.env.VITEST_MAX_WORKERS) || 2;

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      globals: true,
      minWorkers: 1,
      maxWorkers,
      environment: 'jsdom',
      setupFiles: './src/setupTests.ts',
      include: ['src/**/*.{test,spec}.{ts,tsx}'],
      coverage: {
        provider: 'v8',
        reportsDirectory: './coverage',
        reporter: ['text-summary', 'lcov', 'html'],
        include: ['src/**/*.{ts,tsx}'],
        exclude: [
          '**/*.test.ts',
          '**/*.test.tsx',
          '**/*.spec.ts',
          '**/*.spec.tsx',
          'src/setupTests.ts',
          'src/routeTree.gen.ts',
          '**/*.d.ts',
        ],
      },
    },
  })
);
