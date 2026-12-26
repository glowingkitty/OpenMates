// vitest.config.ts — Unit tests only (NOT Playwright E2E specs).
// Auto-discovered by the daily test runner (run-tests.sh).
// Playwright specs (*.spec.ts) are handled separately by run_playwright().
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // The package exports its entry to Svelte builds only; tests that replace it need it to resolve.
    alias: [
      { find: /^@repo\/ui$/, replacement: fileURLToPath(new URL('../../packages/ui/index.ts', import.meta.url)) },
      // The same short name as in svelte.config.js.
      { find: /^@openmates\/ui(?=\/)/, replacement: fileURLToPath(new URL('../../packages/ui', import.meta.url)) },
    ],
  },
  test: {
    include: ['src/**/*.test.{js,ts}'],
    exclude: ['tests/**', 'node_modules/**', 'src/**/*.spec.ts'],
  },
});
