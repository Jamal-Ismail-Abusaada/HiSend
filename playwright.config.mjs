import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/ui',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list'], ['html', { outputFolder: 'output/ui-report', open: 'never' }]],
  outputDir: 'output/ui-results',
  use: {
    baseURL: 'http://127.0.0.1:5334', trace: 'retain-on-failure',
    // Use the installed Windows browser locally; CI installs pinned Chromium.
    channel: process.platform === 'win32' && !process.env.CI ? 'msedge' : undefined,
  },
  webServer: { command: 'node scripts/ui-test-server.mjs', url: 'http://127.0.0.1:5334', reuseExistingServer: false },
});
