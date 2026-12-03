// Reporter agent (terminal): submit one report with the client SDK.
// Run from the repo root:
//   node --env-file=.env apps/reporter-agent/src/report.ts [report.json]
//   node --env-file=.env --env-file=.env.spam apps/reporter-agent/src/report.ts apps/reporter-agent/reports/junk.json
//   node --env-file=.env --env-file=.env.eur apps/reporter-agent/src/report.ts   (EU reporter, pays in EUDemo)
import { readFile } from 'node:fs/promises';
import type { Report } from '../../../packages/shared/submission.ts';
import { parseFeeTokens, submitReport } from './submit-report.ts';

const { REPORTER_ACCOUNT, REPORTER_PRIVATE_KEY, REPORTER_BADGE } = process.env;
if (!REPORTER_ACCOUNT || !REPORTER_PRIVATE_KEY || !REPORTER_BADGE) throw new Error('REPORTER_ACCOUNT, REPORTER_PRIVATE_KEY and REPORTER_BADGE must be set in .env');

const report: Report = JSON.parse(await readFile(process.argv[2] ?? new URL('../reports/security.json', import.meta.url), 'utf8'));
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
  log: console.log,
});
console.log('status:', result.status, result.body);
process.exit(result.ok ? 0 : 1);
