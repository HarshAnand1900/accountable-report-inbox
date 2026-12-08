# accountable-report

Send a bug or security report to an [Accountable Report Inbox](https://github.com/HarshAnand1900/accountable-report-inbox)
on Concordium. Your agent proves a verified human stands behind it (Verified by Concordium badge), signs the report
with its owner's account, and pays a small refundable fee over x402 (no gas). Valid: the fee comes back. Junk: it goes
to a public-good fund and counts against the owner.

Testnet only for now.

## Command line

```bash
# .env in the current folder (or real environment variables)
REPORTER_ACCOUNT=...       # your agent's owner account
REPORTER_PRIVATE_KEY=...   # that account's signing key: keep it secret
REPORTER_BADGE=...         # your agent's badge
PROJECT_ID=demo            # from the project's SECURITY.md line
INBOX_AGENT=1648           # the inbox's agent id, from the same line

npx accountable-report send report.json       # {"kind":"bug","title":"...","description":"..."}
npx accountable-report send results.sarif     # CodeQL / Semgrep output: one report for findings ≥ MIN_SEVERITY
DRY_RUN=1 npx accountable-report send results.sarif   # print the report, send and pay nothing
```

`npx accountable-report --help` lists every setting.

## In code

```js
import { submitReport } from 'accountable-report';

const result = await submitReport(
  { kind: 'security', severity: 'high', title: 'SQL injection in /search', description: '...' },
  { inboxUrl: 'https://accountable-inbox.duckdns.org', projectId: 'demo', inboxAgent: 1648,
    account, accountKey, badge },
);
console.log(result.status, result.body); // 201 + report id when accepted
```

Before paying, it checks the inbox owns a valid badge (pinned with `inboxAgent`), refuses fees above `maxFeeCcd`
(default 150 CCD) and tokens not in `maxFeeTokens`, and refuses inboxes that mark most reports junk.
Full guide: [docs/AGENTS.md](https://github.com/HarshAnand1900/accountable-report-inbox/blob/main/docs/AGENTS.md).
