import type { ReporterDescription } from '@playwright/test';
import path from 'node:path';
import { env } from './env';

/** Reporters shared by playwright.config.ts and playwright.bdd.config.ts (stream + html + json + summary). */
export const reportDir = path.resolve(__dirname, '..', env.reportDir);

export const reporters: ReporterDescription[] = [
  // When the control plane drives the run, the NDJSON stream reporter owns stdout exclusively
  // (it re-emits plain worker output as `log` events), so terminal reporters are left out.
  env.stream ? ['./utils/reporters/stream-reporter.ts'] : ['list'],
  ['html', { outputFolder: path.join(reportDir, 'html'), open: 'never' }],
  ['json', { outputFile: path.join(reportDir, 'results.json') }],
  ['./utils/reporters/summary-reporter.ts', { outputFile: path.join(reportDir, 'summary.json') }],
];
// CI: inline PR annotations, plus blob output per shard so `merge-reports` can build one HTML report.
if (process.env.GITHUB_ACTIONS === 'true') reporters.push(['github']);
if (process.env.TF_BLOB === '1') {
  reporters.push(['blob', { outputDir: path.join(reportDir, 'blob'), fileName: `report-${process.env.TF_BLOB_NAME ?? 'local'}.zip` }]);
}

