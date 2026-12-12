import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { tradeGroups } from './fixtures/trade-definitions.mjs';
import { uiGroups,uiCaseNames } from './ui-matrix.mjs';
import { BASE_URL } from './environment.mjs';
if (process.env.JM_ACCEPTANCE_RUN !== '1') throw new Error('Запускайте через npm run test:e2e.');
const root = relative => fileURLToPath(new URL(relative, import.meta.url));
const group=process.env.JM_ACCEPTANCE_GROUP;
const groups=['smoke','customer-registration','customer-auth','customer-recovery','staff-auth','staff-auth-staff','staff-invitation','rate-limit','mail',...tradeGroups,...uiGroups];
if(!groups.includes(group))throw new Error('QA group missing');
const smoke=group==='smoke';
const uiCase=process.env.JM_ACCEPTANCE_UI_CASE;
if(uiCase&&!uiCaseNames[group]?.includes(uiCase))throw new Error('QA UI case missing');
const reportDirectory=process.env.JM_ACCEPTANCE_REPORT_DIR;
if(!reportDirectory)throw new Error('QA report directory missing');
export default defineConfig({
  testDir: root('./specs/'), outputDir: root('../test-results/'+group+'/'),
  testMatch: smoke ? ['smoke.spec.mjs','fixtures.spec.mjs'] : group==='mail'?'mail-outbox.spec.mjs':group==='staff-auth-staff'?'staff-auth.spec.mjs':group+'.spec.mjs',
  ...(uiCase&&{grep:new RegExp('UI:'+uiCase+'$')}),
  ...(process.env.JM_ACCEPTANCE_TRADE_CASE&&{grep:new RegExp(`TRADE:${process.env.JM_ACCEPTANCE_TRADE_CASE} `)}),
  fullyParallel: false, workers: 1, retries: 0, forbidOnly: true,
  timeout: smoke?120_000:180_000, globalTimeout: 900_000,
  reporter: [[root('./reporters/safe-reporter.mjs'),{directory:reportDirectory,group:process.env.JM_ACCEPTANCE_REPORT_GROUP||group}]],
  use: { baseURL: BASE_URL, trace: 'off', screenshot: 'off', video: 'off', serviceWorkers: 'block' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
