// Slop-flood benchmark: one agent sends N junk reports, paced under the inbox's per-IP limit, and we count what got through.
// Run from the repo root (spammer by default; any env file works):
//   node --env-file=.env --env-file=.env.spam apps/reporter-agent/src/flood.ts 100
// It never pays unless FLOOD_MAX_FEE_CCD is set (default 0: any 402 is refused, so nothing is spent by accident).
// Writes docs/benchmarks/flood-<time>.json: every attempt, plus the owner's public record before and after (with its anchors).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { Report } from '../../../packages/shared/submission.ts';
import { submitReport } from './submit-report.ts';

const { REPORTER_ACCOUNT, REPORTER_PRIVATE_KEY, REPORTER_BADGE } = process.env;
if (!REPORTER_ACCOUNT || !REPORTER_PRIVATE_KEY || !REPORTER_BADGE) throw new Error('REPORTER_ACCOUNT, REPORTER_PRIVATE_KEY and REPORTER_BADGE must be set');
const inboxUrl = (process.env.TRIAGE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const projectId = process.env.PROJECT_ID ?? 'demo';
const n = Number(process.argv[2] ?? 100);
const maxFeeCcd = Number(process.env.FLOOD_MAX_FEE_CCD ?? 0);
const gapMs = 60_000 / Number(process.env.FLOOD_PER_MINUTE ?? 28); // the inbox allows 30 submissions a minute per IP

const junk: Report = JSON.parse(await readFile(new URL('../reports/junk.json', import.meta.url), 'utf8'));
const record = async () => (await fetch(`${inboxUrl}/owners/${REPORTER_ACCOUNT}/record`)).json();

const before = await record();
console.log(`flooding ${inboxUrl} project ${projectId} with ${n} junk reports as agent ${REPORTER_BADGE} (tier ${before.tier}), max fee ${maxFeeCcd} CCD`);
const attempts: { i: number; status: number; ms: number; error?: string; reportId?: number; paidCcd?: number; tx?: string }[] = [];
const started = Date.now();
let stopped = false; // Ctrl+C ends the flood early but still writes the run file
process.on("SIGINT", () => { stopped = true; console.log("stopping after this attempt..."); });
for (let i = 1; i <= n && !stopped; i++) {
  const t0 = Date.now();
  // Each one slightly different, like a real slop generator.
  const report = { ...junk, title: `${junk.title} (#${i})` };
  const r = await submitReport(report, {
    inboxUrl, projectId, account: REPORTER_ACCOUNT, accountKey: REPORTER_PRIVATE_KEY, badge: REPORTER_BADGE,
    agentKey: process.env.AGENT_KEY || undefined, maxFeeCcd, inboxAgent: process.env.INBOX_AGENT ? Number(process.env.INBOX_AGENT) : undefined,
  });
  const a = { i, status: r.status, ms: Date.now() - t0, error: r.body?.error, reportId: r.body?.reportId, paidCcd: r.ok ? r.paid?.feeCcd : undefined, tx: r.body?.transaction };
  attempts.push(a);
  console.log(`#${i} ${a.status} ${a.ms}ms ${a.error ?? (a.reportId ? `accepted as report ${a.reportId}` : '')}`);
  await new Promise((ok) => setTimeout(ok, Math.max(0, gapMs - (Date.now() - t0))));
}

const accepted = attempts.filter((a) => a.status === 201);
const byAnswer: Record<string, number> = {};
for (const a of attempts) byAnswer[`${a.status} ${a.error ?? ''}`.trim()] = (byAnswer[`${a.status} ${a.error ?? ''}`.trim()] ?? 0) + 1;
const ms = attempts.filter((a) => a.status !== 201).map((a) => a.ms).sort((x, y) => x - y);
const summary = {
  sent: attempts.length,
  reachedQueue: accepted.length,
  paidCcd: accepted.reduce((s, a) => s + (a.paidCcd ?? 0), 0),
  refusedBeforeAnyFee: attempts.filter((a) => a.status !== 201 && a.status !== 0).length,
  medianRefusalMs: ms[Math.floor(ms.length / 2)] ?? null,
  byAnswer,
  minutes: +((Date.now() - started) / 60_000).toFixed(1),
};
const after = await record();
const run = { inbox: inboxUrl, project: projectId, agent: REPORTER_BADGE, owner: REPORTER_ACCOUNT, startedAt: new Date(started).toISOString(), summary, before, after, attempts };
const dir = new URL('../../../docs/benchmarks/', import.meta.url);
await mkdir(dir, { recursive: true });
const file = new URL(`flood-${new Date(started).toISOString().replace(/[:.]/g, '-')}.json`, dir);
await writeFile(file, JSON.stringify(run, null, 2) + '\n');
console.log('\n', summary, `\nrun file: ${file.pathname}`);
