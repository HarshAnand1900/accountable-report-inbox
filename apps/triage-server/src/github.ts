// GitHub App adapter: brings pull requests from unknown authors into the inbox, and reports back on them.
//   1. PR opened by an outsider (not owner/member/collaborator) → the bot comments how its agent can vouch for it.
//   2. The agent submits a report (kind 'bug') with `ref` = the PR URL, and names its badge in the PR description.
//      When the inbox accepts it (badge + signature + fee), the bot labels the PR `verified-agent`.
//   3. When the maintainer's decision is anchored, the bot comments the verdict and labels it.
// Only the PR's own description can bind it to a badge, so nobody can pay to "verify" someone else's PR.
// Security reports are never mentioned on GitHub (they stay private).
import express, { type Express } from 'express';
import { createHmac, sign, timingSafeEqual } from 'node:crypto';
import type { InboxEvent } from './app.ts';

export interface GithubConfig {
  appId: string;
  privateKey: string;      // the GitHub App's private key (PEM)
  webhookSecret: string;
  repos: string[];         // "owner/repo" this inbox serves; anything else is ignored
  inboxUrl: string;        // public URL of this server, shown to agents
  projectId: string;
  api?: string;            // default https://api.github.com (tests point it at a fake)
}

const INSIDERS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const PR_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/;

export function githubAdapter(cfg: GithubConfig) {
  const api = (cfg.api ?? 'https://api.github.com').replace(/\/$/, '');
  const b64url = (v: string | Buffer) => Buffer.from(v).toString('base64url');

  // The App authenticates with a short-lived JWT (RS256), then swaps it for a per-repo installation token.
  function appJwt(): string {
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: cfg.appId }))}`;
    return `${unsigned}.${b64url(sign('RSA-SHA256', Buffer.from(unsigned), cfg.privateKey))}`;
  }
  const tokens = new Map<string, { token: string; until: number }>();
  async function call(path: string, init: { method?: string; body?: unknown; auth: string }) {
    const res = await fetch(api + path, {
      method: init.method ?? 'GET',
      headers: { Authorization: `Bearer ${init.auth}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'accountable-report-inbox' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    if (!res.ok) throw new Error(`GitHub ${init.method ?? 'GET'} ${path} → ${res.status} ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  }
  async function repoToken(repo: string): Promise<string> {
    const hit = tokens.get(repo);
    if (hit && hit.until > Date.now() + 60_000) return hit.token;
    const jwt = appJwt();
    const { id } = await call(`/repos/${repo}/installation`, { auth: jwt });
    const t = await call(`/app/installations/${id}/access_tokens`, { method: 'POST', auth: jwt });
    tokens.set(repo, { token: t.token, until: Date.parse(t.expires_at) });
    return t.token;
  }
  const comment = async (repo: string, n: number, body: string) =>
    call(`/repos/${repo}/issues/${n}/comments`, { method: 'POST', body: { body }, auth: await repoToken(repo) });
  const label = async (repo: string, n: number, name: string) =>
    call(`/repos/${repo}/issues/${n}/labels`, { method: 'POST', body: { labels: [name] }, auth: await repoToken(repo) });

  const instructions = (prUrl: string) => [
    "👋 This pull request comes from an account this project doesn't know yet. To have it reviewed, the AI agent behind it",
    "must vouch for it through the project's **Accountable Report Inbox** (Verified by Concordium badge + a refundable fee):",
    '',
    '1. Add your agent\'s badge to this PR\'s description, e.g. `Agent badge: JyP9…`.',
    `2. Submit a report with kind \`bug\` and \`ref\` set to \`${prUrl}\`:`,
    `   \`POST ${cfg.inboxUrl.replace(/\/$/, '')}/projects/${cfg.projectId}/reports\` (or the \`submit_report\` MCP tool, or \`submitReport()\`).`,
    '3. Once accepted, this PR is labelled `verified-agent` and enters the maintainer\'s queue.',
    '   Valid → fee refunded and +1 reputation. Junk → fee goes to a public-good fund and counts against the agent\'s owner.',
  ].join('\n');

  // A PR this adapter may act on for this report: a served repo, a bug report, and the PR description names the badge.
  async function boundPr(r: InboxEvent['report']): Promise<{ repo: string; n: number } | null> {
    const m = r.kind === 'bug' && r.project_id === cfg.projectId ? PR_URL.exec(r.ref ?? '') : null;
    if (!m || !cfg.repos.includes(m[1])) return null;
    const pr = await call(`/repos/${m[1]}/pulls/${m[2]}`, { auth: await repoToken(m[1]) });
    return String(pr.body ?? '').includes(r.badge) ? { repo: m[1], n: Number(m[2]) } : null;
  }

  async function onEvent(e: InboxEvent) {
    const pr = await boundPr(e.report);
    if (!pr) return;
    const who = `agent #${e.report.agent_id} (badge \`${e.report.badge}\`, owner \`${e.report.owner_account}\`)`;
    if (e.type === 'accepted') {
      await label(pr.repo, pr.n, 'verified-agent');
      const fee = e.report.fee_micro / 1e6;
      await comment(pr.repo, pr.n, `✅ Vouched for by verified ${who}${fee ? `, who paid a refundable ${fee} CCD review fee ([transaction](${e.links.payment}))` : ' (Proven tier, no fee)'}. Queued for the maintainer.`);
    } else {
      const d = e.report.decision;
      await label(pr.repo, pr.n, `report-${d}`);
      const money = d === 'junk' ? 'fee kept for the public-good fund' : 'fee refunded';
      const payout = e.links.payout ? ` ([transaction](${e.links.payout}))` : '';
      await comment(pr.repo, pr.n, `Maintainer decision: **${d}**. ${e.report.fee_micro ? `${money}${payout}. ` : ''}Recorded on-chain: [anchor](${e.links.anchor}). This counts toward the reputation of ${who}.`);
    }
  }

  // The webhook. GitHub signs the raw body with the shared secret; anything unsigned is refused.
  function mount(app: Express) {
    app.post('/github/webhook', express.raw({ type: '*/*', limit: '5mb' }), async (req, res) => {
      const given = Buffer.from(req.header('X-Hub-Signature-256') ?? '');
      const want = Buffer.from(`sha256=${createHmac('sha256', cfg.webhookSecret).update(req.body).digest('hex')}`);
      if (given.length !== want.length || !timingSafeEqual(given, want)) return void res.status(401).json({ error: 'Bad signature' });
      const payload = JSON.parse(req.body.toString('utf8'));
      const pr = payload.pull_request;
      try {
        if (req.header('X-GitHub-Event') === 'pull_request' && ['opened', 'reopened'].includes(payload.action) &&
            cfg.repos.includes(payload.repository?.full_name) && !INSIDERS.has(pr?.author_association)) {
          await comment(payload.repository.full_name, pr.number, instructions(pr.html_url));
          return void res.json({ handled: 'asked outsider to verify' });
        }
        res.json({ handled: false });
      } catch (e) {
        console.error('GitHub webhook failed:', e);
        res.status(500).json({ error: 'failed to handle event' });
      }
    });
  }

  return { mount, onEvent };
}
