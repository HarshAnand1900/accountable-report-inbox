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
import { githubAdapter } from '../src/github.ts';

const REPO = 'maria/demo-lib';
const BADGE = 'JyP9USAeM9wq5pCT1iDJi';
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

// Fake GitHub: checks the App JWT, hands out installation tokens, serves PR 7, records comments and labels.
let prBody = '';
const calls: { method: string; path: string; body: any; auth: string }[] = [];
const servers: { close(): void }[] = [];
const fake = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c)).on('end', () => {
    const auth = String(req.headers.authorization).replace('Bearer ', '');
    calls.push({ method: req.method!, path: req.url!, body: raw ? JSON.parse(raw) : null, auth });
    const json = (status: number, body: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (req.url!.startsWith('/repos/') && req.url!.endsWith('/installation') || req.url!.startsWith('/app/')) {
      const [h, p, s] = auth.split('.');
      const ok = verify('RSA-SHA256', Buffer.from(`${h}.${p}`), createPublicKey(privateKey), Buffer.from(s, 'base64url'));
      if (!ok || JSON.parse(Buffer.from(p, 'base64url').toString()).iss !== '123') return json(401, { message: 'bad jwt' });
      return req.url!.startsWith('/app/') ? json(201, { token: 'inst-token', expires_at: new Date(Date.now() + 3600_000).toISOString() }) : json(200, { id: 42 });
    }
    if (auth !== 'inst-token') return json(401, { message: 'bad token' });
    if (req.url === `/repos/${REPO}/pulls/7`) return json(200, { number: 7, body: prBody });
    json(201, {});
  });
}).listen(0);
await new Promise((r) => fake.once('listening', r));
servers.push(fake);
after(() => servers.forEach((s) => s.close()));

const gh = githubAdapter({
  appId: '123', privateKey: pem, webhookSecret: 'shh', repos: [REPO], inboxUrl: 'https://inbox.example', projectId: 'demo',
  api: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`,
});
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
const prOpened = (association: string, repo = REPO) => ({
  action: 'opened', repository: { full_name: repo },
  pull_request: { number: 7, html_url: `https://github.com/${repo}/pull/7`, author_association: association },
});
const report = (over: Partial<ReportRow> = {}) => ({
  id: 9, project_id: 'demo', kind: 'bug', badge: BADGE, agent_id: 1565, owner_account: '4euPK8owner', fee_micro: 5_000_000,
  ref: `https://github.com/${REPO}/pull/7`, decision: null, ...over,
}) as ReportRow;
const event = (type: InboxEvent['type'], r: ReportRow): InboxEvent => ({ type, report: r, links: { payment: 'https://x/pay', payout: 'https://x/refund', anchor: 'https://x/anchor' } });
const posts = () => calls.filter((c) => c.method === 'POST' && c.path.startsWith(`/repos/${REPO}/issues/7/`));

beforeEach(() => {
  calls.length = 0;
  prBody = `Fixes the off-by-one.\n\nAgent badge: ${BADGE}`;
});

test('an outsider opening a PR gets instructions (authenticated as the App installation)', async () => {
  const r = await deliver('pull_request', prOpened('NONE'));
  assert.equal(r.status, 200);
  const [c] = posts();
  assert.equal(c.path, `/repos/${REPO}/issues/7/comments`);
  assert.match(c.body.body, /Accountable Report Inbox/);
  assert.match(c.body.body, /https:\/\/inbox\.example\/projects\/demo\/reports/);
  assert.equal(c.auth, 'inst-token');
});

test('members, other repos and bad signatures are ignored', async () => {
  await deliver('pull_request', prOpened('MEMBER'));
  await deliver('pull_request', prOpened('NONE', 'someone/else'));
  assert.equal(posts().length, 0);
  assert.equal((await deliver('pull_request', prOpened('NONE'), 'wrong-secret')).status, 401);
  assert.equal(posts().length, 0);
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
  assert.equal(calls.length, 0);
});

test('decision: label report-<decision> and comment the verdict with refund and anchor links', async () => {
  await gh.onEvent(event('decided', report({ decision: 'junk' })));
  const [l, c] = posts();
  assert.deepEqual(l.body, { labels: ['report-junk'] });
  assert.match(c.body.body, /\*\*junk\*\*\. fee kept for the public-good fund \(\[transaction\]\(https:\/\/x\/refund\)\)/);
  assert.match(c.body.body, /\[anchor\]\(https:\/\/x\/anchor\)/);
});
