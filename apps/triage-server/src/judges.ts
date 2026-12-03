// "Try both sides" for judges: one click makes our demo agent send a real, paid report to the `judge-demo` project
// through the public submit route (signature → badge → 402 → x402 payment), and the same judge then decides it as the
// maintainer through the real decision route (refund or junk transfer → on-chain anchor). Everything is a real testnet
// transaction. Guardrails: one run at a time (the demo account's nonce), a daily cap, one run per visitor every few
// minutes, and a judge can decide only the report their own click created (a secret one-time ticket).
import { randomBytes } from 'node:crypto';
import type express from 'express';
import type { Db } from './db.ts';
import type { CheckBadge } from './registry.ts';
import type { Report } from '../../../packages/shared/submission.ts';

type SubmitResult = { ok: boolean; status: number; body: any; paid?: { feeCcd: number; asset: string; payTo: string; inboxAgent: number | null } };

export interface JudgeDemoOptions {
  projectId: string;
  inboxUrl: string;        // this server, as the demo agent reaches it (e.g. http://127.0.0.1:3000)
  adminToken: string;      // the demo project's own maintainer token (random per start; only this module knows it)
  explorer: string;
  db: Db;
  checkBadge: CheckBadge;
  submit: (report: Report, log: (m: string) => void) => Promise<SubmitResult>; // the SDK's submitReport, as the demo agent
  runsPerDay?: number;
  perVisitorMs?: number;
  perVisitorPerDay?: number;
  runTimeoutMs?: number;
  now?: () => number;
}

export const DEMO_REPORT: Report = {
  kind: 'bug',
  title: 'paginate() skips the last item when the page size divides the total (prepared demo report)',
  description:
    'This is a prepared example sent by the inbox\'s demo agent for a judge\'s "Try both sides" run, not a real bug.\n\n' +
    'Steps: paginate(items(10), { size: 5 }) returns pages [0-4] and [5-8]; item 9 is missing.\nExpected: [0-4] and [5-9].',
};

const TICKET_MS = 2 * 60 * 60_000;

export function judgeDemo(app: express.Express, o: JudgeDemoOptions) {
  const now = o.now ?? Date.now;
  const runsPerDay = o.runsPerDay ?? 30;
  const perVisitorMs = o.perVisitorMs ?? 3 * 60_000;
  const perVisitorPerDay = o.perVisitorPerDay ?? 3;
  const runTimeoutMs = o.runTimeoutMs ?? 120_000;
  const txLink = (h: string | null) => (h ? `${o.explorer}/transaction/${h}` : null);
  // shortcut: in memory; a restart ends open tickets
  const tickets = new Map<string, { reportId: number; at: number; badge?: Promise<boolean | null> }>();
  const visitors = new Map<string, { last: number; day: string; n: number }>();
  let day = '';
  let runsToday = 0;
  let busy = false;

  const today = () => new Date(now()).toISOString().slice(0, 10);
  const left = () => (day === today() ? Math.max(0, runsPerDay - runsToday) : runsPerDay);
  const ticketOf = (t: unknown) => {
    const k = typeof t === 'string' ? tickets.get(t) : undefined;
    return k && now() - k.at < TICKET_MS ? k : undefined;
  };

  app.get('/judges/demo', (_req, res) => {
    res.json({ enabled: true, runsLeftToday: left(), project: o.projectId });
  });

  app.post('/judges/run', async (req, res) => {
    // A JSON body makes this a non-simple request, so another website can't fire runs from its visitors' browsers.
    if (!req.is('application/json')) return void res.status(415).json({ error: 'Send Content-Type: application/json' });
    const ip = req.ip ?? '';
    const v = visitors.get(ip);
    if (v && v.day === today() && v.n >= perVisitorPerDay) return void res.status(429).json({ error: `${perVisitorPerDay} runs per visitor a day; the links on this page show earlier real runs` });
    const wait = (v?.last ?? -Infinity) + perVisitorMs - now();
    if (wait > 0) return void res.status(429).json({ error: `One run every ${perVisitorMs / 60_000} minutes per visitor; try again in ${Math.ceil(wait / 1000)} s` });
    if (left() === 0) return void res.status(429).json({ error: 'Today\'s demo runs are used up; the links on this page show earlier real runs' });
    // One at a time: every run pays from the same demo account, and two payments at once would share its nonce.
    if (busy) return void res.status(429).json({ error: 'Another judge\'s run is in progress; try again in a minute' });
    busy = true;
    if (day !== today()) [day, runsToday] = [today(), 0];
    runsToday++;
    if (visitors.size > 10_000) visitors.clear();
    visitors.set(ip, { last: now(), day: today(), n: (v && v.day === today() ? v.n : 0) + 1 });
    const steps: string[] = [];
    try {
      // A payment that never answers must not hold the lock forever. After the timeout the next run may start; at worst
      // it clashes with a late payment from this one and fails, and nothing is paid twice for one report.
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('The run took too long; check the demo inbox later or try again')), runTimeoutMs)));
      const r = await Promise.race([o.submit(DEMO_REPORT, (m) => void steps.push(m)), timeout]).finally(() => clearTimeout(timer));
      if (!r.ok) {
        // Nothing was stored, and the SDK pays only right before a report is stored: give the visitor their run back.
        runsToday--;
        visitors.set(ip, { last: v?.last ?? -Infinity, day: today(), n: (visitors.get(ip)?.n ?? 1) - 1 });
        return void res.status(502).json({ error: r.body?.error ?? `The inbox answered ${r.status}`, steps });
      }
      const ticket = randomBytes(16).toString('hex');
      tickets.set(ticket, { reportId: r.body.reportId, at: now() });
      for (const [k, v] of tickets) if (now() - v.at >= TICKET_MS) tickets.delete(k);
      res.json({ ticket, reportId: r.body.reportId, steps, paid: r.paid, payment: r.body.explorer, how: r.body.how, runsLeftToday: left() });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message, steps });
    } finally {
      busy = false;
    }
  });

  // What the maintainer sees for this report: the same facts as the review screen's trust panel.
  app.get('/judges/report/:ticket', async (req, res) => {
    const t = ticketOf(req.params.ticket);
    const r = t && o.db.report(t.reportId);
    if (!r) return void res.status(404).json({ error: 'Unknown or expired ticket; start a new run' });
    // One registry call per ticket: a looping viewer must not get our IP rate-limited by the registry.
    if (r.status === 'IN_QUEUE') t.badge ??= o.checkBadge(r.badge).then((b) => (b ? b.valid && b.ownerAccount === r.owner_account : null), () => null);
    const badgeValidNow = r.status === 'IN_QUEUE' ? await t.badge! : null;
    res.json({
      report: { id: r.id, kind: r.kind, title: r.title, description: r.description, status: r.status, decision: r.decision },
      agent: { id: r.agent_id, badge: r.badge, owner: r.owner_account, badgeValidNow },
      signedVia: r.signed_via,
      fee: { amount: r.fee_micro / 1e6, currency: r.currency, payer: r.payer },
      links: { payment: txLink(r.payment_tx), payout: txLink(r.payout_tx), anchor: txLink(r.anchor_tx) },
    });
  });

  // The judge's decision, sent through the real maintainer route with the demo project's own token.
  app.post('/judges/decide', async (req, res) => {
    const t = ticketOf(req.body?.ticket);
    if (!t) return void res.status(404).json({ error: 'Unknown or expired ticket; start a new run' });
    const r = await fetch(`${o.inboxUrl}/reports/${t.reportId}/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${o.adminToken}` },
      body: JSON.stringify({ decision: req.body?.decision }),
    });
    res.status(r.status).json(await r.json());
  });
}
