import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: '*.spec.ts',
  use: {
    baseURL: 'http://127.0.0.1:5188',
    channel: process.env.BROWSER_CHANNEL,
  },
  webServer: {
    command: 'npm start',
    url: 'http://127.0.0.1:5188/api/health',
    env: { PORT: '5188', DB_PATH: ':memory:', SEED_DEBATES: '1' },
  },
});
