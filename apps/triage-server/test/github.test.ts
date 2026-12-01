// GitHub App adapter tests against a fake GitHub API. Real webhook HMAC and a real RSA key for the App JWT.
// Run from the repo root: node --test apps/triage-server/test/github.test.ts
import assert from 'node:assert/strict';
import { createHmac, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, beforeEach, test } from 'node:test';
import express from 'express';
import type { InboxEvent } from '../src/app.ts';
import type { ReportRow } from '../src/db.ts';
import { githubAdapter, type Repo } from '../src/github.ts';

const REPO = 'maria/demo-lib';
const BADGE = 'JyP9USAeM9wq5pCT1iDJi';
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

// Fake GitHub: checks the App JWT, hands out installation tokens, serves PR 7, records comments and labels.
let prBody = '';
let prState = 'open';
let gateOn = false; // gate mode for the test project
const calls: { method: string; path: string; body: any; auth: string }[] = [];
const servers: { close(): void }[] = [];
const fake = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c)).on('end', () => {
    const auth = String(req.headers.authorization).replace('Bearer ', '');
    calls.push({ method: req.method!, path: req.url!, body: raw ? JSON.parse(raw) : null, auth });
    const json = (status: number, body: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    // OAuth: code "maria" or "bob" → a user token; anything else is refused. /user answers with the token's login.
    if (req.url === '/login/oauth/access_token') {
      const { code, client_secret } = JSON.parse(raw);
      return json(200, ['maria', 'bob'].includes(code) && client_secret === 'csecret' ? { access_token: `user-${code}` } : { error: 'bad_verification_code' });
    }
    if (req.url === '/user') return auth.startsWith('user-') ? json(200, { login: auth.slice(5) }) : json(401, {});
    // The App installations a user can see, and their permission on each repo there.
    if (req.url === '/user/installations?per_page=100') return json(200, { installations: auth === 'user-maria' ? [{ id: 42 }, { id: 43 }] : [{ id: 42 }] });
    if (req.url!.startsWith('/user/installations/')) {
      const maria = auth === 'user-maria';
      return json(200, { repositories: req.url!.startsWith('/user/installations/42/') ? [
        { id: 101, full_name: REPO, permissions: maria ? { admin: true } : { push: true } },
        { id: 300, full_name: 'acme/big', permissions: { push: true } },
      ] : [{ id: 102, full_name: 'maria/tools', permissions: { maintain: true } }] });
    }
    if (req.url!.startsWith('/repos/') && req.url!.endsWith('/installation') || req.url!.startsWith('/app')) {
      const [h, p, s] = auth.split('.');
      const ok = verify('RSA-SHA256', Buffer.from(`${h}.${p}`), createPublicKey(privateKey), Buffer.from(s, 'base64url'));
      if (!ok || JSON.parse(Buffer.from(p, 'base64url').toString()).iss !== '123') return json(401, { message: 'bad jwt' });
      if (req.url === '/app') return json(200, { slug: 'report-inbox' });
      return req.url!.startsWith('/app/') ? json(201, { token: 'inst-token', expires_at: new Date(Date.now() + 3600_000).toISOString() }) : json(200, { id: 42 });
    }
    if (auth !== 'inst-token') return json(401, { message: 'bad token' });
    if (req.url === `/repos/${REPO}/pulls/7`) return json(200, { number: 7, state: prState, body: prBody, base: { repo: { id: 101, full_name: REPO } } });
    json(201, {});
  });
}).listen(0);
await new Promise((r) => fake.once('listening', r));
servers.push(fake);
after(() => servers.forEach((s) => s.close()));

const fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
const created = new Set<string>(); // projects the adapter asked the inbox to create
const projectFor = (repo: Repo) => { const id = `gh-${repo.id}`; created.add(id); return id; };
const PROJECT = 'gh-101';
// No allowlist: every repo the App is installed on is served (one server, many projects).
const config = { appId: '123', privateKey: pem, webhookSecret: 'shh', inboxUrl: 'https://inbox.example', projectFor, api: fakeUrl, web: fakeUrl, prGate: () => gateOn };
const gh = githubAdapter({ ...config, clientId: 'cid', clientSecret: 'csecret' });
const app = express();
gh.mount(app);
const hook = app.listen(0);
servers.push(hook);
await new Promise((r) => hook.once('listening', r));
const hookUrl = `http://127.0.0.1:${(hook.address() as AddressInfo).port}/github/webhook`;

async function deliver(event: string, payload: unknown, secret = 'shh') {
  const body = JSON.stringify(payload);
  const sig = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  const res = await fetch(hookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': event, 'X-Hub-Signature-256': sig }, body });
  return { status: res.status, body: await res.json() };
}
const prOpened = (association: string, repo = REPO, action = 'opened') => ({
  action, repository: { id: 101, full_name: repo },
  pull_request: { number: 7, html_url: `https://github.com/${repo}/pull/7`, author_association: association },
});
const report = (over: Partial<ReportRow> = {}) => ({
  id: 9, project_id: PROJECT, kind: 'bug', badge: BADGE, agent_id: 1565, owner_account: '4euPK8owner', fee_micro: 5_000_000,
  ref: `https://github.com/${REPO}/pull/7`, decision: null, ...over,
}) as ReportRow;
const event = (type: InboxEvent['type'], r: ReportRow): InboxEvent => ({ type, report: r, links: { payment: 'https://x/pay', payout: 'https://x/refund', anchor: 'https://x/anchor' } });
const posts = () => calls.filter((c) => c.method === 'POST' && c.path.startsWith(`/repos/${REPO}/issues/7/`));

beforeEach(() => {
  calls.length = 0;
  created.clear();
  prBody = `Fixes the off-by-one.\n\nAgent badge: ${BADGE}`;
  prState = 'open';
  gateOn = false;
});

test('an outsider opening a PR gets instructions (authenticated as the App installation)', async () => {
  const r = await deliver('pull_request', prOpened('NONE'));
  assert.equal(r.status, 200);
  const [c] = posts();
  assert.equal(c.path, `/repos/${REPO}/issues/7/comments`);
  assert.match(c.body.body, /Accountable Report Inbox/);
  assert.match(c.body.body, /https:\/\/inbox\.example\/projects\/gh-101\/reports/);
  assert.equal(c.auth, 'inst-token');
});

test('members, reopened PRs and bad signatures are ignored', async () => {
  await deliver('pull_request', prOpened('MEMBER'));
  await deliver('pull_request', prOpened('NONE', REPO, 'reopened'));
  assert.equal(posts().length, 0);
  assert.equal((await deliver('pull_request', prOpened('NONE'), 'wrong-secret')).status, 401);
  assert.equal(posts().length, 0);
});

test('installing the App on repos creates their projects right away', async () => {
  const r = await deliver('installation', { action: 'created', repositories: [{ id: 101, full_name: REPO }, { id: 102, full_name: 'Maria/Tools' }] });
  assert.deepEqual(r.body.projects, ['gh-101', 'gh-102']);
  const added = await deliver('installation_repositories', { action: 'added', repositories_added: [{ id: 103, full_name: 'maria/third' }] });
  assert.deepEqual(added.body.projects, ['gh-103']);
  assert.deepEqual([...created], ['gh-101', 'gh-102', 'gh-103']);
});

test('new commits after the agent vouched remove the verified-agent label', async () => {
  const pushed = (labels: string[]) => ({ action: 'synchronize', repository: { id: 101, full_name: REPO },
    pull_request: { number: 7, html_url: `https://github.com/${REPO}/pull/7`, labels: labels.map((name) => ({ name })) } });
  await deliver('pull_request', pushed(['bug']));
  assert.equal(calls.length, 0, 'nothing to do without the label');
  const r = await deliver('pull_request', pushed(['verified-agent']));
  assert.equal(r.body.handled, 'removed verified-agent after new commits');
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.path === `/repos/${REPO}/issues/7/labels/verified-agent`));
  assert.match(posts().at(-1)!.body.body, /must vouch for the new code/);
});

test('an allowlist (GITHUB_REPOS) limits which repos are served', async () => {
  const only = githubAdapter({ ...config, repos: [REPO] });
  await only.onEvent(event('accepted', report({ ref: 'https://github.com/maria/tools/pull/7', project_id: 'gh-102' })));
  assert.equal(calls.length, 0);
});

test('accepted report for the PR: label verified-agent and comment with the fee link', async () => {
  await gh.onEvent(event('accepted', report()));
  const [labelCall, commentCall] = posts();
  assert.deepEqual(labelCall.body, { labels: ['verified-agent'] });
  assert.match(commentCall.body.body, /agent #1565/);
  assert.match(commentCall.body.body, /5 CCD review fee \(\[transaction\]\(https:\/\/x\/pay\)\)/);
});

test("nobody can verify someone else's PR: the PR description must name the paying agent's badge", async () => {
  prBody = 'A PR that names no badge';
  await gh.onEvent(event('accepted', report()));
  prBody = 'Agent badge: JyP9SomeoneElse0000000';
  await gh.onEvent(event('accepted', report()));
  assert.equal(posts().length, 0);
});

test('security reports, other repos and other projects never touch GitHub', async () => {
  await gh.onEvent(event('accepted', report({ kind: 'security' })));
  await gh.onEvent(event('accepted', report({ ref: 'https://github.com/someone/else/pull/7' })));
  await gh.onEvent(event('accepted', report({ project_id: 'other' })));
  await gh.onEvent(event('accepted', report({ ref: null })));
  assert.equal(calls.filter((c) => c.path.includes('/issues/')).length, 0, 'no comment or label anywhere');
});

test('decision: label report-<decision> and comment the verdict with refund and anchor links', async () => {
  await gh.onEvent(event('decided', report({ decision: 'junk' })));
  const [l, c] = posts();
  assert.deepEqual(l.body, { labels: ['report-junk'] });
  assert.match(c.body.body, /\*\*junk\*\*\. fee kept for the public-good fund \(\[transaction\]\(https:\/\/x\/refund\)\)/);
  assert.match(c.body.body, /\[anchor\]\(https:\/\/x\/anchor\)/);
});

// ---- Log in with GitHub ------------------------------------------------------------------------------------
const site = hookUrl.replace('/github/webhook', '');
async function login(code: string, { forgeState = false } = {}) {
  const start = await fetch(`${site}/auth/github`, { redirect: 'manual' });
  const to = new URL(start.headers.get('location')!);
  const stateCookie = start.headers.getSetCookie()[0].split(';')[0];
  const state = forgeState ? 'f'.repeat(32) : to.searchParams.get('state')!;
  const cb = await fetch(`${site}/auth/github/callback?code=${code}&state=${state}`, { redirect: 'manual', headers: { Cookie: stateCookie } });
  const session = cb.headers.getSetCookie().find((c) => c.startsWith('inbox_session=') && !c.startsWith('inbox_session=;'));
  return { to, cb, session, cookie: session?.split(';')[0] ?? '' };
}
const me = (cookie: string) => fetch(`${site}/auth/me`, { headers: { Cookie: cookie } });
const reqWith = (cookie: string) => ({ header: (n: string) => (n.toLowerCase() === 'cookie' ? cookie : undefined) }) as any;

test('a maintainer logs in with GitHub and gets every project they admin or maintain', async () => {
  const { to, cb, session, cookie } = await login('maria');
  assert.equal(to.pathname, '/login/oauth/authorize');
  assert.equal(to.searchParams.get('client_id'), 'cid');
  assert.equal(to.searchParams.get('redirect_uri'), 'https://inbox.example/auth/github/callback');
  assert.equal(cb.status, 302);
  assert.equal(cb.headers.get('location'), '/app');
  assert.match(session!, /HttpOnly; SameSite=Strict/);
  assert.deepEqual(await (await me(cookie)).json(), {
    login: 'maria',
    projects: [{ id: 'gh-101', repo: REPO }, { id: 'gh-102', repo: 'maria/tools' }], // not acme/big: push only
    installUrl: `${fakeUrl}/apps/report-inbox/installations/new`,
  });
  assert.deepEqual(gh.sessionProjects(reqWith(cookie)), ['gh-101', 'gh-102']);

  await fetch(`${site}/auth/logout`, { redirect: 'manual', headers: { Cookie: cookie } });
  assert.equal((await me(cookie)).status, 401);
  assert.deepEqual(gh.sessionProjects(reqWith(cookie)), []);
});

test('a user who maintains no repo gets in with no projects (the dashboard shows how to install)', async () => {
  const bob = await login('bob');
  assert.equal(bob.cb.status, 302);
  assert.deepEqual((await (await me(bob.cookie)).json()).projects, []);
  assert.deepEqual(gh.sessionProjects(reqWith(bob.cookie)), []);
});

test('refused codes and forged state get no session', async () => {
  const bad = await login('nope');
  assert.equal(bad.cb.status, 401);
  const forged = await login('maria', { forgeState: true });
  assert.equal(forged.cb.status, 400);
  for (const r of [bad, forged]) assert.equal(r.session, undefined);
  assert.deepEqual(gh.sessionProjects(reqWith('inbox_session=' + 'a'.repeat(64))), []);
});

// ---- gate mode: outsider PRs stay closed until an agent vouches and pays ------------------------------------
const patches = () => calls.filter((c) => c.method === 'PATCH' && c.path === `/repos/${REPO}/pulls/7`).map((c) => c.body.state);

test('gate off: an outsider PR stays open (advisory labels only)', async () => {
  await deliver('pull_request', prOpened('NONE'));
  assert.deepEqual(patches(), []);
});

test('gate on: closed on open, reopened when vouched, closed again if marked junk', async () => {
  gateOn = true;
  const r = await deliver('pull_request', prOpened('NONE'));
  assert.equal(r.body.handled, 'closed until vouched');
  assert.match(posts()[0].body.body, /closed until then/);
  prState = 'closed';
  await gh.onEvent(event('accepted', report()));
  assert.deepEqual(patches(), ['closed', 'open'], 'reopened once the agent paid');
  await gh.onEvent(event('decided', report({ decision: 'junk' })));
  assert.deepEqual(patches(), ['closed', 'open', 'closed']);
});

test('gate on: the author reopening an unvouched PR is closed again; a maintainer reopening it is left alone', async () => {
  gateOn = true;
  const reopened = (sender: string, labels: string[] = []) => ({ action: 'reopened', sender: { login: sender }, repository: { id: 101, full_name: REPO },
    pull_request: { number: 7, html_url: `https://github.com/${REPO}/pull/7`, author_association: 'NONE', user: { login: 'outsider' }, labels: labels.map((name) => ({ name })) } });
  await deliver('pull_request', reopened('outsider'));
  await deliver('pull_request', reopened('maria'));
  await deliver('pull_request', reopened('outsider', ['verified-agent']));
  assert.deepEqual(patches(), ['closed'], 'only the unvouched author reopen is undone');
});
