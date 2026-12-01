// MCP server test: start it as an MCP client would (stdio), against a fake inbox. No chain, no real keys.
// Run from the repo root: node --test apps/reporter-agent/test/mcp.test.ts
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const DEV = '4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk';
const requests: { url: string; body: string }[] = [];
const inbox = createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c)).on('end', () => {
    requests.push({ url: req.url!, body: raw });
    const body = req.url!.startsWith('/owners/') ? { ownerAccount: DEV, validCount: 1, tier: 'New', nextFeeCcd: 5 } : { error: 'Agent badge is not valid' };
    res.writeHead(req.url!.startsWith('/owners/') ? 200 : 403, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
}).listen(0);
await new Promise((r) => inbox.once('listening', r));

const child = spawn(process.execPath, [fileURLToPath(new URL('../src/mcp-server.ts', import.meta.url))], {
  env: {
    ...process.env,
    TRIAGE_URL: `http://127.0.0.1:${(inbox.address() as AddressInfo).port}`,
    REPORTER_ACCOUNT: DEV,
    REPORTER_PRIVATE_KEY: generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32).toString('hex'),
    REPORTER_BADGE: 'JyP9USAeM9wq5pCT1iDJi',
    AGENT_KEY: '',
  },
  stdio: ['pipe', 'pipe', 'ignore'],
});
after(() => (child.kill(), inbox.close()));

const pending = new Map<number, (m: any) => void>();
createInterface({ input: child.stdout! }).on('line', (l) => {
  const m = JSON.parse(l); // stdout must carry only JSON-RPC
  pending.get(m.id)?.(m);
});
let nextId = 1;
const rpc = (method: string, params?: object) =>
  new Promise<any>((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });

test('initialize, then list the two tools', async () => {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  assert.equal(init.result.serverInfo.name, 'accountable-report-inbox');
  child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const list = await rpc('tools/list');
  assert.deepEqual(list.result.tools.map((t: any) => t.name), ['submit_report', 'my_badge', 'my_reputation']);
});

test('my_badge tells the agent what to put in a PR description (public values only, no keys)', async () => {
  const r = await rpc('tools/call', { name: 'my_badge', arguments: {} });
  assert.deepEqual(JSON.parse(r.result.content[0].text), { badge: 'JyP9USAeM9wq5pCT1iDJi', ownerAccount: DEV });
  assert.doesNotMatch(r.result.content[0].text, /PRIVATE|KEY/i);
});

test('submit_report can vouch for a pull request (ref) in a given project', async () => {
  const ref = 'https://github.com/maria/demo-lib/pull/3';
  await rpc('tools/call', { name: 'submit_report', arguments: { projectId: 'gh-101', kind: 'bug', title: 'Fix range()', description: 'Steps…', ref } });
  const sent = JSON.parse(requests.find((q) => q.url === '/projects/gh-101/reports')!.body);
  assert.equal(sent.report.ref, ref);
});

test('my_reputation reads the verified record from the inbox', async () => {
  const r = await rpc('tools/call', { name: 'my_reputation', arguments: {} });
  assert.equal(r.result.isError, false);
  assert.equal(JSON.parse(r.result.content[0].text).tier, 'New');
  assert.ok(requests.some((q) => q.url === `/owners/${DEV}/record?verify=1`));
});

test('submit_report signs and sends the report; a rejection comes back as a tool error, with nothing paid', async () => {
  const r = await rpc('tools/call', { name: 'submit_report', arguments: { kind: 'bug', title: 'Off by one in range()', description: 'Steps…' } });
  assert.equal(r.result.isError, true);
  const out = JSON.parse(r.result.content[0].text);
  assert.deepEqual([out.accepted, out.status, out.paid], [false, 403, null]);
  const sent = JSON.parse(requests.find((q) => q.url === '/projects/demo/reports')!.body);
  assert.deepEqual([sent.ownerAccount, sent.report.title], [DEV, 'Off by one in range()']);
});

test('unknown methods get a JSON-RPC error', async () => {
  assert.equal((await rpc('resources/list')).error.code, -32601);
});
