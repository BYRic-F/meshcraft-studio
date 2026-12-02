import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    exclude: [
      ...configDefaults.exclude,
      'backups/**',
      'tests/eval/**',
      'tests/integration/api-bridge.test.ts',
      'tests/regression/thesis-bugs.test.ts',
      'tests/unit/qualifiers-and-filters.test.ts',
      'tests/functional/clinical-scenarios.test.ts',
      'tests/e2e/workflow.test.ts',
    ],
    fileParallelism: false,
    testTimeout: 35000,
    hookTimeout: 35000,
  },
});
