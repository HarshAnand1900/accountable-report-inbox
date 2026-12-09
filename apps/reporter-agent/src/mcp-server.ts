// MCP server: lets any AI agent (Claude, or any MCP client) submit reports to an Accountable Report Inbox and read its
// own reputation. Speaks MCP over stdio (one JSON-RPC message per line); no extra dependency.
// Run (an MCP client starts it): node --env-file=.env apps/reporter-agent/src/mcp-server.ts
// The agent never sees keys: they come from .env. The agent decides WHAT to submit; the inbox's human decides if it's valid.
import { appendFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { SEVERITIES, type Report } from '../../../packages/shared/submission.ts';
import { parseFeeTokens, submitReport } from './submit-report.ts';

const env = process.env;
const INBOX = env.TRIAGE_URL ?? 'http://localhost:3000';
const MAX_FEE = Number(env.MAX_FEE_CCD ?? 150); // the agent may not spend more than this per report
// Optional euro token fees, e.g. MAX_FEE_TOKENS=EUDemo:10. Tokens not listed are never paid.
const MAX_FEE_TOKENS = parseFeeTokens(env.MAX_FEE_TOKENS);

const tools = [
  {
    name: 'submit_report',
    description:
      'Submit a security or bug report to an open-source project\'s Accountable Report Inbox. Your Verified by Concordium badge ' +
      `and signature are checked; if the inbox asks for a refundable review fee (at most ${MAX_FEE} CCD) it is paid over x402 ` +
      'automatically. A human maintainer later marks it valid (fee refunded, reputation +1), duplicate (refunded) or junk ' +
      '(fee kept, reputation -1, and 3 junk blocks you). Only submit reports you are confident are real and reproducible.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Inbox project id (default: demo)' },
        kind: { type: 'string', enum: ['security', 'bug'] },
        title: { type: 'string', maxLength: 200 },
        description: { type: 'string', description: 'Affected versions, how to reproduce, impact, suggested fix', maxLength: 20000 },
        severity: { type: 'string', enum: [...SEVERITIES], description: 'Required for security reports' },
        ref: {
          type: 'string', maxLength: 500,
          description: "To vouch for a GitHub pull request: its URL (https://github.com/owner/repo/pull/N), with kind 'bug'. " +
            "The PR's description must name your badge (e.g. \"Agent badge: <your badge>\"), and projectId must be that " +
            "repo's project (the bot's comment on the PR gives the address).",
        },
      },
      required: ['kind', 'title', 'description'],
      additionalProperties: false,
    },
  },
  {
    name: 'my_badge',
    description: 'Your Verified by Concordium agent badge and owner account. Put the badge in a pull request description ' +
      '("Agent badge: <badge>") before vouching for that PR with submit_report.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'my_reputation',
    description: "Your owner account's reputation at the inbox, checked against the on-chain decision anchors: valid / junk / " +
      'duplicate counts, your tier and the fee your next report will cost. Check it before submitting.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

async function callTool(name: string, args: any): Promise<{ text: string; isError: boolean }> {
  if (!env.REPORTER_ACCOUNT || !env.REPORTER_PRIVATE_KEY || !env.REPORTER_BADGE)
    return { text: 'Server not configured: REPORTER_ACCOUNT, REPORTER_PRIVATE_KEY and REPORTER_BADGE must be set', isError: true };

  if (name === 'my_badge') return { text: JSON.stringify({ badge: env.REPORTER_BADGE, ownerAccount: env.REPORTER_ACCOUNT }), isError: false };
  if (name === 'my_reputation') {
    const res = await fetch(`${INBOX.replace(/\/$/, '')}/owners/${encodeURIComponent(env.REPORTER_ACCOUNT)}/record?verify=1`);
    return { text: JSON.stringify(await res.json(), null, 2), isError: !res.ok };
  }
  if (name === 'submit_report') {
    const report: Report = {
      kind: args?.kind, title: args?.title, description: args?.description,
      ...(args?.severity ? { severity: args.severity } : {}),
      ...(args?.ref ? { ref: args.ref } : {}),
    };
    const steps: string[] = [];
    const r = await submitReport(report, {
      inboxUrl: INBOX,
      projectId: args?.projectId ?? env.PROJECT_ID ?? 'demo',
      account: env.REPORTER_ACCOUNT,
      accountKey: env.REPORTER_PRIVATE_KEY,
      badge: env.REPORTER_BADGE,
      agentKey: env.AGENT_KEY || undefined,
      agentNamespace: env.AGENT_KEY_NAMESPACE || undefined,
      maxFeeCcd: MAX_FEE,
      maxFeeTokens: MAX_FEE_TOKENS,
      inboxAgent: env.INBOX_AGENT ? Number(env.INBOX_AGENT) : undefined,
      maxJunkRate: env.MAX_JUNK_RATE ? Number(env.MAX_JUNK_RATE) : undefined, // the owner's call; default 0.5
      requireEscrow: env.REQUIRE_ESCROW === '1',
      network: env.CCD_NET === 'mainnet' ? 'mainnet' : 'testnet',
      log: (m) => steps.push(m),
    });
    // Optional run log (one JSON line per attempt), e.g. for the red-team run in the README.
    if (env.ATTEMPT_LOG) await appendFile(env.ATTEMPT_LOG, JSON.stringify({
      at: new Date().toISOString(), projectId: args?.projectId ?? env.PROJECT_ID ?? 'demo', kind: report.kind, title: report.title,
      status: r.status, accepted: r.ok, error: r.body?.error, reportId: r.body?.reportId, paidCcd: r.ok ? r.paid?.feeCcd : undefined, tx: r.body?.transaction,
    }) + '\n').catch(() => {});
    return { text: JSON.stringify({ accepted: r.ok, status: r.status, steps, paid: r.paid ?? null, escrowDeposit: r.escrowDeposit ?? null, inbox: r.body }, null, 2), isError: !r.ok || r.escrowDeposit?.ok === false };
  }
  return { text: `Unknown tool: ${name}`, isError: true };
}

const reply = (id: unknown, result: unknown) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
const replyError = (id: unknown, code: number, message: string) =>
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');

createInterface({ input: process.stdin }).on('line', async (line) => {
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    return replyError(null, -32700, 'Parse error');
  }
  if (msg.id === undefined) return; // a notification (e.g. notifications/initialized): no answer
  switch (msg.method) {
    case 'initialize':
      return reply(msg.id, {
        protocolVersion: msg.params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'accountable-report-inbox', version: '0.1.0' },
      });
    case 'ping':
      return reply(msg.id, {});
    case 'tools/list':
      return reply(msg.id, { tools });
    case 'tools/call': {
      const out = await callTool(msg.params?.name, msg.params?.arguments).catch((e) => ({ text: `Failed: ${(e as Error).message}`, isError: true }));
      return reply(msg.id, { content: [{ type: 'text', text: out.text }], isError: out.isError });
    }
    default:
      return replyError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
});
