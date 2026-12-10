import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { BASE_URL } from './environment.mjs';
if (process.env.JM_ACCEPTANCE_RUN !== '1') throw new Error('Запускайте через npm run test:e2e.');
const root = relative => fileURLToPath(new URL(relative, import.meta.url));
export default defineConfig({
  testDir: root('./specs/'), outputDir: root('../test-results/'),
  fullyParallel: false, workers: 1, retries: 0, forbidOnly: true,
  timeout: 30_000, globalTimeout: 300_000,
  reporter: [['list'], ['html', { outputFolder: root('../playwright-report/'), open: 'never' }], ['json', { outputFile: root('../test-results/acceptance.json') }]],
  use: { baseURL: BASE_URL, trace: 'retain-on-failure', screenshot: 'only-on-failure', video: 'retain-on-failure', serviceWorkers: 'block' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
