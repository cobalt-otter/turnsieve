import { defineConfig } from '@playwright/test'

const url = 'http://127.0.0.1:4187/turnsieve/'
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  use: { baseURL: url, viewport: { width: 1366, height: 900 }, browserName: 'chromium' },
  webServer: { command: 'npm run preview -- --port 4187 --strictPort', url, reuseExistingServer: false },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  timeout: 15000,
})
