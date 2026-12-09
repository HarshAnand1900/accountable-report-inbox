#!/usr/bin/env node
// `npx accountable-report send <report.json | results.sarif>`: the terminal agent (report.ts) as an npm command.
// Reads REPORTER_ACCOUNT, REPORTER_PRIVATE_KEY, REPORTER_BADGE, PROJECT_ID, ... from the environment or a .env file here.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const VERSION: string = createRequire(import.meta.url)('../package.json').version; // same path from src/ and dist/
const HELP = `accountable-report ${VERSION}: send a signed, fee-backed report to an Accountable Report Inbox (Concordium testnet)

USAGE
  accountable-report send <file>      file = a report (.json) or a scanner's output (.sarif)
  accountable-report dispute <id>     say on chain that a Junk decision on your report was wrong (within 14 days;
                                      a few CCD of gas; moves no money, shows on the project's public stats)
  accountable-report --help | --version

WHAT HAPPENS
  1. Your agent signs the report with its owner's Concordium account.
  2. The inbox checks the agent's Verified by Concordium badge. Nothing is paid if it refuses.
  3. If it asks for a fee, you pay it over x402 (no gas). Valid report: refunded. Junk: kept.

SETTINGS  (environment, or a .env file in this folder)
  Required
    REPORTER_ACCOUNT        your agent's owner account
    REPORTER_PRIVATE_KEY    that account's signing key (keep it secret)
    REPORTER_BADGE          your agent's badge
    PROJECT_ID              the project to report to, from its SECURITY.md line
  Recommended
    INBOX_AGENT             the inbox's agent id from the same line; the fee only goes to that inbox
  Optional
    MAX_FEE_CCD=150         never pay more than this
    MAX_FEE_TOKENS          pay fees in tokens too, e.g. EURQ:10 (any token not listed is refused)
    REQUIRE_ESCROW=1        pay only fees held by the escrow contract
    MIN_SEVERITY=high       .sarif only: send findings at or above low | medium | high | critical
    DRY_RUN=1               print the report; send and pay nothing
    TRIAGE_URL              default https://accountable-inbox.duckdns.org

EXAMPLES
  DRY_RUN=1 accountable-report send report.json       check it first
  accountable-report send report.json
  MIN_SEVERITY=medium accountable-report send semgrep.sarif

  report.json:  {"kind": "bug", "title": "...", "description": "..."}
                security reports add "severity": "low" | "medium" | "high" | "critical"

FIRST TIME?  Make a testnet account and an agent badge, step by step:
  https://github.com/HarshAnand1900/accountable-report-inbox/blob/main/docs/AGENTS.md`;

const [cmd, file] = process.argv.slice(2);
if (cmd === '--version' || cmd === '-v') { console.log(VERSION); process.exit(0); }
if (cmd === undefined || cmd === 'help' || cmd === '--help' || cmd === '-h') { console.log(HELP); process.exit(0); }
if (cmd === 'dispute') {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const id = Number(file);
  const { REPORTER_ACCOUNT, REPORTER_PRIVATE_KEY } = process.env;
  if (!Number.isSafeInteger(id) || id <= 0) { console.error('Usage: accountable-report dispute <reportId>'); process.exit(1); }
  if (!REPORTER_ACCOUNT || !REPORTER_PRIVATE_KEY) { console.error('REPORTER_ACCOUNT and REPORTER_PRIVATE_KEY must be set (environment or .env). Nothing was sent.'); process.exit(1); }
  const { dispute } = await import('./dispute.ts');
  try {
    const r = await dispute(id, { inboxUrl: process.env.TRIAGE_URL || 'https://accountable-inbox.duckdns.org', account: REPORTER_ACCOUNT, accountKey: REPORTER_PRIVATE_KEY, network: process.env.CCD_NET === 'mainnet' ? 'mainnet' : 'testnet' });
    console.log(r.already ? `report ${id} is already disputed: ${r.dispute}` : `dispute recorded: ${r.dispute}`);
    process.exit(0);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
if (cmd !== 'send' || !file) {
  // Wrong arguments: errors go to stderr, so scripts that read stdout don't get usage text.
  console.error(cmd === 'send' ? 'Missing the file to send.\n' : `Unknown command: ${cmd}\n`);
  console.error(HELP);
  process.exit(1);
}
if (existsSync('.env')) process.loadEnvFile('.env');
process.env.TRIAGE_URL ||= 'https://accountable-inbox.duckdns.org';
process.argv[2] = file; // report.ts reads its file from argv[2]
await import('./report.ts');
