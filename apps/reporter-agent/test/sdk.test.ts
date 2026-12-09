// Client SDK tests with a fake inbox and a fake registry. Covers every path where the agent must NOT pay.
// (The paying path needs the real chain; it's covered by the live runs in docs/RUNNING.md.)
// Run from the repo root: node --test apps/reporter-agent/test/sdk.test.ts
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { signedMessage, verifyAgentSignature, type Report } from '../../../packages/shared/submission.ts';
import { parseFeeTokens, readDepositBytes, submitReport, watchDeposit } from '../src/submit-report.ts';

const DEV = '4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk';
const BADGED = '3w5rLHPY2NXQxAYvvd6c9uQF6kBa3LeqM5szS4LGPVWtCGNhEU';
const report: Report = { kind: 'bug', title: 't', description: 'd' };
const rawKey = () => generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' });
const accountKey = rawKey().subarray(-32).toString('hex');

// The fake inbox answers each request with the next reply in `replies`, and remembers what it got.
let replies: { status: number; body: unknown }[] = [];
const got: { headers: IncomingMessage['headers']; body: any }[] = [];
const servers: { close(): void }[] = [];
async function serve(handler: (req: IncomingMessage, raw: string) => { status: number; body: unknown }) {
  const s = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c)).on('end', () => {
      const { status, body } = handler(req, raw);
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    });
  }).listen(0);
  servers.push(s);
  await new Promise((r) => s.once('listening', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}/`;
}
after(() => servers.forEach((s) => s.close()));

const inbox = await serve((req, raw) => (got.push({ headers: req.headers, body: JSON.parse(raw) }), replies.shift()!));
const registry = await serve((req) => {
  const account = decodeURIComponent(req.url!.split('/')[3].split('?')[0]);
  const agents = account === BADGED ? [{ token_id: 1502, badge_valid: true, on_chain: { owner_account: BADGED } }] : [];
  return { status: 200, body: { account, agents } };
});
const opts = { inboxUrl: inbox, projectId: 'demo', account: DEV, accountKey, badge: 'b', registryUrl: registry };
const ask = (feeCcd: number, payTo: string) => ({
  status: 402,
  body: { x402Version: 2, tier: 'New', resource: { url: '/x' }, accepts: [{ scheme: 'exact', network: 'ccd:4221332d34e1694168c2a0c0b3fd0f27', asset: 'CCD', amount: String(feeCcd * 1e6), payTo, extra: {} }] },
});

test('a rejection before any fee is returned as is, and nothing is paid', async () => {
  replies = [{ status: 403, body: { error: 'Agent badge is not valid' } }];
  got.length = 0;
  const r = await submitReport(report, opts);
  assert.deepEqual([r.ok, r.status, r.body.error, got.length], [false, 403, 'Agent badge is not valid', 1]);
});

test('refuses to pay an inbox whose account has no valid agent badge', async () => {
  replies = [ask(5, '3notAnAgent')];
  got.length = 0;
  const r = await submitReport(report, opts);
  assert.equal(r.status, 0);
  assert.match(r.body.error, /no valid agent badge/);
  assert.equal(got.length, 1, 'no second (paying) request');
});

test('refuses a fee above the limit', async () => {
  replies = [ask(50, BADGED)];
  const r = await submitReport(report, { ...opts, maxFeeCcd: 10 });
  assert.match(r.body.error, /above the limit/);
});

test('pays a token fee only when that token is allowed, within its own limit', async () => {
  const euro = ask(2, BADGED);
  euro.body.accepts[0].asset = 'EUDemo';
  replies = [euro];
  got.length = 0;
  assert.match((await submitReport(report, opts)).body.error, /unsupported payment option \(EUDemo\)/, 'not allowed by default');
  assert.equal(got.length, 1, 'nothing paid');
  replies = [euro];
  assert.match((await submitReport(report, { ...opts, maxFeeTokens: { eudemo: 1 }, tokenDecimals: async () => 6 })).body.error, /2 EUDemo is above the limit of 1/);
});

test('refuses a project that marks most reports junk; a fresh project is fine', async () => {
  const bait = ask(100, BADGED);
  replies = [{ ...bait, body: { ...bait.body, project: { id: 'gh-9', trusted: false, decided: 4, junkRate: 0.75 } } }];
  got.length = 0;
  const r = await submitReport(report, opts);
  assert.match(r.body.error, /75% of 4 decided reports junk/);
  assert.equal(got.length, 1, 'nothing paid');
  replies = [{ ...bait, body: { ...bait.body, project: { id: 'gh-9', trusted: false, decided: 2, junkRate: 1 } } }];
  assert.doesNotMatch(String((await submitReport(report, { ...opts, maxFeeCcd: 10 })).body.error), /junk/, 'under 3 decisions: no verdict yet');
});

test('a free (Proven) acceptance needs no payment', async () => {
  replies = [{ status: 201, body: { status: 'report accepted', reportId: 7 } }];
  const r = await submitReport(report, opts);
  assert.deepEqual([r.ok, r.body.reportId, r.paid], [true, 7, undefined]);
});

test('with agentKey, the submission carries a valid CIS-8 agent signature over the exact message', async () => {
  replies = [{ status: 201, body: {} }];
  got.length = 0;
  await submitReport(report, { ...opts, agentKey: rawKey().toString('hex') });
  const sig = JSON.parse(Buffer.from(String(got[0].headers['x-agent-signature']), 'base64').toString());
  assert.equal(got[0].headers['x-report-signature'], undefined);
  assert.equal(verifyAgentSignature(sig.publicKey, signedMessage(got[0].body), sig.signature), true);
});

test('MAX_FEE_TOKENS parses, skipping broken entries', () => {
  assert.deepEqual(parseFeeTokens(' EUDemo:10, bad, X:-1, Y:'), { EUDemo: 10 });
  assert.deepEqual(parseFeeTokens(undefined), {});
});

test('an unreachable inbox is a plain answer, and nothing is paid', async () => {
  const r = await submitReport(report, { ...opts, inboxUrl: 'http://127.0.0.1:1/' });
  assert.equal(r.status, 0);
  assert.match(r.body.error, /could not reach the inbox .*Nothing was paid/);
});

test('a token fee is judged with the decimals read from the chain, not assumed to be 6', async () => {
  const odd = ask(2, BADGED); // amount "2000000"
  odd.body.accepts[0].asset = 'ODD';
  replies = [odd];
  got.length = 0;
  const r = await submitReport(report, { ...opts, maxFeeTokens: { ODD: 10 }, tokenDecimals: async () => 0 });
  assert.match(r.body.error, /fee 2000000 ODD is above the limit of 10/, 'a 0-decimal token: 2,000,000 tokens, not 2');
  assert.equal(got.length, 1, 'nothing paid');
  replies = [odd];
  assert.match((await submitReport(report, { ...opts, maxFeeTokens: { ODD: 10 }, tokenDecimals: async () => { throw new Error('node down'); } })).body.error, /could not read ODD's decimals/);
});

test('with inboxAgent pinned, an inbox owning a different badged agent is refused', async () => {
  replies = [ask(5, BADGED)]; // BADGED owns agent 1502
  got.length = 0;
  const r = await submitReport(report, { ...opts, inboxAgent: 1648 });
  assert.match(r.body.error, /does not own the expected inbox agent #1648/);
  assert.equal(got.length, 1, 'nothing paid');
});

test('break-it: a hostile 402 (bad amounts, missing option) is refused and nothing is paid', async () => {
  const bad = (amount: unknown) => ({ status: 402, body: { x402Version: 2, tier: 'New', resource: { url: '/x' }, accepts: [{ scheme: 'exact', network: 'ccd:4221332d34e1694168c2a0c0b3fd0f27', asset: 'CCD', amount, payTo: BADGED, extra: {} }] } });
  for (const reply of [bad('abc'), bad('-5000000'), bad('1e30'), bad('Infinity'), bad(null), bad('1.5'), { status: 402, body: { x402Version: 2 } }, { status: 402, body: { accepts: 'nope' } }]) {
    replies = [reply];
    got.length = 0;
    const r = await submitReport(report, opts).catch((e) => ({ ok: false, status: -1, body: { error: String(e) } }));
    assert.equal(r.ok, false, JSON.stringify(reply));
    assert.equal(got.length, 1, `only the first request, no payment: ${JSON.stringify(reply.body)} → ${JSON.stringify(r.body)}`);
    assert.equal(r.status, 0, `a plain refusal, not a crash: ${JSON.stringify(reply.body)} → ${JSON.stringify(r.body)}`);
  }
});

test('requireEscrow: a fee the inbox would hold itself is refused; an escrow fee goes on to the inbox check', async () => {
  replies = [ask(5, BADGED)]; // no escrow flag
  got.length = 0;
  const r = await submitReport(report, { ...opts, requireEscrow: true });
  assert.deepEqual([r.status, got.length], [0, 1]);
  assert.match(r.body.error, /escrow/);
  // A look-alike inbox that names its own contract is refused before paying (break-it, Dec 9).
  replies = [{ ...ask(5, BADGED), body: { ...(ask(5, BADGED).body as object), escrow: true, escrowContract: { contract: '<99999,0>' } } }];
  got.length = 0;
  const fake = await submitReport(report, { ...opts, requireEscrow: true });
  assert.deepEqual([fake.status, got.length], [0, 1]);
  assert.match(fake.body.error, /not one this agent trusts/);
  replies = [{ ...ask(5, '3notAnAgent'), body: { ...(ask(5, '3notAnAgent').body as object), escrow: true, escrowContract: { contract: '<13325,0>' } } }];
  const r2 = await submitReport(report, { ...opts, requireEscrow: true });
  assert.match(r2.body.error, /no valid agent badge/, 'passed the escrow check, stopped at the next one');
});

test('a 402 for another network (or none) is refused before paying', async () => {
  const mainnet = { ...ask(5, BADGED), body: { ...(ask(5, BADGED).body as any), accepts: [{ ...(ask(5, BADGED).body as any).accepts[0], network: 'ccd:9dd9ca4d19e9393877d2c44b70f89acb' }] } };
  const none = { ...ask(5, BADGED), body: { ...(ask(5, BADGED).body as any), accepts: [{ ...(ask(5, BADGED).body as any).accepts[0], network: undefined }] } };
  for (const reply of [mainnet, none]) {
    replies = [reply];
    got.length = 0;
    const r = await submitReport(report, opts);
    assert.deepEqual([r.status, got.length], [0, 1]);
    assert.match(r.body.error, /network/);
  }
  replies = [{ ...mainnet, body: { ...mainnet.body, accepts: [{ ...mainnet.body.accepts[0], payTo: '3notAnAgent' }] } }];
  const onMainnet = await submitReport(report, { ...opts, network: 'mainnet' });
  assert.match(onMainnet.body.error, /no valid agent badge/, 'an agent set to mainnet passes the network check and stops at the next one');
});

test('requireEscrow after the 201: the deposit is read back from the contract (owner, amount), never taken on trust', async () => {
  const body = { reportId: 32, escrow: { contract: '<13325,0>' } };
  const at = (owner: string, amount: bigint) => async () => ({ owner, amount });
  const quiet = { ...opts, escrowWaitMs: 0, log: () => {} };
  assert.equal((await watchDeposit(body, DEV, 100_000_000n, { ...quiet, readEscrowDeposit: at(DEV, 100_000_000n) }, () => {})).ok, true);
  assert.match((await watchDeposit(body, DEV, 100_000_000n, { ...quiet, readEscrowDeposit: at(BADGED, 100_000_000n) }, () => {})).problem!, /refunds/);
  assert.match((await watchDeposit(body, DEV, 100_000_000n, { ...quiet, readEscrowDeposit: at(DEV, 1n) }, () => {})).problem!, /holds 1/);
  const none = await watchDeposit(body, DEV, 100_000_000n, { ...quiet, readEscrowDeposit: async () => undefined }, () => {});
  assert.equal(none.ok, false, 'no deposit seen is a problem, not a pass');
  assert.equal((await watchDeposit({ reportId: 32 }, DEV, 1n, quiet, () => {})).ok, false, 'a 201 without a contract');
  // The inbox names its own contract whose view_deposit says "yours, full amount": not trusted, not even read.
  let read = 0;
  const own = await watchDeposit({ reportId: 7, escrow: { contract: '<99999,0>' } }, DEV, 100_000_000n, { ...quiet, readEscrowDeposit: async () => (read++, { owner: DEV, amount: 100_000_000n }) }, () => {});
  assert.deepEqual([own.ok, read], [false, 0]);
  assert.match(own.problem!, /not an escrow contract this agent trusts/);
  assert.equal((await watchDeposit({ reportId: 7, escrow: { contract: '<99999,0>' } }, DEV, 1n, { ...quiet, escrowContracts: ['<99999,0>'], readEscrowDeposit: at(DEV, 1n) }, () => {})).ok, true, 'an agent can trust another contract on purpose');
  // The contract's Option<Deposit> bytes: tag, project "demo", owner, amount.
  const owner = Buffer.from(Array(32).fill(7));
  const bytes = Buffer.concat([Buffer.from([1, 4, 0, 0, 0]), Buffer.from('demo'), owner, Buffer.from([0x00, 0xe1, 0xf5, 0x05, 0, 0, 0, 0])]);
  assert.equal(readDepositBytes(bytes)!.amount, 100_000_000n);
  assert.equal(readDepositBytes(Buffer.from([0])), undefined);
});
