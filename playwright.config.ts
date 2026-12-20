import { defineConfig, devices } from '@playwright/test'

const PORT = 4173

// Smoke tests run against the production build (`npm run build` first), served
// by `vite preview` under the same /koshalaya/ base path as GitHub Pages.
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}/koshalaya/`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npx vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/koshalaya/`,
    reuseExistingServer: !process.env.CI,
  },
})
