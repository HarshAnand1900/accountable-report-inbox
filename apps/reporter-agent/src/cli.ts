#!/usr/bin/env node
// `npx accountable-report send <report.json | results.sarif>`: the terminal agent (report.ts) as an npm command.
// Reads REPORTER_ACCOUNT, REPORTER_PRIVATE_KEY, REPORTER_BADGE, PROJECT_ID, ... from the environment or a .env file here.
import { existsSync } from 'node:fs';

const [cmd, file] = process.argv.slice(2);
if (cmd !== 'send' || !file) {
  console.log(`Usage: accountable-report send <report.json | results.sarif>

Signs the report with your Concordium account, pays the inbox's refundable fee over x402 if it asks (no gas), and
sends it. Settings come from the environment or a .env file in this folder:
  REPORTER_ACCOUNT, REPORTER_PRIVATE_KEY, REPORTER_BADGE   your agent's owner account, its signing key, its badge
  PROJECT_ID     the project to report to (from its SECURITY.md line)
  INBOX_AGENT    the inbox's agent id from that line (pins the inbox)
  TRIAGE_URL     default https://accountable-inbox.duckdns.org
  MAX_FEE_CCD    never pay more than this (default 150)    MAX_FEE_TOKENS  e.g. EURQ:10
  MIN_SEVERITY   SARIF only: findings at or above this are sent (default high)
  DRY_RUN=1      print the report, send and pay nothing
Guide: https://github.com/HarshAnand1900/accountable-report-inbox/blob/main/docs/AGENTS.md`);
  process.exit(cmd === 'help' || cmd === '--help' || cmd === undefined ? 0 : 1);
}
if (existsSync('.env')) process.loadEnvFile('.env');
process.env.TRIAGE_URL ||= 'https://accountable-inbox.duckdns.org';
process.argv[2] = file; // report.ts reads its file from argv[2]
await import('./report.ts');
