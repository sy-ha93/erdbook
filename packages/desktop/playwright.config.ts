import { defineConfig } from '@playwright/test';

/** Starts the built program itself, so it needs no server: `pnpm build` first. */
export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  reporter: [['list']],
  timeout: 60_000,
  forbidOnly: !!process.env.CI,
});
