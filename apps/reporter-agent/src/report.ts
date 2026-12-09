// Reporter agent (terminal): submit one report with the client SDK.
// Run from the repo root:
//   node --env-file=.env apps/reporter-agent/src/report.ts [report.json]
//   node --env-file=.env --env-file=.env.spam apps/reporter-agent/src/report.ts apps/reporter-agent/reports/junk.json
//   node --env-file=.env --env-file=.env.eur apps/reporter-agent/src/report.ts   (EU reporter, pays in EUDemo)
//   node --env-file=.env apps/reporter-agent/src/report.ts results.sarif   (a scanner's SARIF output: one report for its
//     findings at or above MIN_SEVERITY, default high; none left = nothing sent, nothing paid). DRY_RUN=1 prints, never pays.
import { readFile } from 'node:fs/promises';
import type { Report } from '../../../packages/shared/submission.ts';
import { sarifToReport } from './sarif.ts';
import { parseFeeTokens, submitReport } from './submit-report.ts';

const input = JSON.parse(await readFile(process.argv[2] ?? new URL('../reports/security.json', import.meta.url), 'utf8'));
const report: Report | null = Array.isArray(input?.runs)
  ? sarifToReport(input, { minSeverity: (process.env.MIN_SEVERITY || undefined) as never, ref: process.env.REPORT_REF || undefined, source: process.env.SCAN_SOURCE || undefined })
  : input;
if (!report) { console.log('no findings at or above the minimum severity: nothing sent, nothing paid'); process.exit(0); }
if (process.env.DRY_RUN === '1') { console.log(JSON.stringify(report, null, 2)); process.exit(0); }

const { REPORTER_ACCOUNT, REPORTER_PRIVATE_KEY, REPORTER_BADGE } = process.env;
if (!REPORTER_ACCOUNT || !REPORTER_PRIVATE_KEY || !REPORTER_BADGE) {
  console.error('REPORTER_ACCOUNT, REPORTER_PRIVATE_KEY and REPORTER_BADGE must be set (environment or .env). Nothing was sent or paid.');
  process.exit(1);
}
console.log(`submitting "${report.title}" as agent ${REPORTER_BADGE}`);

const result = await submitReport(report, {
  inboxUrl: process.env.TRIAGE_URL ?? 'http://localhost:3000',
  projectId: process.env.PROJECT_ID ?? 'demo',
  account: REPORTER_ACCOUNT,
  accountKey: REPORTER_PRIVATE_KEY,
  badge: REPORTER_BADGE,
  agentKey: process.env.AGENT_KEY || undefined,
  agentNamespace: process.env.AGENT_KEY_NAMESPACE || undefined,
  maxFeeCcd: process.env.MAX_FEE_CCD ? Number(process.env.MAX_FEE_CCD) : undefined,
  maxFeeTokens: parseFeeTokens(process.env.MAX_FEE_TOKENS),
  inboxAgent: process.env.INBOX_AGENT ? Number(process.env.INBOX_AGENT) : undefined,
  requireEscrow: process.env.REQUIRE_ESCROW === '1',
  network: process.env.CCD_NET === 'mainnet' ? 'mainnet' : 'testnet',
  log: console.log,
});
console.log('status:', result.status, result.body);
// REQUIRE_ESCROW: accepted, but the contract doesn't hold the fee as promised → fail the run so a human looks.
if (result.escrowDeposit) console.log('escrow deposit:', result.escrowDeposit);
process.exit(result.ok && result.escrowDeposit?.ok !== false ? 0 : 1);
