// GitHub App adapter: one inbox server for many projects. Each repo the App is installed on becomes a project
// (id "gh-<repo id>"), and its admins/maintainers manage it after "Log in with GitHub".
// It also brings pull requests from unknown authors into the inbox, and reports back on them:
//   1. PR opened by an outsider (not owner/member/collaborator) → the bot comments how its agent can vouch for it.
//   2. The agent submits a report (kind 'bug') with `ref` = the PR URL, and names its badge in the PR description.
//      When the inbox accepts it (badge + signature + fee), the bot labels the PR `verified-agent`.
//   3. When the maintainer's decision is anchored, the bot comments the verdict and labels it.
// Only the PR's own description can bind it to a badge, so nobody can pay to "verify" someone else's PR.
// Security reports are never mentioned on GitHub (they stay private).
import express, { type Express } from 'express';
import { createHash, createHmac, randomBytes, sign, timingSafeEqual } from 'node:crypto';
import type { InboxEvent } from './app.ts';

export interface GithubConfig {
  appId: string;
  privateKey: string;      // the GitHub App's private key (PEM)
  webhookSecret: string;
  repos?: string[];        // optional allowlist of "owner/repo"; empty = every repo the App is installed on
  inboxUrl: string;        // public URL of this server, shown to agents
  // The repo's project id, created on first use. Keyed by GitHub's permanent repo id, not its name: a renamed account's
  // old name can be claimed by someone else, who must never inherit the old project's reports.
  projectFor: (repo: Repo) => string;
  // Gate mode, per project: outsider PRs stay closed until an agent vouches and pays, then reopen. Off by default.
  prGate?: (projectId: string) => boolean;
  // "Log in with GitHub" for the maintainer dashboard (the App's client id/secret). Off unless both are set.
  clientId?: string;
  clientSecret?: string;
  api?: string;            // default https://api.github.com (tests point it at a fake)
  web?: string;            // default https://github.com (OAuth pages)
}

export type Repo = { id: number; full_name: string; private?: boolean };
const SESSION_MS = 8 * 60 * 60_000;
const cookie = (req: express.Request, name: string) =>
  req.header('Cookie')?.split(';').map((c) => c.trim().split('=')).find(([k]) => k === name)?.[1] ?? null;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

const INSIDERS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const PR_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/;

export function githubAdapter(cfg: GithubConfig) {
  const api = (cfg.api ?? 'https://api.github.com').replace(/\/$/, '');
  const served = (repo: string) => !cfg.repos?.length || cfg.repos.includes(repo);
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

  const setState = async (repo: string, n: number, state: 'open' | 'closed') =>
    call(`/repos/${repo}/pulls/${n}`, { method: 'PATCH', body: { state }, auth: await repoToken(repo) });
  const gated = (projectId: string) => !!cfg.prGate?.(projectId);

  const instructions = (prUrl: string, projectId: string, gate: boolean) => [
    "👋 This pull request comes from an account this project doesn't know yet. To have it reviewed, the AI agent behind it",
    "must vouch for it through the project's **Accountable Report Inbox** (Verified by Concordium badge + a refundable fee):",
    '',
    '1. Add your agent\'s badge to this PR\'s description, e.g. `Agent badge: JyP9…`.',
    `2. Submit a report with kind \`bug\` and \`ref\` set to \`${prUrl}\`:`,
    `   \`POST ${cfg.inboxUrl.replace(/\/$/, '')}/projects/${projectId}/reports\` (or the \`submit_report\` MCP tool, or \`submitReport()\`).`,
    gate
      ? '3. This project reviews only vouched pull requests, so this one is **closed until then**. Once accepted, it reopens automatically, labelled `verified-agent`.'
      : '3. Once accepted, this PR is labelled `verified-agent` and enters the maintainer\'s queue.',
    `   Owners can also prove a verified human stands behind their agents (Concordium ID, zero-knowledge): ${cfg.inboxUrl.replace(/\/$/, '')}/verify-owner`,
    '   Valid → fee refunded and +1 reputation. Junk → fee goes to a public-good fund and counts against the agent\'s owner.',
  ].join('\n');

  // A PR this adapter may act on for this report: a bug report to that repo's own project, and the PR description names
  // the badge.
  async function boundPr(r: InboxEvent['report']): Promise<{ repo: string; n: number; state: string } | null> {
    const m = r.kind === 'bug' ? PR_URL.exec(r.ref ?? '') : null;
    if (!m || !served(m[1])) return null;
    const pr = await call(`/repos/${m[1]}/pulls/${m[2]}`, { auth: await repoToken(m[1]) });
    if (!pr.base?.repo || r.project_id !== cfg.projectFor(pr.base.repo)) return null; // the report is for another project
    return String(pr.body ?? '').includes(r.badge) ? { repo: m[1], n: Number(m[2]), state: pr.state } : null;
  }

  async function onEvent(e: InboxEvent) {
    const pr = await boundPr(e.report);
    if (!pr) return;
    const who = `agent #${e.report.agent_id} (badge \`${e.report.badge}\`, owner \`${e.report.owner_account}\`)`;
    if (e.type === 'accepted') {
      if (pr.state === 'closed' && gated(e.report.project_id)) await setState(pr.repo, pr.n, 'open'); // vouched: through the gate
      await label(pr.repo, pr.n, 'verified-agent');
      const fee = e.report.fee_micro / 1e6;
      const human = e.ownerIdVerified ? ' The owner proved with a Concordium ID zero-knowledge proof that a verified human stands behind the agent.' : '';
      await comment(pr.repo, pr.n, `✅ Vouched for by verified ${who}${fee ? `, who paid a refundable ${fee} CCD review fee ([transaction](${e.links.payment}))` : ' (Proven tier, no fee)'}.${human} Queued for the maintainer.`);
    } else {
      const d = e.report.decision;
      await label(pr.repo, pr.n, `report-${d}`);
      if (d === 'junk' && gated(e.report.project_id)) await setState(pr.repo, pr.n, 'closed');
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
      const event = req.header('X-GitHub-Event');
      const pr = payload.pull_request;
      try {
        // App installed on repos (GitHub always sends these to Apps): each served repo gets its project right away,
        // so agents can submit before the maintainer first logs in.
        const added = event === 'installation' && payload.action === 'created' ? payload.repositories
          : event === 'installation_repositories' && payload.action === 'added' ? payload.repositories_added : null;
        if (added) {
          const projects = (added as Repo[]).filter((r) => served(r.full_name)).map((r) => cfg.projectFor(r));
          return void res.json({ handled: 'projects', projects });
        }
        const repo = payload.repository?.full_name;
        if (event !== 'pull_request' || !served(repo)) return void res.json({ handled: false });
        // Only on "opened", so reopening a PR again and again can't make the bot spam the repo.
        const projectId = cfg.projectFor(payload.repository);
        const vouched = pr?.labels?.some((l: { name: string }) => l.name === 'verified-agent');
        if (payload.action === 'opened' && !INSIDERS.has(pr?.author_association)) {
          await comment(repo, pr.number, instructions(pr.html_url, projectId, gated(projectId)));
          if (!gated(projectId)) return void res.json({ handled: 'asked outsider to verify' });
          await setState(repo, pr.number, 'closed');
          return void res.json({ handled: 'closed until vouched' });
        }
        // Gate on: the author reopening an unvouched PR closes it again, silently. A maintainer reopening it is their call.
        if (payload.action === 'reopened' && gated(projectId) && !vouched && !INSIDERS.has(pr?.author_association) &&
            payload.sender?.login === pr?.user?.login) {
          await setState(repo, pr.number, 'closed');
          return void res.json({ handled: 'closed until vouched' });
        }
        // New commits after an agent vouched: the vouch was for the old code, so the label goes until it vouches again.
        if (payload.action === 'synchronize' && pr?.labels?.some((l: { name: string }) => l.name === 'verified-agent')) {
          await call(`/repos/${repo}/issues/${pr.number}/labels/verified-agent`, { method: 'DELETE', auth: await repoToken(repo) });
          const gate = gated(projectId);
          await comment(repo, pr.number, '⚠️ New commits were pushed after an agent vouched for this PR, so the `verified-agent` ' +
            `label was removed${gate ? ' and the PR is closed until then' : ''}. The agent must vouch for the new code by submitting a new report with \`ref\` = ${pr.html_url}.`);
          if (gate) await setState(repo, pr.number, 'closed');
          return void res.json({ handled: 'removed verified-agent after new commits' });
        }
        res.json({ handled: false });
      } catch (e) {
        console.error('GitHub webhook failed:', e);
        res.status(500).json({ error: 'failed to handle event' });
      }
    });
    if (cfg.clientId && cfg.clientSecret) mountLogin(app, cfg.clientId, cfg.clientSecret);
  }

  // "Log in with GitHub": the session may manage the project of every served repo where the user is admin or maintainer
  // and the App is installed. The list is taken at login; logging in again refreshes it.
  // shortcut: sessions live in memory (a restart logs everyone out); store them in the DB if that ever matters.
  type Session = { login: string; until: number; projects: { id: string; repo: string }[] };
  const sessions = new Map<string, Session>();
  const web = (cfg.web ?? 'https://github.com').replace(/\/$/, '');
  const base = cfg.inboxUrl.replace(/\/$/, '');
  const secure = base.startsWith('https:') ? '; Secure' : '';

  // shortcut: first 100 installations and 100 repos each; paginate if a user ever has more.
  async function maintainedRepos(userToken: string): Promise<Repo[]> {
    const { installations } = await call('/user/installations?per_page=100', { auth: userToken });
    const repos: Repo[] = [];
    for (const inst of installations) {
      const { repositories } = await call(`/user/installations/${inst.id}/repositories?per_page=100`, { auth: userToken });
      for (const r of repositories) if ((r.permissions?.admin || r.permissions?.maintain) && served(r.full_name)) repos.push(r);
    }
    return repos;
  }

  let installUrl: string | null = null; // where a maintainer installs the App on their repo
  async function appInstallUrl() {
    installUrl ??= await call('/app', { auth: appJwt() }).then((a) => `${web}/apps/${a.slug}/installations/new`, () => null);
    return installUrl;
  }

  function session(req: express.Request) {
    const sid = cookie(req, 'inbox_session');
    const s = sid ? sessions.get(hash(sid)) : undefined;
    if (s && s.until > Date.now()) return s;
    if (sid) sessions.delete(hash(sid));
    return null;
  }

  function mountLogin(app: Express, clientId: string, clientSecret: string) {
    const redirectUri = `${base}/auth/github/callback`;
    app.get('/auth/github', (_req, res) => {
      const state = randomBytes(16).toString('hex'); // ties the callback to this browser (stops login CSRF)
      res.setHeader('Set-Cookie', `gh_state=${state}; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=600${secure}`);
      res.redirect(`${web}/login/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state })}`);
    });
    app.get('/auth/github/callback', async (req, res) => {
      const state = String(req.query.state ?? '');
      if (!state || state !== cookie(req, 'gh_state')) return void res.status(400).send('Login expired or not started here. Try again from /app.');
      try {
        const t = await fetch(`${web}/login/oauth/access_token`, {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code: String(req.query.code ?? ''), redirect_uri: redirectUri }),
        }).then((r) => r.json());
        if (!t.access_token) return void res.status(401).send('GitHub refused the login. Try again.');
        const { login } = await call('/user', { auth: t.access_token });
        // The user token is used only here and never stored. No repos yet → the dashboard shows how to install the App.
        const projects = (await maintainedRepos(t.access_token)).map((r) => ({ id: cfg.projectFor(r), repo: r.full_name }));
        const sid = randomBytes(32).toString('hex');
        sessions.set(hash(sid), { login, until: Date.now() + SESSION_MS, projects });
        // SameSite=Strict: other sites can't make the browser send decisions with this cookie (CSRF).
        res.setHeader('Set-Cookie', [`gh_state=; Path=/auth; Max-Age=0`, `inbox_session=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${secure}`]);
        res.redirect('/app');
      } catch (e) {
        console.error('GitHub login failed:', e);
        res.status(502).send('GitHub login failed. Try again.');
      }
    });
    app.get('/auth/me', async (req, res) => {
      const s = session(req);
      if (!s) return void res.status(401).json({ login: null });
      res.json({ login: s.login, projects: s.projects, installUrl: await appInstallUrl() });
    });
    app.get('/auth/logout', (req, res) => {
      const sid = cookie(req, 'inbox_session');
      if (sid) sessions.delete(hash(sid));
      res.setHeader('Set-Cookie', `inbox_session=; Path=/; Max-Age=0`);
      res.redirect('/app');
    });
  }

  // For the inbox: the projects this request's GitHub session may manage.
  const sessionProjects = (req: express.Request) => session(req)?.projects.map((p) => p.id) ?? [];

  return { mount, onEvent, sessionProjects };
}
