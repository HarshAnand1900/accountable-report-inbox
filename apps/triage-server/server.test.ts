// Integration tests: start the real server as a child process, with a fake facilitator in place of Concordium's.
// No testnet, keys or CCD needed. Run: node --test apps/triage-server/server.test.ts
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';

const PAY_TO = '3fakePayToAccount';
const API_KEY = 'test-key';

// What the fake facilitator answers, and what it was asked. Reset before every test.
let verifyReply: Record<string, unknown> = {};
let settleReply: Record<string, unknown> = {};
let seen: { path: string; apiKey?: string; body?: any }[] = []; // the server's startup call to /supported lands here before any test

let facilitator: Server;
let triage: ChildProcess;
let base: string;

before(async () => {
  facilitator = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ path: req.url!, apiKey: req.headers['x-api-key'] as string, body: raw ? JSON.parse(raw) : undefined });
      const reply =
        req.url === '/supported' ? { kinds: [{ extra: { feePayer: 'fakeFeePayer' } }] }
        : req.url === '/verify' ? verifyReply
        : settleReply;
      res.setHeader('Content-Type', 'application/json').end(JSON.stringify(reply));
    });
  }).listen(0, '127.0.0.1');
  await once(facilitator, 'listening');
  const facilitatorUrl = `http://127.0.0.1:${(facilitator.address() as AddressInfo).port}/`;

  const port = 3900 + Math.floor(Math.random() * 90);
  base = `http://127.0.0.1:${port}`;
  triage = spawn('node', ['apps/triage-server/src/server.ts'], {
    env: { ...process.env, PORT: String(port), PAY_TO_ACCOUNT: PAY_TO, X402_FACILITATOR_URL: facilitatorUrl, X402_FACILITATOR_API_KEY: API_KEY },
  });
  // Wait until the server says it is listening (or fail with its error output).
  await new Promise<void>((resolve, reject) => {
    let log = '';
    triage.stdout!.on('data', (d) => { log += d; if (log.includes('listening')) resolve(); });
    triage.stderr!.on('data', (d) => (log += d));
    triage.on('exit', () => reject(new Error(`server exited early:\n${log}`)));
  });
});

after(() => {
  triage?.kill();
  facilitator?.close();
});

beforeEach(() => {
  seen = [];
  verifyReply = { isValid: true, payer: 'payerAccount' };
  settleReply = { success: true, payer: 'payerAccount', transaction: 'abc123', network: 'ccd:test' };
});

const post = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}/reports`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

const newOwner = { ownerAccount: 'acc1', validCount: 0, junkCount: 0 };
// A syntactically valid payment header; the fake facilitator decides if it is "valid".
const payment = { 'PAYMENT-SIGNATURE': Buffer.from(JSON.stringify({ fake: true })).toString('base64') };

test('GET /health says ok', async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'ok' });
});

test('missing fields give 400', async () => {
  assert.equal((await post({})).status, 400);
});

test('wrong field types give 400', async () => {
  assert.equal((await post({ ownerAccount: 123})).status, 400);
});

test('new owner without payment gets 402 asking 5 CCD to the triage account', async () => {
  const res = await post(newOwner);
  assert.equal(res.status, 402);
  const { accepts } = await res.json();
  assert.equal(accepts[0].amount, '5000000');
  assert.equal(accepts[0].payTo, PAY_TO);
  assert.equal(accepts[0].extra.feePayer, 'fakeFeePayer');
});

test('owner claiming a good record still pays 5 CCD', async () => {
  const res = await post({ ...newOwner, validCount: 10});
  assert.equal((await res.json()).accepts[0].amount, '5000000');
});

test('garbage payment header gives 400', async () => {
  const res = await post(newOwner, { 'PAYMENT-SIGNATURE': '!!!not-base64-json' });
  assert.equal(res.status, 400);
});

test('payment the facilitator rejects gives 402 with the reason', async () => {
  verifyReply = { isValid: false, invalidReason: 'bad_signature' };
  const res = await post(newOwner, payment);
  assert.equal(res.status, 402);
  assert.equal((await res.json()).reason, 'bad_signature');
  assert.ok(!seen.some((s) => s.path === '/settle'), 'must not settle an invalid payment');
});

test('payment that verifies but fails to settle gives 402', async () => {
  settleReply = { success: false, errorReason: 'insufficient_funds' };
  const res = await post(newOwner, payment);
  assert.equal(res.status, 402);
  assert.equal((await res.json()).reason, 'insufficient_funds');
});

test('valid payment gives 201 with the transaction hash', async () => {
  const res = await post(newOwner, payment);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.transaction, 'abc123');
  assert.equal(body.payer, 'payerAccount');
});

test('facilitator is asked to verify and settle the same requirements we issued, with the API key', async () => {
  await post(newOwner, payment);
  const verify = seen.find((s) => s.path === '/verify')!;
  const settle = seen.find((s) => s.path === '/settle')!;
  assert.equal(verify.apiKey, API_KEY);
  assert.equal(verify.body.paymentRequirements.amount, '5000000');
  assert.equal(verify.body.paymentRequirements.payTo, PAY_TO);
  assert.deepEqual(settle.body.paymentRequirements, verify.body.paymentRequirements);
});
