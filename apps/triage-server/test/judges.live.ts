// Checks the README's claims against the live inbox and Concordium testnet. No keys, no wallet, moves no CCD.
// Run from apps/triage-server: npm run check:live   (INBOX=<url> to check another inbox)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { concordiumChain } from '../src/chain.ts';

const INBOX = process.env.INBOX ?? 'https://accountable-inbox.duckdns.org';
const DEV = '4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk';
const SPAMMER = '4GCZnKJdkynC32vss97B2qA3m1mQRrw7gDXKZ574gc5NWZyGMy';
const chain = concordiumChain({ host: 'grpc.testnet.concordium.com', port: 20000 });
const get = async (path: string) => (await fetch(INBOX + path)).json() as Promise<any>;
const submit = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${INBOX}/projects/demo/reports`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const fakeSubmission = () => ({
  projectId: 'demo', ownerAccount: DEV, badge: 'JyP9USAeM9wq5pCT1iDJi', nonce: crypto.randomUUID(), expiresAt: Date.now() + 5 * 60_000,
  report: { kind: 'bug', title: 'Judge check', description: 'Sent by check:live. Not signed, so it must be refused.' },
});
// The public testnet node sometimes answers 502 for a moment: try a failed chain check once more before showing red.
const twice = (fn: () => Promise<void>) => async () => {
  try { await fn(); } catch { await new Promise((r) => setTimeout(r, 5000)); await fn(); }
};

test('the inbox is up', async () => {
  assert.equal((await get('/health')).status, 'ok');
});

test('a malformed report is refused with 400 before any fee is asked', async () => {
  assert.equal((await submit({ projectId: 'demo' })).status, 400);
});

test("a report that isn't signed by its owner is refused with 401 before any fee is asked", async () => {
  assert.equal((await submit(fakeSubmission())).status, 401, 'no signature');
  const forged = Buffer.from(JSON.stringify({ 0: { 0: '00'.repeat(64) } })).toString('base64');
  assert.equal((await submit(fakeSubmission(), { 'X-Report-Signature': forged })).status, 401, 'forged signature');
});

test("Dev's record: every decision re-checked against its on-chain anchor", twice(async () => {
  const r = await get(`/owners/${DEV}/record?verify=1`);
  assert.equal(r.onChain.unverified, 0);
  assert.ok(r.onChain.valid >= 3, `valid on chain: ${r.onChain.valid}`);
  for (const d of r.decisions) assert.equal(d.verified, true, `report ${d.reportId}: ${d.verifyIssue}`);
  assert.equal(r.identity.verified, true, 'owner ID proof is current');
}));

test('the spammer is Blocked after 3 junk, every junk decision anchored on chain', twice(async () => {
  const r = await get(`/owners/${SPAMMER}/record?verify=1`);
  assert.equal(r.tier, 'Blocked');
  assert.equal(r.onChain.junk, 3);
  assert.equal(r.onChain.unverified, 0);
}));

test('every transaction linked in the README is finalized and successful on testnet', twice(async () => {
  const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8');
  const hashes = [...new Set(readme.match(/transaction\/([0-9a-f]{64})/g)!.map((m) => m.slice(12)))];
  assert.ok(hashes.length >= 20, `found ${hashes.length}`);
  const states = await Promise.all(hashes.map(async (h) => [h, await chain.txState(h)]));
  assert.deepEqual(states.filter(([, s]) => s !== 'finalized'), [], 'not finalized or failed');
}));
