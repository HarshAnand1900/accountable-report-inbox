// Integration tests for the whole report flow, over real HTTP, with fake chain / registry / facilitator.
// No testnet, keys or CCD needed. Run from the repo root: node --test apps/triage-server/test/
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign as cryptoSign } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { after, beforeEach, test } from 'node:test';
import { createApp, sha256 } from '../src/app.ts';
import { escrowParams, type Chain } from '../src/chain.ts';
import { openDb, type Db } from '../src/db.ts';
import type { BadgeVerdict } from '../src/registry.ts';
import { disputeBytes, signedMessage, type Report, type Submission } from '../../../packages/shared/submission.ts';
import { evmSign } from '../../reporter-agent/src/submit-report.ts';
import { judgeDemo } from '../src/judges.ts';
import { anchorBytes } from '../src/payouts.ts';

const PAY_TO = '3triageAccount';
const KEEP = '3publicGoodAccount';
const DEV = '4devOwner';
const SPAMMER = '3spamOwner';
const TOKEN = 'maintainer-token';

// ---- fakes -------------------------------------------------------------------------------------------------
const badges: Record<string, BadgeVerdict | null> = {};
let verifyReply: any, settleReply: any, onChainPayer: string | null;
let onChainMicro: number | null = null; // amount the fake on-chain payment carries (null = exactly the asked fee)
let sent: { kind: 'transfer' | 'anchor'; hash: string; to?: string; micro?: number; memo?: string; asset?: string; data?: string; sender?: string }[] = [];
let failNextSubmit = false;
let rejectNextOnChain = false; // the next transfer is included on-chain but fails
const rejectedTx = new Set<string>();
let clock = Date.now();
const keyOwners: Record<string, { owner: string; agentId: number | null }> = {}; // fake CIS-8 registry: key -> owner + agent
let keyRegistryDown = false;
let lastKeyQuery: { namespace: string; keyType: string } | null = null;
let txCounter = 0;
let lastDeps: Parameters<typeof createApp>[0];
let issued: { holderId: string; attrs: any }[] = []; // credentials the fake web3id-issuer signed
let credTx: 'finalized' | 'failed' = 'finalized'; // how the fake chain ends the issuer's registration
let issueGate: Promise<void> | null = null; // holds the fake issuer, to send claims in parallel

const fakeChain: Chain = {
  findPayment: async (_h, want) => (onChainPayer ? { payer: onChainPayer, microCcd: onChainMicro ?? Number(want.amount) } : null),
  // A "signature" here is { by, msg }: valid when it names the account and the exact message.
  verifySignature: async (account, message, sig: any) => sig?.by === account && sig?.msg === message,
  prepareTransfer: async (to, micro, memo, asset = 'CCD') => {
    const hash = (++txCounter).toString(16).padStart(64, '0');
    return { hash, submit: async () => { if (failNextSubmit) { failNextSubmit = false; throw new Error('node unreachable'); } if (rejectNextOnChain) { rejectNextOnChain = false; rejectedTx.add(hash); return; } sent.push({ kind: 'transfer', hash, to, micro, memo, asset }); } };
  },
  prepareAnchor: async (data) => {
    const hash = (++txCounter).toString(16).padStart(64, '0');
    return { hash, submit: async () => void sent.push({ kind: 'anchor', hash, data: Buffer.from(data).toString('utf8') }) };
  },
  txState: async (hash) => (rejectedTx.has(hash) ? 'failed' : hash === 'f'.repeat(64) ? credTx : sent.some((s) => s.hash === hash) ? 'finalized' : 'unknown'),
  readAnchor: async (hash) => {
    const down = nodeDown.get(hash) ?? 0;
    if (down > 0) { nodeDown.set(hash, down - 1); throw Object.assign(new Error('502'), { code: 'UNAVAILABLE' }); }
    const a = sent.find((s) => s.hash === hash && s.kind === 'anchor');
    return a ? { sender: a.sender ?? anchorSender, data: Buffer.from(a.data!, 'utf8') } : null;
  },
};
let anchorSender = PAY_TO; // who the fake chain says sent each anchor
const nodeDown = new Map<string, number>(); // anchor hash → how many reads fail with a node error
let events: string[] = []; // what adapters (e.g. GitHub) were told

let db: Db;
let base: string;
let expireOld: () => Promise<number[]>;
let app: ReturnType<typeof createApp>['app'];
const servers: { close(): void }[] = [];

beforeEach(async () => {
  db = openDb(':memory:');
  db.addProject('demo', 'Demo library');
  Object.assign(badges, {
    devBadge: { valid: true, ownerAccount: DEV, agentId: 1565, issues: [], via: 'mcp' },
    spamBadge: { valid: true, ownerAccount: SPAMMER, agentId: 1600, issues: [], via: 'mcp' },
    noCardBadge: { valid: false, ownerAccount: DEV, agentId: 1566, issues: ['no agent_uri set on chain'], via: 'mcp' },
    downBadge: null,
  });
  verifyReply = { isValid: true, payer: DEV };
  settleReply = { success: true, payer: DEV, transaction: 'a'.repeat(64) };
  onChainPayer = DEV;
  onChainMicro = null;
  sent = [];
  issued = [];
  failNextSubmit = false;
  rejectNextOnChain = false;
  clock = Date.now();
  credTx = 'finalized';
  issueGate = null;
  const made = createApp(lastDeps = {
    db,
    chain: fakeChain,
    checkBadge: async (b) => (b in badges ? badges[b] : { valid: false, ownerAccount: null, agentId: null, issues: ['not found'], via: 'rest' }),
    ownerOfKey: async ({ namespace, keyType, publicKeyHex }) => {
      if (keyRegistryDown) throw new Error('down');
      lastKeyQuery = { namespace, keyType };
      return keyOwners[publicKeyHex] ?? null;
    },
    facilitator: { verify: async () => verifyReply, settle: async () => settleReply },
    config: { payTo: PAY_TO, network: 'ccd:test', feePayer: 'sponsor', adminToken: TOKEN, keepAccount: KEEP, explorer: 'https://x', payoutWaitMs: 0, trustedProjects: ['demo'], euroToken: 'EUDemo', demoProject: { id: 'judge-demo', account: DEV } },
    now: () => clock,
    onEvent: (e) => void events.push(`${e.type}:${e.report.id}:${e.report.status}`),
    sessionProjects: (req) => (req.header('Cookie') === 'session=demo-maintainer' ? ['demo'] : []),
    // Fake ID proofs: a "presentation" is valid when it says `proof-of:<account>:<challenge>`.
    ownsAgent: async (a) => a !== 'noAgentOwner',
    credentials: {
      registry: { index: 9, subindex: 0 },
      network: 'testnet',
      issue: async (holderId, attrs) => (await issueGate, issued.push({ holderId, attrs }), { txHash: 'f'.repeat(64), credential: { proof: { sig: 'x' }, randomness: { validReports: 'r' } } }),
    },
    identity: {
      statements: async () => [{ idQualifier: { type: 'cred', issuers: [0] }, statement: [{ type: 'AttributeInRange', attributeTag: 'dob', lower: '18000101', upper: '20081202' }] }] as any,
      verify: async (account, challenge, _expected, p) => (p === `proof-of:${account}:${challenge}` ? { issuer: 0 } : { error: 'The proof did not verify' }),
      // V1: the fake anchors through the real route's anchor function (the fake chain), like the SDK would.
      requestV1: async (claim, site, anchor) => ({ type: 'ConcordiumVerificationRequestV1', claim, site, transactionRef: await anchor(new Uint8Array([1])) }) as any,
      // "…|<doc no>" also reveals a document (the 'person' claim).
      verifyV1: async (account, request: any, p, anchor) => {
        const [proof, docNo] = p.split('|');
        if (proof !== `v1-proof-of:${account}:${request.transactionRef}`) return { error: 'The proof did not verify' };
        return { issuer: 0, auditTx: await anchor(new Uint8Array([2])), revealed: docNo ? { idDocIssuer: 'FI', idDocType: '1', idDocNo: docNo } : {} };
      },
    },
  });
  expireOld = made.expireOld;
  app = made.app;
  const server = made.app.listen(0);
  servers.push(server);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => servers.forEach((s) => s.close()));

// ---- helpers -----------------------------------------------------------------------------------------------
const securityReport: Report = { kind: 'security', title: 'Heap overflow in parse()', description: 'Steps to reproduce...', severity: 'high' };

function submission(over: Partial<Submission> = {}): Submission {
  return { projectId: 'demo', ownerAccount: DEV, badge: 'devBadge', report: securityReport, nonce: randomUUID(), expiresAt: clock + 5 * 60_000, ...over };
}
const sign = (s: Submission, by = s.ownerAccount) => Buffer.from(JSON.stringify({ by, msg: signedMessage(s) })).toString('base64');
const payment = Buffer.from(JSON.stringify({ fake: true })).toString('base64');

async function submit(s: Submission, { pay = false, sig = sign(s), path = '/projects/demo/reports', extra = {} as object } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Report-Signature': sig };
  if (pay) headers['PAYMENT-SIGNATURE'] = payment;
  const res = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify({ ...s, ...extra }) });
  return { status: res.status, body: await res.json() };
}
const admin = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
async function decide(id: number, decision?: string, extra: object = {}) {
  const res = await fetch(`${base}/reports/${id}/decision`, { method: 'POST', headers: admin, body: JSON.stringify({ decision, ...extra }) });
  return { status: res.status, body: await res.json() };
}
async function paidReport(s = submission()) {
  const r = await submit(s, { pay: true });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.reportId as number;
}

// ---- checkpoint 1: identity and basic checks, before any payment --------------------------------------------
test('health', async () => {
  const h = await (await fetch(`${base}/health`)).json();
  assert.equal(h.status, 'ok');
  assert.match(h.commit, /^[0-9a-f]{7,}$/);
});

test('unknown project gives 404', async () => {
  assert.equal((await submit(submission(), { path: '/projects/nope/reports' })).status, 404);
});

test('missing or malformed fields give 400 and are never charged', async () => {
  assert.equal((await submit({ ...submission(), badge: undefined as any })).status, 400);
  assert.equal((await submit(submission({ report: { ...securityReport, kind: 'spam' as any } }))).status, 400);
  assert.equal((await submit(submission({ report: { ...securityReport, severity: undefined } }))).status, 400, 'security needs severity');
  assert.equal((await submit(submission({ report: { kind: 'bug', title: 'x', description: 'y' } }))).status, 402, 'bug without severity is fine');
  assert.equal((await submit(submission({ report: { ...securityReport, title: 'x'.repeat(201) } }))).status, 400);
  assert.equal((await submit(submission({ nonce: 'short' }))).status, 400);
  const notJson = await fetch(`${base}/projects/demo/reports`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
  assert.equal(notJson.status, 400);
  assert.ok(!(await notJson.text()).includes('node_modules'), 'no stack trace in the answer');
});

test('expired or far-future submissions are refused', async () => {
  assert.equal((await submit(submission({ expiresAt: clock - 1 }))).status, 401);
  assert.equal((await submit(submission({ expiresAt: clock + 60 * 60_000 }))).status, 400);
});

test('missing, wrong or tampered signatures give 401', async () => {
  const s = submission();
  assert.equal((await submit(s, { sig: '' })).status, 401);
  assert.equal((await submit(s, { sig: sign(s, SPAMMER) })).status, 401, 'signed by someone else');
  const tampered = { ...s, report: { ...securityReport, title: 'changed after signing' } };
  assert.equal((await submit(tampered, { sig: sign(s) })).status, 401, 'content changed after signing');
});

// CIS-8: the agent signs with its own ed25519 key (real crypto); the fake registry says which account owns the key.
function agentKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
  const header = (s: Submission) =>
    Buffer.from(JSON.stringify({ publicKey: pub, signature: cryptoSign(null, Buffer.from(signedMessage(s)), privateKey).toString('hex') })).toString('base64');
  return { pub, header };
}
async function submitAsAgent(s: Submission, header: string) {
  const res = await fetch(`${base}/projects/demo/reports`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Signature': header }, body: JSON.stringify(s) });
  return { status: res.status, body: await res.json() };
}

test('CIS-8: a submission signed by an agent key linked to the owner gets the 402 fee', async () => {
  const k = agentKey();
  keyOwners[k.pub] = { owner: DEV, agentId: 1565 };
  const s = submission();
  assert.equal((await submitAsAgent(s, k.header(s))).status, 402);
});

test('CIS-8: unlinked key, key of another owner or another agent, bad signature, registry down', async () => {
  const k = agentKey();
  let s = submission();
  assert.equal((await submitAsAgent(s, k.header(s))).status, 403, 'key not linked to anyone');
  keyOwners[k.pub] = { owner: SPAMMER, agentId: 1600 };
  s = submission();
  assert.equal((await submitAsAgent(s, k.header(s))).status, 403, 'key linked to another account');
  keyOwners[k.pub] = { owner: DEV, agentId: 1566 };
  s = submission();
  assert.equal((await submitAsAgent(s, k.header(s))).status, 403, "Dev's key, but it is another of Dev's agents' key");
  keyOwners[k.pub] = { owner: DEV, agentId: 1565 };
  s = submission();
  assert.equal((await submitAsAgent({ ...s, report: { ...securityReport, title: 'changed' } }, k.header(s))).status, 401, 'tampered');
  keyRegistryDown = true;
  try {
    s = submission();
    assert.equal((await submitAsAgent(s, k.header(s))).status, 503, 'fail closed');
  } finally {
    keyRegistryDown = false;
  }
});

// CIS-8 with an Ethereum key: same checks, looked up as secp256k1 under its eip155 namespace.
function evmAgent(namespace?: string) {
  const priv = Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(32))).toString('hex');
  const pub = evmSign(priv, 'x').publicKey;
  const header = (s: Submission, extra: object = {}) => {
    const { signature } = evmSign(priv, signedMessage(s));
    return Buffer.from(JSON.stringify({ scheme: 'ethereum-personal-sign', namespace, publicKey: pub, signature, ...extra })).toString('base64');
  };
  return { pub, header };
}

test('CIS-8 Ethereum key: linked to the owner and this agent gets the 402; looked up as secp256k1 on eip155', async () => {
  const k = evmAgent('eip155:8453');
  keyOwners[k.pub] = { owner: DEV, agentId: 1565 };
  const s = submission();
  assert.equal((await submitAsAgent(s, k.header(s))).status, 402);
  assert.deepEqual(lastKeyQuery, { namespace: 'eip155:8453', keyType: 'secp256k1-uncompressed' });
  const d = evmAgent();
  keyOwners[d.pub] = { owner: DEV, agentId: 1565 };
  const s2 = submission();
  assert.equal((await submitAsAgent(s2, d.header(s2))).status, 402);
  assert.equal(lastKeyQuery?.namespace, 'eip155:84532', 'default namespace: Base Sepolia');
});

test('CIS-8 Ethereum key: unlinked, other owner, other agent, tampered, bad namespace, scheme mix-up', async () => {
  const k = evmAgent();
  let s = submission();
  assert.equal((await submitAsAgent(s, k.header(s))).status, 403, 'not linked');
  keyOwners[k.pub] = { owner: SPAMMER, agentId: 1600 };
  s = submission();
  assert.equal((await submitAsAgent(s, k.header(s))).status, 403, 'linked to another account');
  keyOwners[k.pub] = { owner: DEV, agentId: 1566 };
  s = submission();
  assert.equal((await submitAsAgent(s, k.header(s))).status, 403, "another of Dev's agents' key");
  keyOwners[k.pub] = { owner: DEV, agentId: 1565 };
  s = submission();
  assert.equal((await submitAsAgent({ ...s, report: { ...securityReport, title: 'changed' } }, k.header(s))).status, 401, 'tampered');
  s = submission();
  assert.equal((await submitAsAgent(s, k.header(s, { namespace: 'solana:x' }))).status, 400, 'namespace must be eip155');
  s = submission();
  assert.equal((await submitAsAgent(s, k.header(s, { scheme: undefined }))).status, 401, 'an Ethereum signature is not an ed25519 one');
});

test('registry down: refuse with 503 (fail closed)', async () => {
  assert.equal((await submit(submission({ badge: 'downBadge' }))).status, 503);
});

test('invalid badge gives 403 with the registry issues', async () => {
  const r = await submit(submission({ badge: 'noCardBadge' }));
  assert.equal(r.status, 403);
  assert.deepEqual(r.body.issues, ['no agent_uri set on chain']);
  assert.equal((await submit(submission({ badge: 'unknownBadge' }))).status, 403);
});

test("someone else's badge gives 403 (spammer borrowing Dev's badge)", async () => {
  const r = await submit(submission({ ownerAccount: SPAMMER, badge: 'devBadge' }));
  assert.equal(r.status, 403);
  assert.match(r.body.error, /does not belong/);
});

test('verified new owner gets 402 asking 100 CCD; claimed counts in the body are ignored', async () => {
  const r = await submit(submission(), { extra: { validCount: 10, junkCount: 0 } });
  assert.equal(r.status, 402);
  assert.equal(r.body.tier, 'New');
  assert.equal(r.body.accepts[0].amount, '100000000');
  assert.equal(r.body.accepts[0].payTo, PAY_TO);
  assert.equal(r.body.accepts[0].extra.feePayer, 'sponsor');
  assert.deepEqual(r.body.project, { id: 'demo', trusted: true, decided: 0, junkRate: null }, 'the project record, before paying');
});

// ---- checkpoint 2: payment ------------------------------------------------------------------------------------
test('facilitator rejects the payment: 402 with the reason', async () => {
  verifyReply = { isValid: false, invalidReason: 'bad_signature' };
  const r = await submit(submission(), { pay: true });
  assert.equal(r.status, 402);
  assert.equal(r.body.reason, 'bad_signature');
});

test('payment from a different account than the owner gives 403', async () => {
  verifyReply = { isValid: true, payer: SPAMMER };
  assert.equal((await submit(submission(), { pay: true })).status, 403);
});

test('settle failure gives 402 and stores nothing', async () => {
  settleReply = { success: false, errorReason: 'insufficient_funds' };
  assert.equal((await submit(submission(), { pay: true })).status, 402);
  assert.equal(db.projectReports('demo').length, 0);
});

test('valid payment: 201, report stored IN_QUEUE with fee and payment tx', async () => {
  const id = await paidReport();
  const r = db.report(id)!;
  assert.equal(r.status, 'IN_QUEUE');
  assert.equal(r.fee_micro, 100_000_000);
  assert.equal(r.payer, DEV);
  assert.equal(r.agent_id, 1565);
  assert.equal(r.payment_tx, 'a'.repeat(64));
});

test('the same signed submission cannot be used twice', async () => {
  const s = submission();
  await paidReport(s);
  assert.equal((await submit(s, { pay: true })).status, 409);
});

test('New tier: only 1 open report at a time (429)', async () => {
  await paidReport();
  settleReply = { ...settleReply, transaction: 'b'.repeat(64) };
  assert.equal((await submit(submission(), { pay: true })).status, 429);
});

test('facilitator settle bug: accepted when the chain shows the payment', async () => {
  settleReply = { success: false, errorReason: 'finalization_failed: transaction not found.', transaction: 'c'.repeat(64) };
  const r = await submit(submission(), { pay: true });
  assert.equal(r.status, 201);
  assert.equal(r.body.how, 'x402 (confirmed on-chain)');
});

test('confirm route: accepts a known on-chain payment once, only from the owner', async () => {
  const path = '/projects/demo/reports/confirm';
  assert.equal((await submit(submission(), { path, extra: { transaction: 'nothex' } })).status, 400);
  onChainPayer = SPAMMER;
  assert.equal((await submit(submission(), { path, extra: { transaction: 'd'.repeat(64) } })).status, 403);
  onChainPayer = DEV;
  const ok = await submit(submission(), { path, extra: { transaction: 'd'.repeat(64) } });
  assert.equal(ok.status, 201);
  await decide(ok.body.reportId, 'valid'); // frees the New tier's one open slot, so the next check is the payment
  assert.equal((await submit(submission(), { path, extra: { transaction: 'd'.repeat(64) } })).status, 409);
});

test('confirm route: a parallel request using the same payment first gets a clean 409, not a 500', async () => {
  // The parallel winner stores the payment while this request reads the chain (between its check and its write).
  const racing = createApp({ ...lastDeps, chain: { ...fakeChain, findPayment: async (tx: string, req: any) => { const p = await fakeChain.findPayment(tx, req); db.markPaymentUsed(tx); return p; } } }).app.listen(0);
  servers.push(racing);
  await new Promise((r) => racing.once('listening', r));
  const s = submission();
  const res = await fetch(`http://127.0.0.1:${(racing.address() as AddressInfo).port}/projects/demo/reports/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Report-Signature': sign(s) }, body: JSON.stringify({ ...s, transaction: 'd7'.repeat(32) }) });
  assert.equal(res.status, 409, await res.text());
  assert.equal(db.openReports(DEV, 'demo'), 0, 'nothing stored');
});

test('a project whose GitHub App was removed takes no reports, before any fee; installing again reopens it', async () => {
  const id = db.repoProject(555, 'maria/gone');
  db.closeRepoProject(555);
  const s = submission({ projectId: id });
  const res = await fetch(`${base}/projects/${id}/reports`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Report-Signature': sign(s) }, body: JSON.stringify(s) });
  assert.equal(res.status, 410);
  assert.equal((await (await fetch(`${base}/projects/${id}/stats`)).json()).closed, true);
  // A fee already paid on chain is still stored, so the 30-day refund returns it.
  onChainPayer = DEV;
  const late = submission({ projectId: id });
  const confirmed = await fetch(`${base}/projects/${id}/reports/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Report-Signature': sign(late) }, body: JSON.stringify({ ...late, transaction: 'e5'.repeat(32) }) });
  assert.equal(confirmed.status, 201, await confirmed.text());
  db.repoProject(555, 'maria/gone');
  assert.equal(db.project(id)!.closed, 0);
});

// ---- checkpoint 3: decisions, money, anchors, reputation -------------------------------------------------------
test('maintainer routes need the token', async () => {
  assert.equal((await fetch(`${base}/projects/demo/reports`)).status, 401);
  assert.equal((await fetch(`${base}/reports/1/decision`, { method: 'POST', headers: { Authorization: 'Bearer wrong' } })).status, 401);
});

test('valid: fee refunded to the payer, decision anchored, owner +1 valid', async () => {
  const id = await paidReport();
  const r = await decide(id, 'valid');
  assert.equal(r.status, 200);
  assert.equal(r.body.complete, true);
  assert.equal(r.body.report.status, 'ANCHORED');
  const [transfer, anchor] = sent;
  assert.deepEqual([transfer.kind, transfer.to, transfer.micro], ['transfer', DEV, 100_000_000]);
  assert.match(transfer.memo!, /refund report/);
  const rec = JSON.parse(anchor.data!.slice(3));
  assert.deepEqual([rec.r, rec.p, rec.a, rec.o, rec.d], [id, 'demo', 1565, DEV, 'valid']);
  assert.equal(rec.h, db.report(id)!.content_hash);
  assert.ok(!anchor.data!.includes('Heap overflow'), 'report content never goes on-chain');
  assert.deepEqual(db.ownerRecord(DEV), { validCount: 1, junkCount: 0, duplicateCount: 0 });
});

test('junk: fee goes to the public-good account, owner +1 junk', async () => {
  verifyReply.payer = settleReply.payer = SPAMMER;
  const id = await paidReport(submission({ ownerAccount: SPAMMER, badge: 'spamBadge' }));
  await decide(id, 'junk');
  assert.deepEqual([sent[0].to, sent[0].micro], [KEEP, 100_000_000]);
  assert.match(sent[0].memo!, /keep report/);
  assert.equal(db.ownerRecord(SPAMMER).junkCount, 1);
});

test('duplicate: names an earlier non-junk report in the project, refunded, no points, anchor carries the reference', async () => {
  const first = await paidReport();
  await decide(first, 'valid');
  settleReply = { ...settleReply, transaction: 'b'.repeat(64) };
  const id = await paidReport();
  for (const extra of [{}, { duplicateOf: id }, { duplicateOf: id + 1 }, { duplicateOf: '1' }, { duplicateOf: 99999 }]) {
    assert.equal((await decide(id, 'duplicate', extra)).status, 400, JSON.stringify(extra));
  }
  assert.equal(db.report(id)!.status, 'IN_QUEUE', 'nothing saved or paid');
  assert.equal((await decide(id, 'duplicate', { duplicateOf: first })).status, 200);
  assert.equal(sent.at(-2)!.to, DEV);
  assert.deepEqual(db.ownerRecord(DEV), { validCount: 1, junkCount: 0, duplicateCount: 1 });
  assert.equal(JSON.parse(sent.at(-1)!.data!.slice(3)).u, first);
});

test('duplicate of a junk report is refused', async () => {
  const first = await paidReport();
  await decide(first, 'junk');
  settleReply = { ...settleReply, transaction: 'b'.repeat(64) };
  const id = await paidReport();
  assert.equal((await decide(id, 'duplicate', { duplicateOf: first })).status, 400);
});

test('break-it (outside review): a duplicate of a report that is still open is refused, so it can never end up pointing at junk', async () => {
  const first = await paidReport();
  settleReply = { ...settleReply, transaction: 'b'.repeat(64) };
  verifyReply = { isValid: true, payer: SPAMMER };
  settleReply = { ...settleReply, payer: SPAMMER };
  const id = await paidReport(submission({ ownerAccount: SPAMMER, badge: 'spamBadge' }));
  const r = await decide(id, 'duplicate', { duplicateOf: first });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /decide that one first/);
  await decide(first, 'valid');
  assert.equal((await decide(id, 'duplicate', { duplicateOf: first })).status, 200);
});

test('decisions are idempotent: deciding again sends nothing new; a different decision is refused', async () => {
  const id = await paidReport();
  await decide(id, 'valid');
  const before = sent.length;
  assert.equal((await decide(id, 'valid')).status, 200);
  assert.equal(sent.length, before);
  assert.equal((await decide(id, 'junk')).status, 409);
  assert.equal(db.ownerRecord(DEV).validCount, 1, 'counted once');
});

test('interrupted refund: retry finishes it without paying twice', async () => {
  const id = await paidReport();
  failNextSubmit = true;
  const first = await decide(id, 'valid');
  assert.equal(first.status, 502);
  assert.equal(db.report(id)!.status, 'DECIDED');
  const savedHash = db.report(id)!.payout_tx;
  assert.ok(savedHash, 'hash saved before sending');

  const second = await decide(id);
  assert.equal(second.body.report.status, 'DECIDED', 'under 10 minutes: wait, the saved transaction might still arrive');
  assert.equal(sent.length, 0);

  clock += 11 * 60_000; // never seen for over 10 minutes: it was never sent, so send it now
  const third = await decide(id);
  assert.equal(third.body.report.status, 'ANCHORED');
  assert.equal(sent.filter((s) => s.kind === 'transfer').length, 1, 'refund sent exactly once');
});

test('node unavailable on a retry: the refund is not sent again', async () => {
  const id = await paidReport();
  failNextSubmit = true;
  await decide(id, 'valid'); // hash saved, send failed
  const orig = fakeChain.txState;
  fakeChain.txState = async () => { throw Object.assign(new Error('unavailable'), { code: 'UNAVAILABLE' }); };
  try {
    clock += 11 * 60_000;
    assert.equal((await decide(id)).status, 502, 'an outage stops the run instead of looking like "never sent"');
  } finally {
    fakeChain.txState = orig;
  }
  assert.equal(sent.filter((s) => s.kind === 'transfer').length, 0, 'no second refund');
});

test('if the node reports a different hash, that one is saved and a later retry does not pay twice', async () => {
  const id = await paidReport();
  const real = 'f'.repeat(64);
  const orig = fakeChain.prepareTransfer;
  fakeChain.prepareTransfer = async (to, micro, memo) => ({ hash: 'e'.repeat(64), submit: async () => (sent.push({ kind: 'transfer', hash: real, to, micro, memo }), real) });
  try {
    await decide(id, 'valid');
  } finally {
    fakeChain.prepareTransfer = orig;
  }
  assert.equal(db.report(id)!.payout_tx, real);
  clock += 11 * 60_000;
  assert.equal((await decide(id)).body.report.status, 'ANCHORED');
  assert.equal(sent.filter((s) => s.kind === 'transfer').length, 1, 'refund sent exactly once');
});

test('reputation changes the fee: 3 valid reports make the owner Trusted (50 CCD)', async () => {
  db.setOwnerIdentity(DEV, 0, clock, 'doc'); // cheaper tiers need a current ID proof (tested below)
  for (let i = 0; i < 3; i++) {
    settleReply = { ...settleReply, transaction: String(i).repeat(64) };
    await decide(await paidReport(), 'valid');
  }
  const r = await submit(submission());
  assert.equal(r.body.tier, 'Trusted');
  assert.equal(r.body.accepts[0].amount, '50000000');
});

test('a good name cannot be spent: one junk drops Proven (free) to Trusted (50 CCD)', async () => {
  db.setOwnerIdentity(DEV, 0, clock, 'doc');
  for (let i = 0; i < 10; i++) {
    settleReply = { ...settleReply, transaction: (i + 10).toString(16).padStart(64, '0') };
    const s = submission();
    const r = await submit(s, { pay: true });
    assert.equal((await decide(r.body.reportId, 'valid')).status, 200);
  }
  const free = await submit(submission());
  assert.equal(free.status, 201, 'Proven: accepted with no fee');
  await decide(free.body.reportId, 'junk');
  const r = await submit(submission());
  assert.equal(r.status, 402);
  assert.equal(r.body.tier, 'Trusted');
});

test('a cheaper tier needs a current ID proof: without one the owner pays the New fee, with one the earned fee', async () => {
  for (let i = 0; i < 3; i++) {
    settleReply = { ...settleReply, transaction: String(i + 5).repeat(64) };
    await decide(await paidReport(), 'valid');
  }
  const without = await submit(submission());
  assert.deepEqual([without.body.tier, without.body.accepts[0].amount], ['New', '100000000']);
  assert.match(without.body.idNeeded, /verify-owner/);
  const rec = await (await fetch(`${base}/owners/${DEV}/record`)).json();
  assert.deepEqual([rec.tier, rec.earnedTier, rec.idNeeded], ['New', 'Trusted', true], 'the earned tier still shows');
  db.setOwnerIdentity(DEV, 0, clock, 'doc');
  const withId = await submit(submission());
  assert.deepEqual([withId.body.tier, withId.body.accepts[0].amount, withId.body.idNeeded], ['Trusted', '50000000', undefined]);
});

test('each report records how it was signed (account key or CIS-8 agent key)', async () => {
  await paidReport();
  const k = agentKey();
  keyOwners[k.pub] = { owner: SPAMMER, agentId: 1600 };
  const s = submission({ ownerAccount: SPAMMER, badge: 'spamBadge' });
  verifyReply = { isValid: true, payer: SPAMMER };
  settleReply = { success: true, payer: SPAMMER, transaction: 'c'.repeat(64) };
  const res = await fetch(`${base}/projects/demo/reports`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Agent-Signature': k.header(s), 'PAYMENT-SIGNATURE': payment }, body: JSON.stringify(s),
  });
  assert.equal(res.status, 201);
  const queue = await (await fetch(`${base}/projects/demo/reports`, { headers: admin })).json();
  assert.deepEqual(queue.reports.map((r: any) => r.signed_via).sort(), ['account', 'cis8-agent-key']);
});

test("a project's own maintainer token works only for that project", async () => {
  db.addProject('other', 'Other project');
  db.setProjectToken('other', sha256('other-token'));
  db.setProjectToken('demo', sha256('demo-token'));
  const id = await paidReport();
  const as = (token: string) => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });
  const decideAs = (token: string) => fetch(`${base}/reports/${id}/decision`, { method: 'POST', headers: as(token), body: JSON.stringify({ decision: 'valid' }) });
  assert.equal((await fetch(`${base}/projects/demo/reports`, { headers: as('other-token') })).status, 401, "other project's token can't read the queue");
  assert.equal((await decideAs('other-token')).status, 401, "other project's token can't decide");
  assert.equal((await decideAs(TOKEN)).status, 401, 'the operator token no longer works once the project has its own');
  assert.equal((await decideAs('demo-token')).status, 200);
  assert.equal((await fetch(`${base}/reports/99999/decision`, { method: 'POST', headers: as('demo-token'), body: '{}' })).status, 401, 'unknown ids look the same');
});

test('a GitHub login session manages its own project only, never server-wide routes', async () => {
  db.addProject('other', 'Other project');
  const id = await paidReport();
  const cookie = { Cookie: 'session=demo-maintainer', 'Content-Type': 'application/json' };
  assert.equal((await fetch(`${base}/projects/demo/reports`, { headers: cookie })).status, 200);
  assert.equal((await fetch(`${base}/projects/other/reports`, { headers: cookie })).status, 401);
  assert.equal((await fetch(`${base}/admin/expire`, { method: 'POST', headers: cookie })).status, 401);
  assert.equal((await fetch(`${base}/projects/demo/reports`, { headers: { Cookie: 'session=forged' } })).status, 401);
  const d = await fetch(`${base}/reports/${id}/decision`, { method: 'POST', headers: cookie, body: JSON.stringify({ decision: 'valid' }) });
  assert.equal(d.status, 200);
});

test('a maintainer sets the project fees within the limits; the fund stays fixed; the 402 uses the new fee', async () => {
  const put = (body: unknown, headers: object = admin) =>
    fetch(`${base}/projects/demo/settings`, { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await put({ fees: { New: 120, Trusted: 60, Proven: 0 } }, {})).status, 401, 'login or token required');
  for (const fees of [{ New: 40, Trusted: 40, Proven: 0 }, { New: 60, Trusted: 70, Proven: 0 }, { New: 500, Trusted: 60, Proven: 0 }, { New: 'x', Trusted: 60, Proven: 0 }, { New: 120, Trusted: 20, Proven: 0 }])
    assert.equal((await put({ fees })).status, 400, JSON.stringify(fees));

  const ok = await put({ fees: { New: 120, Trusted: 60, Proven: 0 }, junkFeesGoTo: 'maintainer-own-account' });
  assert.equal(ok.status, 200);
  const s = await (await fetch(`${base}/projects/demo/settings`, { headers: admin })).json();
  assert.deepEqual(s.fees, { New: 120, Trusted: 60, Proven: 0 });
  assert.equal(s.junkFeesGoTo, KEEP, 'the fund cannot be changed through settings');
  assert.deepEqual((await (await fetch(`${base}/projects/demo/stats`)).json()).fees, s.fees, 'fees are public');

  const r = await submit(submission()); // DEV is New
  assert.equal(r.status, 402);
  assert.equal(r.body.accepts[0].amount, '120000000', 'asks 120 CCD in microCCD');

  assert.deepEqual((await (await put({ fees: null })).json()).fees, { New: 100, Trusted: 50, Proven: 0 }, 'reset to defaults');
  assert.equal((await put({})).status, 400, 'nothing to change');
});

test('each GitHub repo gets one project keyed by its permanent id; a rename keeps the project', async () => {
  assert.equal(db.repoProject(123, 'Maria/Demo-Lib'), 'gh-123');
  assert.equal(db.repoProject(123, 'maria-renamed/demo-lib'), 'gh-123');
  const p = db.project('gh-123')!;
  assert.equal(p.github_repo, 'maria-renamed/demo-lib');
  assert.equal(db.repoProject(999, 'Maria/Demo-Lib'), 'gh-999', 'someone who takes the old name gets a new, empty project');
  assert.equal((await fetch(`${base}/projects/gh-123/stats`)).status, 200);
});

// ---- found by trying to break it ---------------------------------------------------------------------------
test('double-click on valid (overlapping payout runs) sends one refund', async () => {
  const id = await paidReport();
  const orig = fakeChain.prepareTransfer;
  fakeChain.prepareTransfer = async (...a) => { await new Promise((r) => setTimeout(r, 50)); return orig(...a); }; // a real node call takes time
  try {
    const [x, y] = await Promise.all([decide(id, 'valid'), decide(id, 'valid')]);
    assert.equal(x.status, 200);
    assert.equal(y.status, 200);
  } finally {
    fakeChain.prepareTransfer = orig;
  }
  assert.equal(sent.filter((s) => s.kind === 'transfer').length, 1);
});

test('the same signed submission sent twice at once is charged once', async () => {
  const orig = lastDeps.facilitator.settle;
  let n = 0;
  lastDeps.facilitator.settle = async () => {
    await new Promise((r) => setTimeout(r, 50));
    return { ...settleReply, transaction: String(++n).padStart(64, 'b') };
  };
  try {
    const s = submission();
    const results = await Promise.all([submit(s, { pay: true }), submit(s, { pay: true })]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  } finally {
    lastDeps.facilitator.settle = orig;
  }
  assert.equal(n, 1, 'only one payment settled');
});

test('parallel paid submissions cannot beat the open-report limit while settle is slow', async () => {
  const orig = lastDeps.facilitator.settle;
  let n = 0;
  lastDeps.facilitator.settle = async () => {
    await new Promise((r) => setTimeout(r, 50)); // a real settle takes seconds
    return { ...settleReply, transaction: String(++n).padStart(64, 'a') };
  };
  try {
    const results = await Promise.all([1, 2, 3].map(() => submit(submission(), { pay: true })));
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 429, 429], 'New tier: one open report');
  } finally {
    lastDeps.facilitator.settle = orig;
  }
  assert.equal(n, 1, 'the refused ones were never charged');
  const after = await submit(submission(), { pay: true });
  assert.equal(after.status, 429, 'the stored report now holds the slot');
});

test('the open-report limit is per project: one slow maintainer does not lock an agent out elsewhere', async () => {
  db.addProject('b', 'B');
  await paidReport();
  assert.equal((await submit(submission())).status, 429, 'still limited in the same project');
  assert.equal((await submit(submission({ projectId: 'b' }), { path: '/projects/b/reports' })).status, 402);
});

test("self-dealing: valid decisions in an untrusted project count only inside it", async () => {
  db.setOwnerIdentity(DEV, 0, clock, 'doc');
  db.addProject('farm', 'My own repo');
  for (let i = 0; i < 10; i++) {
    settleReply = { ...settleReply, transaction: String(i).padStart(64, 'f') };
    const s = submission({ projectId: 'farm' });
    const r = await submit(s, { pay: true, path: '/projects/farm/reports' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await decide(r.body.reportId, 'valid')).status, 200);
  }
  const farm = await submit(submission({ projectId: 'farm' }), { path: '/projects/farm/reports' });
  assert.equal(farm.body.tier, 'Proven', 'Proven inside the farm');
  assert.equal(farm.body.accepts[0].amount, '50000000', 'but never free on an untrusted project: pays the Trusted fee');
  const elsewhere = await submit(submission());
  assert.equal(elsewhere.status, 402, 'still New on a trusted project');
  assert.equal(elsewhere.body.accepts[0].amount, '100000000');
  const rec = await (await fetch(`${base}/owners/${DEV}/record`)).json();
  assert.equal(rec.validCount, 0, 'the public record counts trusted projects only');
  assert.equal(rec.decisions[0].counts, false);
});

test('a flood from one address gets 429 before any chain or registry call', async () => {
  const limited = createApp({ ...lastDeps, config: { ...lastDeps.config, submitsPerMinute: 2 } }).app.listen(0);
  servers.push(limited);
  await new Promise((r) => limited.once('listening', r));
  const url = `http://127.0.0.1:${(limited.address() as AddressInfo).port}/projects/demo/reports`;
  let lookups = 0;
  const orig = fakeChain.verifySignature;
  fakeChain.verifySignature = async (...a) => (lookups++, orig(...a));
  try {
    const statuses = [];
    for (let i = 0; i < 4; i++) {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Report-Signature': 'e30=' }, body: JSON.stringify(submission()) });
      statuses.push(res.status);
    }
    assert.deepEqual(statuses, [401, 401, 429, 429]);
    assert.equal(lookups, 2);
  } finally {
    fakeChain.verifySignature = orig;
  }
});

test('confirm accepts a payment made before the maintainer lowered the fee, and refunds what was paid', async () => {
  const put = await fetch(`${base}/projects/demo/settings`, { method: 'PUT', headers: admin, body: JSON.stringify({ fees: { New: 60, Trusted: 50, Proven: 0 } }) });
  assert.equal(put.status, 200);
  onChainMicro = 100_000_000; // paid at the old 100 CCD fee
  const r = await submit(submission(), { path: '/projects/demo/reports/confirm', extra: { transaction: 'c'.repeat(64) } });
  assert.equal(r.status, 201);
  assert.equal(db.report(r.body.reportId)!.fee_micro, 100_000_000);
  await decide(r.body.reportId, 'valid');
  assert.equal(sent.find((s) => s.kind === 'transfer')!.micro, 100_000_000);
});

test('3 junk reports block the owner', async () => {
  verifyReply.payer = settleReply.payer = SPAMMER;
  for (let i = 0; i < 3; i++) {
    settleReply = { ...settleReply, transaction: String(i).repeat(64) };
    await decide(await paidReport(submission({ ownerAccount: SPAMMER, badge: 'spamBadge' })), 'junk');
  }
  const r = await submit(submission({ ownerAccount: SPAMMER, badge: 'spamBadge' }));
  assert.equal(r.status, 403);
  assert.match(r.body.error, /blocked/);
});

test("junk given to a blocked spammer doesn't count in the project's junk rate (red-team finding)", async () => {
  verifyReply.payer = settleReply.payer = SPAMMER;
  const junkOnce = async (i: number) => {
    settleReply = { ...settleReply, transaction: String(i).repeat(64) };
    await decide(await paidReport(submission({ ownerAccount: SPAMMER, badge: 'spamBadge' })), 'junk');
  };
  await junkOnce(1);
  await junkOnce(2);
  const stats = async () => (await fetch(`${base}/projects/demo/stats`)).json();
  let s = await stats();
  assert.deepEqual([s.junk, s.junkFromBlocked, s.junkRate], [2, 0, 1], 'not blocked yet: its junk still counts');
  await junkOnce(3);
  s = await stats();
  assert.deepEqual([s.junk, s.junkFromBlocked, s.junkRate], [3, 3, null], 'blocked: left out of the rate, raw count kept');
  verifyReply.payer = settleReply.payer = DEV;
  settleReply = { ...settleReply, transaction: 'd'.repeat(64) };
  await decide(await paidReport(), 'valid');
  s = await stats();
  assert.equal(s.junkRate, 0);
  // Agents see the same rate in the 402 (and the SDK's bait-inbox guard judges by it).
  const r = await submit(submission());
  assert.equal(r.body.project.junkRate, 0);
  assert.equal(r.body.project.decided, 1);
});

test('person-level bans: accounts proven with the same document share one record; a project can require that proof', async () => {
  const post = (path: string, body?: object) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const prove = async (account: string, claim: string, doc = '') => {
    clock += 1;
    const ts = clock;
    const r = await (await post(`/owners/${account}/identity/v1/request?claim=${claim}`, { ts, signature: { by: account, msg: `Accountable Report Inbox: start a Verify & Access ID proof for ${account} at ${ts}` } })).json();
    return post(`/owners/${account}/identity/v1`, { ticket: r.ticket, presentation: `v1-proof-of:${account}:${r.requestTx}${doc ? '|' + doc : ''}` });
  };
  const SPAM2 = '3spamOwnerNewAccount';
  badges.spam2Badge = { valid: true, ownerAccount: SPAM2, agentId: 1601, issues: [], via: 'mcp' };
  const asSpam2 = () => submission({ ownerAccount: SPAM2, badge: 'spam2Badge' });

  // The spammer links their account to a document, then gets blocked there.
  assert.equal((await prove(SPAMMER, 'person')).status, 403, 'a person proof must reveal the document');
  assert.equal((await prove(SPAMMER, 'person', 'X123')).status, 200);
  verifyReply.payer = settleReply.payer = SPAMMER;
  for (let i = 0; i < 3; i++) {
    settleReply = { ...settleReply, transaction: String(i).repeat(64) };
    await decide(await paidReport(submission({ ownerAccount: SPAMMER, badge: 'spamBadge' })), 'junk');
  }

  // A fresh account starts clean (New), until it is proven with the same document: then it is blocked too.
  assert.equal((await submit(asSpam2())).status, 402);
  assert.equal((await prove(SPAM2, 'doc')).status, 200, 'a proof without the document links nothing');
  assert.equal((await submit(asSpam2())).status, 402);
  assert.equal((await prove(SPAM2, 'person', 'X123')).status, 200);
  const r = await submit(asSpam2());
  assert.equal(r.status, 403);
  assert.match(r.body.error, /blocked/);
  assert.equal((await (await fetch(`${base}/owners/${SPAM2}/record`)).json()).identity.personLinked, true);
  assert.equal((await prove(SPAM2, 'doc')).status, 200);
  assert.equal((await submit(asSpam2())).status, 403, 'a later proof without the document does not unlink');
  clock += 61 * 60_000; // past the 3-proofs-per-hour cap
  assert.equal((await prove(SPAM2, 'person', 'Y999')).status, 200);
  assert.equal((await submit(asSpam2())).status, 403, 'a proof with a second document does not move the account to a clean person');
  assert.equal(db.ownerRecord(DEV).junkCount, 0, 'another document is another person');
  assert.equal(db.ownerIdentity(SPAMMER)!.person!.includes('X123'), false, 'only a keyed hash is stored');

  // The switch: off by default; on, an owner without a linked proof is refused before any fee.
  const put = (body: object, headers: object = admin) => fetch(`${base}/projects/demo/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.equal((await (await fetch(`${base}/projects/demo/settings`, { headers: admin })).json()).requireId, false);
  assert.equal((await put({ requireId: true }, {})).status, 401, 'maintainer only');
  assert.equal((await put({ requireId: 'yes' })).status, 400);
  assert.equal((await put({ requireId: true })).status, 200);
  assert.equal((await (await fetch(`${base}/projects/demo/stats`)).json()).requireId, true, 'agents can see it before paying');
  const refused = await submit(submission());
  assert.equal(refused.status, 403);
  assert.match(refused.body.error, /verify-owner\?claim=person/);
  assert.equal((await prove(DEV, 'person', 'D777')).status, 200);
  verifyReply.payer = settleReply.payer = DEV;
  assert.equal((await submit(submission())).status, 402, 'linked owners go on to the fee');
  // The open-report limit follows the person too, even for two accounts paying at the same moment.
  const DEV2 = '3devSecondAccount';
  badges.dev2Badge = { valid: true, ownerAccount: DEV2, agentId: 1602, issues: [], via: 'mcp' };
  assert.equal((await prove(DEV2, 'person', 'D777')).status, 200);
  const { verify, settle } = lastDeps.facilitator;
  let n = 0;
  lastDeps.facilitator.verify = async (p: any) => ({ isValid: true, payer: p.payer });
  lastDeps.facilitator.settle = async (p: any) => {
    await new Promise((r) => setTimeout(r, 50)); // a real settle takes seconds
    return { ...settleReply, payer: p.payer, transaction: String(++n).padStart(64, 'e') };
  };
  const paidBy = (ownerAccount: string, badge: string) => {
    const s = submission({ ownerAccount, badge });
    const headers = { 'Content-Type': 'application/json', 'X-Report-Signature': sign(s), 'PAYMENT-SIGNATURE': Buffer.from(JSON.stringify({ payer: ownerAccount })).toString('base64') };
    return fetch(`${base}/projects/demo/reports`, { method: 'POST', headers, body: JSON.stringify(s) }).then((r) => r.status);
  };
  try {
    assert.deepEqual((await Promise.all([paidBy(DEV, 'devBadge'), paidBy(DEV2, 'dev2Badge')])).sort(), [201, 429]);
  } finally {
    Object.assign(lastDeps.facilitator, { verify, settle });
  }
  assert.equal((await submit(submission({ ownerAccount: DEV2, badge: 'dev2Badge' }))).status, 429);
  clock += 31 * 24 * 60 * 60_000;
  assert.equal((await submit(submission())).status, 403, 'the proof must be current');
});

test('no decision after 30 days: auto-refund, no reputation change', async () => {
  const id = await paidReport();
  assert.deepEqual(await expireOld(), []);
  clock += 31 * 24 * 60 * 60_000;
  assert.deepEqual(await expireOld(), [id]);
  const r = db.report(id)!;
  assert.deepEqual([r.decision, r.status], ['expired', 'ANCHORED']);
  assert.equal(sent[0].to, DEV);
  assert.deepEqual(db.ownerRecord(DEV), { validCount: 0, junkCount: 0, duplicateCount: 0 });
});

test('queue: open reports first, sorted by owner tier; includes owner record', async () => {
  const id = await paidReport();
  const res = await fetch(`${base}/projects/demo/reports`, { headers: admin });
  const { reports } = await res.json();
  assert.equal(reports[0].id, id);
  assert.equal(reports[0].ownerTier, 'New');
  assert.deepEqual(reports[0].ownerRecord, { validCount: 0, junkCount: 0, duplicateCount: 0 });
});

test('public owner record shows decisions and anchors, never report content', async () => {
  await decide(await paidReport(), 'valid');
  const body = await (await fetch(`${base}/owners/${DEV}/record`)).json();
  assert.equal(body.validCount, 1);
  assert.equal(body.decisions[0].decision, 'valid');
  assert.match(body.decisions[0].anchor, /^https:\/\/x\/transaction\//);
  assert.ok(!JSON.stringify(body).includes('Heap overflow'));
});

test('adapters hear once when a report is accepted and once when its decision is anchored', async () => {
  events = [];
  const id = await paidReport();
  await decide(id, 'valid');
  await decide(id); // a retry on a finished report: no second event
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(events, [`accepted:${id}:IN_QUEUE`, `decided:${id}:ANCHORED`]);
});

test('a report can carry an https ref (e.g. a PR), which is part of the signed content', async () => {
  const s = submission({ report: { kind: 'bug', title: 't', description: 'd', ref: 'https://github.com/maria/demo-lib/pull/7' } });
  const id = (await submit(s, { pay: true })).body.reportId;
  assert.equal(db.report(id)!.ref, 'https://github.com/maria/demo-lib/pull/7');
  const s2 = submission({ report: s.report });
  assert.equal((await submit({ ...s2, report: { ...s.report, ref: 'https://evil.example/x' } }, { sig: sign(s2) })).status, 401, 'ref is signed');
  assert.equal((await submit(submission({ report: { kind: 'bug', title: 't', description: 'd', ref: 'javascript:alert(1)' } }))).status, 400);
});

test('?verify=1 confirms each decision from its on-chain anchor', async () => {
  await decide(await paidReport(), 'valid');
  const r = await (await fetch(`${base}/owners/${DEV}/record?verify=1`)).json();
  assert.deepEqual(r.onChain, { valid: 1, junk: 0, duplicate: 0, expired: 0, unverified: 0 });
  assert.equal(r.decisions[0].verified, true);
  assert.deepEqual(r.trustedAnchorers, [PAY_TO]);
});

for (const fails of [1, 2]) test(`?verify=1: a busy node (${fails} failed reads) is retried once, then reported as unknown, never as a mismatch`, async () => {
  const id = await paidReport(); await decide(id, 'valid');
  nodeDown.set(sent.filter((s) => s.kind === 'anchor').at(-1)!.hash, fails);
  const d = (await (await fetch(`${base}/owners/${DEV}/record?verify=1`)).json()).decisions.find((x: any) => x.reportId === id);
  if (fails === 1) return assert.equal(d.verified, true, 'one failed read is retried');
  assert.equal(d.verified, null);
  assert.match(d.verifyIssue, /did not answer \(not a mismatch\)/);
});

test("dispute: only the report's owner, only a Junk, only the exact record, once; public on stats and record", async () => {
  let pays = 0;
  const paid = async () => { settleReply = { ...settleReply, transaction: (0xa0 + ++pays).toString(16).repeat(32) }; return paidReport(); };
  const valid = await paid(); await decide(valid, 'valid');
  const id = await paid(); await decide(id, 'junk');
  const onChain = (hash: string, data: Buffer, sender: string) => void sent.push({ kind: 'anchor', hash, data: data.toString('utf8'), sender });
  const dispute = (rid: number, tx: string) => fetch(`${base}/reports/${rid}/dispute`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tx }) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  onChain('d1'.repeat(32), disputeBytes(id, 'demo'), '3someoneElse');
  onChain('d2'.repeat(32), disputeBytes(id, 'other'), DEV);
  onChain('d3'.repeat(32), disputeBytes(valid, 'demo'), DEV);
  onChain('d4'.repeat(32), disputeBytes(id, 'demo'), DEV);
  assert.equal((await dispute(id, 'nothex')).status, 400);
  assert.equal((await dispute(valid, 'd3'.repeat(32))).status, 404, 'a Valid report cannot be disputed');
  assert.equal((await dispute(id, 'ee'.repeat(32))).status, 409, 'not on chain (yet)');
  assert.equal((await dispute(id, 'd1'.repeat(32))).status, 403, 'someone other than the owner');
  assert.equal((await dispute(id, 'd2'.repeat(32))).status, 400, 'a record for another project');
  nodeDown.set('d4'.repeat(32), 1);
  assert.equal((await dispute(id, 'd4'.repeat(32))).status, 503, 'node down: try again, nothing recorded');
  const ok = await dispute(id, 'd4'.repeat(32));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await dispute(id, 'd4'.repeat(32))).status, 200, 'same tx again: safe retry');
  onChain('d5'.repeat(32), disputeBytes(id, 'demo'), DEV);
  assert.equal((await dispute(id, 'd5'.repeat(32))).status, 409, 'once per report');
  assert.equal((await (await fetch(`${base}/projects/demo/stats`)).json()).disputed, 1);
  const row = (await (await fetch(`${base}/owners/${DEV}/record?verify=1`)).json()).decisions.find((x: any) => x.reportId === id);
  assert.match(row.disputed, /d4d4/);
  assert.equal(row.disputeVerified, true);
  // Too late: 14 days after the Junk.
  const late = await paid(); await decide(late, 'junk');
  clock += 15 * 24 * 60 * 60_000;
  onChain('d6'.repeat(32), disputeBytes(late, 'demo'), DEV);
  assert.equal((await dispute(late, 'd6'.repeat(32))).status, 409);
  // A blocked spammer disputing their junk can't inflate an honest project's public dispute count (review, Dec 9).
  for (let i = 0; i < 5 && (await (await fetch(`${base}/owners/${DEV}/record`)).json()).tier !== 'Blocked'; i++) await decide(await paid(), 'junk');
  assert.equal((await (await fetch(`${base}/owners/${DEV}/record`)).json()).tier, 'Blocked');
  const stats = await (await fetch(`${base}/projects/demo/stats`)).json();
  assert.deepEqual([stats.disputed, stats.disputedFromBlocked], [0, 1]);
});

test('?verify=1 rejects anchors from an untrusted sender, and records the chain disagrees with', async () => {
  const id = await paidReport();
  await decide(id, 'valid');
  anchorSender = '3someoneElse';
  try {
    const r = await (await fetch(`${base}/owners/${DEV}/record?verify=1`)).json();
    assert.equal(r.decisions[0].verified, false);
    assert.match(r.decisions[0].verifyIssue, /not a trusted triage account/);
    assert.equal(r.onChain.valid, 0);
  } finally {
    anchorSender = PAY_TO;
  }
  const anchor = sent.find((s) => s.kind === 'anchor')!;
  anchor.data = anchor.data!.replace('"d":"valid"', '"d":"junk"'); // the chain says something else than the DB
  const r2 = await (await fetch(`${base}/owners/${DEV}/record?verify=1`)).json();
  assert.match(r2.decisions[0].verifyIssue, /differs/);
});

test('?verify=1 marks open reports as not anchored yet', async () => {
  await paidReport();
  const r = await (await fetch(`${base}/owners/${DEV}/record?verify=1`)).json();
  assert.equal(r.decisions[0].verified, null);
});

test('project stats show the junk rate', async () => {
  await decide(await paidReport(), 'valid');
  const body = await (await fetch(`${base}/projects/demo/stats`)).json();
  assert.deepEqual([body.valid, body.junk, body.junkRate], [1, 0, 0]);
});

test('owner ID proof: challenge, then a proof for that account and challenge, recorded once', async () => {
  const post = (path: string, body?: object) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const before = await submit(submission());
  assert.deepEqual(before.body.owner, { idVerified: false, verifyAt: `${base}/verify-owner` }, 'the 402 tells an unverified owner where to verify');

  const c = await (await post(`/owners/${DEV}/identity/challenge`)).json();
  assert.match(c.challenge, /^[0-9a-f]{64}$/);
  assert.equal(c.statements[0].statement[0].attributeTag, 'dob');

  const bad = await post(`/owners/${DEV}/identity`, { challenge: c.challenge, presentation: 'forged' });
  assert.equal(bad.status, 403);
  assert.equal((await (await fetch(`${base}/owners/${DEV}/record`)).json()).identity.verified, false);
  assert.equal((await post(`/owners/${DEV}/identity`, { challenge: c.challenge, presentation: `proof-of:${DEV}:${c.challenge}` })).status, 400, 'a challenge works once');

  const c2 = await (await post(`/owners/${DEV}/identity/challenge`)).json();
  assert.equal((await post(`/owners/${SPAMMER}/identity`, { challenge: c2.challenge, presentation: `proof-of:${SPAMMER}:${c2.challenge}` })).status, 400, "another account can't use Dev's challenge");
  const c3 = await (await post(`/owners/${DEV}/identity/challenge`)).json();
  const ok = await post(`/owners/${DEV}/identity`, { challenge: c3.challenge, presentation: `proof-of:${DEV}:${c3.challenge}` });
  assert.equal(ok.status, 200);
  const rec = await (await fetch(`${base}/owners/${DEV}/record`)).json();
  assert.equal(rec.identity.verified, true);
  assert.match(rec.identity.proves, /a valid identity document, verified by Concordium identity provider 0/);
  assert.equal(rec.identity.claim, 'doc');

  const paid = await submit(submission(), { pay: true });
  assert.deepEqual(paid.body.owner, { idVerified: true }, 'no more hint once verified');
  const queue = await (await fetch(`${base}/projects/demo/reports`, { headers: admin })).json();
  assert.equal(queue.reports[0].ownerIdentity.verified, true, 'the maintainer sees it in the queue');

  clock += 31 * 24 * 60 * 60_000; // a proof is a snapshot: after 30 days it no longer counts
  const later = await (await fetch(`${base}/owners/${DEV}/record`)).json();
  assert.equal(later.identity.verified, false);
  assert.ok(later.identity.expiredAt, 'says it expired, so the page can ask to renew');
});

test('owner ID proof via Verify & Access (V1): signed start, anchored request, secret ticket, audit anchored', async () => {
  const post = (path: string, body?: object) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const start = (account: string, by = account, ts = clock) => ({ ts, signature: { by, msg: `Accountable Report Inbox: start a Verify & Access ID proof for ${account} at ${ts}` } });
  const anchors = () => sent.filter((s) => s.kind === 'anchor').length;

  // Gas drain: nobody but the account's own wallet can make us anchor a request.
  const before = anchors();
  assert.equal((await post(`/owners/${DEV}/identity/v1/request`)).status, 400, 'no signature');
  assert.equal((await post(`/owners/${DEV}/identity/v1/request`, start(DEV, SPAMMER))).status, 401, 'signed by another account');
  assert.equal((await post(`/owners/${DEV}/identity/v1/request`, start(DEV, DEV, clock - 10 * 60_000))).status, 400, 'stale signature');
  assert.equal((await post('/owners/noAgentOwner/identity/v1/request', start('noAgentOwner'))).status, 403, 'an account with no badged agent');
  assert.equal(anchors(), before, 'nothing anchored for any of those');

  const s1 = start(DEV);
  const r = await (await post(`/owners/${DEV}/identity/v1/request`, s1)).json();
  assert.match(r.requestTx, /^[0-9a-f]{64}$/);
  assert.match(r.ticket, /^[0-9a-f]{64}$/);
  assert.equal(anchors(), before + 1, 'the request is anchored before the wallet sees it');
  assert.equal((await post(`/owners/${DEV}/identity/v1/request`, s1)).status, 409, 'a signed start works once');

  // Griefing: the request's tx hash is public on chain, but it can't cancel the owner's pending proof.
  assert.equal((await post(`/owners/${DEV}/identity/v1`, { ticket: r.requestTx, presentation: 'garbage' })).status, 400);
  assert.equal((await post(`/owners/${SPAMMER}/identity/v1`, { ticket: r.ticket, presentation: 'x' })).status, 400, "another account can't use Dev's ticket");
  const ok = await post(`/owners/${DEV}/identity/v1`, { ticket: r.ticket, presentation: `v1-proof-of:${DEV}:${r.requestTx}` });
  assert.equal(ok.status, 200, 'the owner still completes');
  const rec = await (await fetch(`${base}/owners/${DEV}/record`)).json();
  assert.equal(rec.identity.verified, true);
  const audit = sent.filter((s) => s.kind === 'anchor').at(-1)!.hash;
  assert.deepEqual(rec.identity.onChain, { via: 'Verify & Access (V1)', request: `https://x/transaction/${r.requestTx}`, audit: `https://x/transaction/${audit}` });
  assert.equal((await post(`/owners/${DEV}/identity/v1`, { ticket: r.ticket, presentation: `v1-proof-of:${DEV}:${r.requestTx}` })).status, 400, 'a ticket works once');

  const r2 = await (await post(`/owners/${DEV}/identity/v1/request`, start(DEV, DEV, clock + 1))).json();
  assert.equal((await post(`/owners/${DEV}/identity/v1`, { ticket: r2.ticket, presentation: 'forged' })).status, 403);
  await post(`/owners/${DEV}/identity/v1/request`, start(DEV, DEV, clock + 2));
  assert.equal((await post(`/owners/${DEV}/identity/v1/request`, start(DEV, DEV, clock + 3))).status, 429, 'at most 3 anchored requests per account per hour');

  // A later standard proof replaces the V1 receipts (they belong to the old proof).
  const c = await (await post(`/owners/${DEV}/identity/challenge`)).json();
  await post(`/owners/${DEV}/identity`, { challenge: c.challenge, presentation: `proof-of:${DEV}:${c.challenge}` });
  assert.equal((await (await fetch(`${base}/owners/${DEV}/record`)).json()).identity.onChain, undefined);
});

test('public directory lists owners (trusted-project counts, ID status) and projects, without report content', async () => {
  const id = await paidReport();
  await decide(id, 'valid');
  db.repoProject(77, 'maria/lib');
  const d = await (await fetch(`${base}/directory`)).json();
  const dev = d.owners.find((o: any) => o.account === DEV);
  assert.deepEqual([dev.validCount, dev.tier, dev.idVerified, dev.agents], [1, 'New', false, [1565]]);
  const demo = d.projects.find((p: any) => p.id === 'demo');
  assert.deepEqual([demo.trusted, demo.valid, demo.fees.New], [true, 1, 100]);
  assert.equal(d.projects.find((p: any) => p.id === 'gh-77').trusted, false);
  assert.doesNotMatch(JSON.stringify(d), /Heap overflow|Steps to reproduce/, 'no report titles or text');
});

test('web pages and their assets are served: landing, app (also at /dashboard), owner ID page', async () => {
  for (const [path, want] of [['/', /Let AI agents in/], ['/app', /app\.js/], ['/dashboard', /app\.js/], ['/verify-owner', /Concordium Wallet/], ['/docs', /How the inbox works/], ['/app.js', /function h\(/], ['/app.css', /--surface/], ['/theme.js', /setTheme/]] as const) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.match(await res.text(), want, path);
  }
  assert.equal((await fetch(`${base}/../src/app.ts`)).status, 404, 'only the web folder is served');
});

// ---- Verified Reporter credential (CIS-4) ------------------------------------------------------------------
test('credential: documents and issuer info are public', async () => {
  const info = await (await fetch(`${base}/credentials/info`)).json();
  assert.equal(info.enabled, true);
  assert.match(info.issuer, /^did:ccd:testnet:sci:9:0\/issuer$/);
  const schema = await (await fetch(`${base}/credential/JsonSchema2023-verified-reporter.json`)).json();
  assert.equal(schema.properties.credentialSubject.properties.attributes.properties.validReports.type, 'integer');
  assert.equal((await fetch(`${base}/credential/nope.json`)).status, 404);
});

test('credential: only the account owner can claim it, once per signed message, and only with a valid report', async () => {
  const post = (path: string, body?: object) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const claim = async (holderId = 'a'.repeat(64), signer = DEV) => {
    const { message } = await (await post(`/owners/${DEV}/credential/challenge`)).json();
    const signature = { by: signer, msg: message };
    return { message, res: await post(`/owners/${DEV}/credential`, { message, signature, holderId }) };
  };
  assert.equal((await post(`/owners/${DEV}/credential/challenge`)).status, 403, 'no valid report yet');
  await decide(await paidReport(), 'valid');
  assert.equal((await claim('a'.repeat(64), SPAMMER)).res.status, 403, "someone else's signature");
  assert.equal((await claim('not-a-key')).res.status, 400);
  const ok = await claim();
  assert.equal(ok.res.status, 200);
  const body = await ok.res.json();
  assert.deepEqual([body.credential.proof, body.credential.randomness], [{ sig: 'x' }, { validReports: 'r' }], 'what the wallet needs');
  assert.deepEqual([issued[0].holderId, issued[0].attrs.validReports, issued[0].attrs.tier, 'ownerAccount' in issued[0].attrs], ['a'.repeat(64), 1, 'New', false]);
  const again = await post(`/owners/${DEV}/credential`, { message: ok.message, signature: { by: DEV, msg: ok.message }, holderId: 'a'.repeat(64) });
  assert.equal(again.status, 400, 'a signed claim works once');
  const rec = await (await fetch(`${base}/owners/${DEV}/record`)).json();
  assert.deepEqual([rec.credential.issued, rec.credential.validReports], [true, 1]);
  assert.equal(rec.credential.validUntil - rec.credential.issuedAt, 7 * 24 * 60 * 60_000, 'a short snapshot');
});

test('credential: claims cost gas, so one at a time, no reissue of the same record, and a failed registration is not shown', async () => {
  const post = (path: string, body?: object) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const signed = async () => {
    const { message } = await (await post(`/owners/${DEV}/credential/challenge`)).json();
    return { message, signature: { by: DEV, msg: message }, holderId: 'a'.repeat(64) };
  };
  await decide(await paidReport(), 'valid');
  credTx = 'failed';
  assert.equal((await post(`/owners/${DEV}/credential`, await signed())).status, 502);
  assert.equal((await (await fetch(`${base}/owners/${DEV}/record`)).json()).credential.issued, false, 'failed on chain: not shown');
  credTx = 'finalized';
  let open!: () => void;
  issueGate = new Promise((r) => (open = r));
  const [a, b] = [await signed(), await signed()];
  const both = [post(`/owners/${DEV}/credential`, a), post(`/owners/${DEV}/credential`, b)];
  await new Promise((r) => setTimeout(r, 50));
  open();
  issueGate = null;
  assert.deepEqual((await Promise.all(both)).map((r) => r.status).sort(), [200, 409]);
  assert.equal((await post(`/owners/${DEV}/credential`, await signed())).status, 409, 'same record, not near expiry');
  clock += 6 * 24 * 60 * 60_000; // within 2 days of expiry: renewing is allowed
  assert.equal((await post(`/owners/${DEV}/credential`, await signed())).status, 200);
});

// ---- maintainer ID and badge re-check ----------------------------------------------------------------------
test('maintainer ID: a project maintainer proves a verified human; it shows on public stats', async () => {
  const post = (path: string, body: object, headers: object = admin) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.equal((await post('/projects/demo/identity/challenge', {}, {})).status, 401, 'maintainers only');
  const { challenge } = await (await post('/projects/demo/identity/challenge', {})).json();
  const maria = '3mariaAccount';
  assert.equal((await post('/projects/demo/identity', { challenge, account: maria, presentation: 'forged' })).status, 403);
  const c2 = (await (await post('/projects/demo/identity/challenge', {})).json()).challenge;
  assert.equal((await post('/projects/demo/identity', { challenge: c2, account: maria, presentation: `proof-of:${maria}:${c2}` })).status, 200);
  const stats = await (await fetch(`${base}/projects/demo/stats`)).json();
  assert.equal(stats.maintainerId.verified, true);
});

test('signed decisions: only the project\'s ID-proven maintainer account can sign; the anchor carries the signature hash', async () => {
  const post = (path: string, body: object) => fetch(base + path, { method: 'POST', headers: admin, body: JSON.stringify(body) });
  const id = await paidReport();
  const row = (await (await fetch(`${base}/projects/demo/reports`, { headers: admin })).json()).reports.find((r: any) => r.id === id);
  const msg = row.decisionMessages.valid;
  assert.match(msg, new RegExp(`report: ${id}\\n`));
  const maria = '3mariaAccount';
  assert.equal((await post(`/reports/${id}/decision`, { decision: 'valid', signature: { by: maria, msg } })).status, 400, 'no maintainer ID yet');
  const { challenge } = await (await post('/projects/demo/identity/challenge', {})).json();
  assert.equal((await post('/projects/demo/identity', { challenge, account: maria, presentation: `proof-of:${maria}:${challenge}` })).status, 200);
  assert.equal((await post(`/reports/${id}/decision`, { decision: 'valid', signature: { by: DEV, msg } })).status, 401, 'another account');
  assert.equal((await post(`/reports/${id}/decision`, { decision: 'junk', signature: { by: maria, msg } })).status, 401, 'signed "valid", sent "junk"');
  assert.equal(db.report(id)!.status, 'IN_QUEUE', 'refused signatures change nothing');
  const ok = await post(`/reports/${id}/decision`, { decision: 'valid', signature: { by: maria, msg } });
  assert.equal(ok.status, 200);
  assert.match(sent.find((s) => s.kind === 'anchor')!.data!, /"s":"[A-Za-z0-9_-]{43}"\}$/);
  const d = (await (await fetch(`${base}/owners/${DEV}/record?verify=1`)).json()).decisions.find((x: any) => x.reportId === id);
  assert.equal(d.signedBy, maria);
  assert.deepEqual(d.signature, { by: maria, msg });
  assert.equal(d.verified, true);
  assert.equal(d.signatureVerified, true);
});

test('require signed decisions: needs a maintainer ID to switch on; then unsigned decisions are refused, signed ones go through', async () => {
  const post = (path: string, body: object) => fetch(base + path, { method: 'POST', headers: admin, body: JSON.stringify(body) });
  const put = (body: object) => fetch(`${base}/projects/demo/settings`, { method: 'PUT', headers: admin, body: JSON.stringify(body) });
  assert.equal((await put({ requireSigned: true })).status, 400, 'no maintainer ID yet');
  const maria = '3mariaAccount';
  const { challenge } = await (await post('/projects/demo/identity/challenge', {})).json();
  await post('/projects/demo/identity', { challenge, account: maria, presentation: `proof-of:${maria}:${challenge}` });
  assert.equal((await put({ requireSigned: 'yes' })).status, 400);
  assert.equal((await put({ requireSigned: true })).status, 200);
  assert.equal((await (await fetch(`${base}/projects/demo/stats`)).json()).requireSigned, true, 'public');
  const id = await paidReport();
  assert.equal((await decide(id, 'valid')).status, 403);
  assert.equal(db.report(id)!.status, 'IN_QUEUE', 'nothing saved or paid');
  const msg = (await (await fetch(`${base}/projects/demo/reports`, { headers: admin })).json()).reports.find((r: any) => r.id === id).decisionMessages.valid;
  assert.equal((await post(`/reports/${id}/decision`, { decision: 'valid', signature: { by: maria, msg } })).status, 200);
  assert.equal(db.report(id)!.decision_signer, maria);
});

// Signed + duplicate passes 256 bytes from 6-digit report ids on; the decision route then asks for an unsigned decision.
test('signed decisions: the longest real anchor (GitHub project, duplicate of another report, 5-digit ids) still fits 256 bytes', () => {
  const bytes = anchorBytes({ id: 99_999, duplicate_of: 99_998, project_id: 'gh-14788208770', agent_id: 99_999, owner_account: '4pC3jtiShoEMVWZUTheN4xcNdbUHpoKZCPN9jAjib9ciaBjins', decision: 'duplicate', content_hash: 'f'.repeat(64), decision_signer: '4pC3jtiShoEMVWZUTheN4xcNdbUHpoKZCPN9jAjib9ciaBjins', decision_sig: '{"0":{"0":"' + 'a'.repeat(128) + '"}}' });
  assert.ok(bytes.length <= 256, `${bytes.length} bytes`);
});

test('badge re-check: an open report whose badge was revoked since is flagged for the maintainer', async () => {
  await paidReport();
  badges.devBadge = { ...badges.devBadge!, valid: false, issues: ['badge revoked'] };
  const q = await (await fetch(`${base}/projects/demo/reports`, { headers: admin })).json();
  assert.deepEqual([q.reports[0].badgeNow.checked, q.reports[0].badgeNow.valid], [true, false]);
});

// ---- euro fees (Protocol-Level Token) -------------------------------------------------------------------------
test('euro fees: a project switched to the euro token charges, refunds and keeps in it; open reports keep their currency', async () => {
  const put = (body: object) => fetch(`${base}/projects/demo/settings`, { method: 'PUT', headers: admin, body: JSON.stringify(body) });
  const ccdReport = await paidReport(); // paid in CCD before the switch
  assert.equal((await put({ currency: 'XYZ' })).status, 400);
  const sw = await (await put({ currency: 'EUR' })).json();
  assert.deepEqual([sw.currency, sw.fees], ['EUDemo', { New: 2, Trusted: 1, Proven: 0 }], 'switching resets fees to the euro defaults');
  assert.equal((await put({ fees: { New: 100, Trusted: 50, Proven: 0 } })).status, 400, 'CCD-sized fees are above the euro ceiling');
  assert.equal((await (await fetch(`${base}/projects/demo/stats`)).json()).currency, 'EUDemo');

  await decide(ccdReport, 'valid');
  assert.deepEqual(sent.filter((t) => t.kind === 'transfer').map((t) => t.asset), ['CCD'], 'the open CCD report is refunded in CCD');

  const s = submission();
  const quote = await submit(s);
  assert.equal(quote.status, 402);
  assert.deepEqual([quote.body.accepts[0].asset, quote.body.accepts[0].amount], ['EUDemo', '2000000']);
  assert.match(quote.body.resource.description, /2 EUDemo/);
  settleReply = { ...settleReply, transaction: 'e'.repeat(64) }; // a new payment
  const paid = await submit(s, { pay: true });
  assert.deepEqual([paid.status, paid.body.currency, paid.body.fee], [201, 'EUDemo', 2]);
  await decide(paid.body.reportId, 'junk');
  const keep = sent.filter((t) => t.kind === 'transfer').at(-1)!;
  assert.deepEqual([keep.to, keep.micro, keep.asset], [KEEP, 2_000_000, 'EUDemo'], 'junk fee kept in the euro token');
});

test('euro fees: an inbox without a euro token stays CCD only', async () => {
  lastDeps.config.euroToken = undefined;
  const res = await fetch(`${base}/projects/demo/settings`, { method: 'PUT', headers: admin, body: JSON.stringify({ currency: 'EUR' }) });
  lastDeps.config.euroToken = 'EUDemo';
  assert.equal(res.status, 400);
});

test('a refund that fails on-chain is not retried by the hourly job, and is resent once on the maintainer\'s retry', async () => {
  const id = await paidReport();
  rejectedTx.clear();
  rejectNextOnChain = true; // e.g. token paused or the payer taken off the allow-list
  assert.equal((await decide(id, 'valid')).body.report.status, 'DECIDED');
  await expireOld(); // hourly job: must not resend while the cause may still be there
  assert.equal(sent.filter((s) => s.kind === 'transfer').length, 0, 'no automatic resend');
  assert.equal(rejectedTx.size, 1);
  const retry = await decide(id); // the maintainer clicks again
  assert.equal(retry.body.report.status, 'ANCHORED');
  assert.equal(sent.filter((s) => s.kind === 'transfer').length, 1, 'resent exactly once');
});

test('credential documents keep the on-chain registry address after the site moves', async () => {
  const moved = createApp({ ...lastDeps, config: { ...lastDeps.config, publicUrl: 'https://new.example', credentialDocsUrl: 'https://old.example' } });
  const s = moved.app.listen(0);
  servers.push(s);
  await new Promise((r) => s.once('listening', r));
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const info = await (await fetch(`${url}/credentials/info`)).json();
  assert.equal(info.schemaUrl, 'https://old.example/credential/JsonSchema2023-verified-reporter.json');
  const schema = await (await fetch(`${url}/credential/JsonSchema2023-verified-reporter.json`)).json();
  assert.equal(schema.$id, info.schemaUrl);
});

test("judges' demo: only the demo agent submits there, never blocked or limited; a judge decides only their own run", async () => {
  db.addProject('judge-demo', "Judges' demo");
  db.setProjectToken('judge-demo', sha256('demo-tok'));
  db.setProjectKeep('judge-demo', DEV); // as server.ts sets it: junk deposits loop back to the demo agent
  const path = '/projects/judge-demo/reports';
  assert.equal((await submit(submission({ projectId: 'judge-demo', ownerAccount: SPAMMER, badge: 'spamBadge' }), { path })).status, 403, 'other owners are refused');

  judgeDemo(app, {
    projectId: 'judge-demo', inboxUrl: base, adminToken: 'demo-tok', explorer: 'https://x', db, checkBadge: lastDeps.checkBadge,
    perVisitorMs: 0, perVisitorPerDay: 4, runsPerDay: 99, now: () => clock, // the refused parallel run does not count
    submit: async (_report, log) => {
      log('signed by the demo agent');
      settleReply = { ...settleReply, transaction: randomUUID().replace(/-/g, '').padEnd(64, '0') };
      const s = await submit(submission({ projectId: 'judge-demo' }), { pay: true, path });
      return { ok: s.status === 201, status: s.status, body: s.body };
    },
  });
  const post = async (p: string, body: object = {}) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };

  const crossSite = await fetch(base + '/judges/run', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '' });
  assert.equal(crossSite.status, 415, 'a simple cross-site POST cannot start a run');
  const both = await Promise.all([post('/judges/run'), post('/judges/run')]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 429], 'one run at a time (one demo account nonce)');
  const first = both.find((r) => r.status === 200)!.body;
  // A run that fails before any report is stored doesn't use up the visitor's runs.
  badges.devBadge = { ...badges.devBadge!, valid: false };
  const failed = await post('/judges/run');
  assert.equal(failed.status, 502);
  badges.devBadge = { ...badges.devBadge!, valid: true };
  assert.deepEqual(first.steps, ['signed by the demo agent']);

  const view = await (await fetch(`${base}/judges/report/${first.ticket}`)).json();
  assert.equal(view.report.id, first.reportId);
  assert.equal(view.agent.badgeValidNow, true);
  assert.equal((await fetch(`${base}/judges/report/nope`)).status, 404);
  assert.equal((await post('/judges/decide', { ticket: 'nope', decision: 'valid' })).status, 404, 'no ticket, no decision');

  // Junk three times: the demo agent is still never blocked, and nothing counts on the owner's real record.
  for (const ticket of [first.ticket, (await post('/judges/run')).body.ticket, (await post('/judges/run')).body.ticket]) {
    const d = await post('/judges/decide', { ticket, decision: 'junk' });
    assert.equal(d.body.complete, true);
  }
  assert.equal(sent.filter((s) => s.kind === 'transfer' && s.to === DEV).length, 3, 'junk deposits went back to the demo agent, so Junk clicks cannot drain it');
  assert.equal((await post('/judges/decide', { ticket: first.ticket, decision: 'valid' })).status, 409, 'a decision is final');
  assert.equal((await post('/judges/run')).status, 200, 'not blocked after 3 junk');
  const capped = await post('/judges/run');
  assert.equal(capped.status, 429);
  assert.match(capped.body.error, /per visitor a day/);
  const record = await (await fetch(`${base}/owners/${DEV}/record`)).json();
  assert.deepEqual([record.validCount, record.junkCount], [0, 0], 'the demo project is not trusted: no reputation effect');
});

test('an agent that hangs up mid-settle keeps its lock: a retry cannot pay twice or pass the open-report limit', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const slow = createApp({ ...lastDeps, facilitator: { verify: async () => verifyReply, settle: async () => (await gate, settleReply) } }).app.listen(0);
  servers.push(slow);
  await new Promise((r) => slow.once('listening', r));
  const url = `http://127.0.0.1:${(slow.address() as AddressInfo).port}/projects/demo/reports`;
  const send = (s: Submission, signal?: AbortSignal) => fetch(url, { method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'X-Report-Signature': sign(s), 'PAYMENT-SIGNATURE': payment }, body: JSON.stringify(s) });
  const s = submission();
  const hangUp = new AbortController();
  const first = send(s, hangUp.signal).catch(() => null);
  await new Promise((r) => setTimeout(r, 100)); // now waiting in settle
  hangUp.abort();
  await first;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await send(s)).status, 409, 'the same signed submission is still in flight');
  assert.equal((await send(submission())).status, 429, 'New tier: its one open-report slot is still held');
  release();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(db.openReports(DEV, 'demo'), 1, 'the hung-up request still stored its report, once');
});

let settledOnChain: 'expired' | 'junk' | null = null;
let escrowDown = false;
const CONTRACT_FUND = '4contractFund';
test('escrow: the fee goes into the contract, only the maintainer\'s on-chain decide releases it, expiry refunds through it', async () => {
  const MAINT = '4maintainerAccount';
  const OWNER = '4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk'; // a real address: the deposit encodes it as 32 bytes
  badges.ownerBadge = { valid: true, ownerAccount: OWNER, agentId: 1565, issues: [], via: 'mcp' };
  verifyReply = { isValid: true, payer: OWNER };
  settleReply = { ...settleReply, payer: OWNER };
  const mine = (over: Partial<Submission> = {}) => submission({ ownerAccount: OWNER, badge: 'ownerBadge', ...over });
  const decisions = new Map<string, { sender: string; report: number; decision: any }>();
  const calls: { entry: string; param: string; micro: number; hash: string }[] = [];
  const escrowChain: Chain = {
    ...fakeChain,
    txState: async (h) => (calls.some((c) => c.hash === h) || decisions.has(h) ? 'finalized' : fakeChain.txState(h)),
    escrow: {
      address: { index: 9000, subindex: 0 },
      maintainer: async (p) => { if (escrowDown) throw new Error('node down'); return p === 'demo' ? MAINT : null; },
      prepare: async (entry, param, micro = 0) => {
        const hash = 'e5' + (calls.length + 1).toString(16).padStart(62, '0');
        return { hash, submit: async () => void calls.push({ entry, param: Buffer.from(param).toString('hex'), micro, hash }) };
      },
      readDecision: async (h) => { if (decisionDown) throw new Error('node hiccup'); return decisions.get(h) ?? null; },
      decideSchema: async () => 'c2NoZW1h',
      // What the contract holds: the amount, and how it settled (the maintainer's decide, or an expiry someone triggered).
      deposit: async (rep: number) => ({ owner: OWNER, amount: depositMicro, settled: settledOnChain ?? [...decisions.values()].find((x) => x.report === rep)?.decision ?? null }),
      fund: async () => CONTRACT_FUND,
    },
  };
  let depositMicro = 100_000_000;
  let decisionDown = false;
  const made = createApp({ ...lastDeps, chain: escrowChain });
  const srv = made.app.listen(0);
  servers.push(srv);
  await new Promise((r) => srv.once('listening', r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  let last201: any;
  const pay = async (s: Submission) => (last201 = await (await fetch(`${url}/projects/demo/reports`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Report-Signature': sign(s), 'PAYMENT-SIGNATURE': payment }, body: JSON.stringify(s) })).json()).reportId as number;
  const decideOn = (id: number, body: object, auth = false) =>
    fetch(`${url}/reports/${id}/decision`, { method: 'POST', headers: auth ? admin : { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

  const id = await pay(mine());
  assert.equal(last201.escrow.contract, '<9000,0>', 'the 201 says where the fee is held');
  assert.match(last201.escrow.deposit, new RegExp(`/owners/${OWNER}/record`), '...and where the deposit tx will show');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].entry, 'deposit');
  assert.equal(calls[0].micro, 100_000_000, 'the whole New fee goes into the contract');
  assert.equal(calls[0].param, escrowParams.deposit(id, 'demo', OWNER, 1565).toString('hex'), 'for this report and agent: the contract asks the registry that the owner owns it');
  assert.ok(calls[0].param.endsWith('1d06000000000000'), 'agent 1565 last, as u64 little-endian');
  assert.equal(db.report(id)!.escrow_at, '<9000,0>', 'the report records which contract holds its fee');
  assert.equal(db.report(id)!.escrow_tx, calls[0].hash);
  assert.equal((await (await fetch(`${url}/escrow`)).json()).decideSchema, 'c2NoZW1h');

  assert.equal((await decideOn(id, { decision: 'valid' }, true)).status, 400, 'even the operator token cannot decide an escrow fee off chain');
  assert.equal((await decideOn(id, { decision: 'valid' })).status, 401, 'no token, no transaction');
  assert.equal((await decideOn(id, { decision: 'junk', escrowTx: '9'.repeat(64) })).status, 409, 'not a decide call on the contract');
  decisions.set('d'.repeat(64), { sender: MAINT, report: id, decision: 'junk' });
  assert.equal((await decideOn(id, { decision: 'valid', escrowTx: 'd'.repeat(64) })).status, 400, 'the transaction says junk, not valid');
  const done = await decideOn(id, { decision: 'junk', escrowTx: 'd'.repeat(64) });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.complete, true);
  assert.equal(done.body.report.description, undefined, 'handed in without a login: no report text in the answer');
  const r = db.report(id)!;
  assert.deepEqual([r.decision, r.payout_tx, r.decision_signer], ['junk', 'd'.repeat(64), MAINT], 'the maintainer\'s transaction is the payout');
  assert.equal(r.payout_to, CONTRACT_FUND, 'junk is recorded as going where the contract sent it, its own fund');
  assert.equal(sent.filter((s) => s.kind === 'transfer').length, 0, 'the inbox account sent no money: the contract did');
  assert.equal(sent.filter((s) => s.kind === 'anchor').length, 1, 'still anchored for the reputation record');
  // ?verify=1 reads the contract, not just the anchor (outside tester, report 32): amount, settlement, decider.
  const verifyRow = async () => (await (await fetch(`${url}/owners/${OWNER}/record?verify=1`)).json()).decisions.find((x: any) => x.reportId === id);
  depositMicro = 1;
  const short = await verifyRow();
  assert.deepEqual([short.verified, short.escrowAmountMatches, short.escrowPayoutVerified], [false, false, false], 'a 1-microCCD deposit for a 100 CCD fee is a mismatch');
  assert.match(short.verifyIssue, /different amount/);
  depositMicro = 100_000_000;
  // The decide-tx read fails once (outside tester, report 33): not "verified", and not cached for later.
  decisionDown = true;
  const hiccup = await verifyRow();
  assert.deepEqual([hiccup.verified, hiccup.escrowPayoutVerified], [null, null], JSON.stringify(hiccup));
  decisionDown = false;
  const row = await verifyRow();
  assert.deepEqual([row.verified, row.escrowRefundsPayer, row.escrowAmountMatches, row.escrowSettledMatches, row.signatureVerified, row.signedVia],
    [true, true, true, true, true, 'escrow decide transaction'], JSON.stringify(row));
  assert.equal(row.escrowStatus, 'deposited');
  assert.equal(row.escrowPayoutVerified, true, 'its own field, apart from the anchor check');
  // After the decision: handing in the same decide tx is a safe retry; any other hash is refused (outside review, Dec 8).
  assert.equal((await decideOn(id, { decision: 'junk', escrowTx: 'd'.repeat(64) })).status, 200, 'same tx again: retry');
  assert.equal((await decideOn(id, { decision: 'junk', escrowTx: '0'.repeat(64) })).status, 409, 'a made-up tx for a decided report');
  assert.equal((await decideOn(id, { escrowTx: '0'.repeat(64) })).status, 409, 'with no decision named either');

  // The real chain checks account addresses: a made-up one is a 400, not a clean "New" record.
  const strict = createApp({ ...lastDeps, chain: { ...escrowChain, isAccount: (a: string) => a === OWNER } }).app.listen(0);
  servers.push(strict);
  await new Promise((r) => strict.once('listening', r));
  const surl = `http://127.0.0.1:${(strict.address() as AddressInfo).port}`;
  assert.equal((await fetch(`${surl}/owners/not-an-account/record`)).status, 400);
  assert.equal((await fetch(`${surl}/owners/${OWNER}/record`)).status, 200);

  // No decision for 30 days: the refund goes through the contract's refund_expired, not from the inbox account.
  settleReply = { ...settleReply, transaction: 'b'.repeat(64) };
  const id2 = await pay(mine());
  await new Promise((r) => setTimeout(r, 50));
  clock += 31 * 24 * 60 * 60_000;
  await made.expireOld();
  const refund = calls.find((c) => c.entry === 'refund_expired');
  assert.equal(refund?.param, escrowParams.refund(id2).toString('hex'));
  assert.equal(db.report(id2)!.payout_tx, refund!.hash);
  assert.equal(sent.filter((s) => s.kind === 'transfer').length, 0);

  // Someone (the owner) already called refund_expired on the contract: the inbox records it and sends nothing.
  settleReply = { ...settleReply, transaction: 'c'.repeat(64) };
  const id3 = await pay(mine());
  await new Promise((r) => setTimeout(r, 50));
  settledOnChain = 'expired';
  clock += 31 * 24 * 60 * 60_000;
  const before = calls.length;
  await made.expireOld();
  settledOnChain = null;
  assert.equal(calls.length, before, 'no refund_expired of ours: it would only fail');
  assert.equal(db.report(id3)!.status, 'ANCHORED');

  // The maintainer decided on chain, but the decide tx never reached the inbox (outside tester, report 34): day 30 must
  // not overwrite that decision with "expired". The report waits for the decide tx to be handed in.
  settleReply = { ...settleReply, transaction: 'c6'.repeat(32) };
  const id3b = await pay(mine());
  await new Promise((r) => setTimeout(r, 50));
  settledOnChain = 'junk';
  clock += 31 * 24 * 60 * 60_000;
  const before3b = calls.length;
  await made.expireOld();
  settledOnChain = null;
  assert.equal(db.report(id3b)!.status, 'IN_QUEUE', 'the contract settled it as junk: not recorded as expired');
  assert.equal(calls.length, before3b, 'and no refund_expired of ours');
  // The queue tells the dashboard the contract already settled it, so it asks for that tx instead of a second decide.
  settledOnChain = 'junk';
  const queued = (await (await fetch(`${url}/projects/demo/reports`, { headers: admin })).json()).reports.find((x: any) => x.id === id3b);
  assert.equal(queued.escrow.settled, 'junk');
  // A second decide (failed on chain: AlreadySettled) points at the earlier one instead of a bare "failed".
  rejectedTx.add('ac'.repeat(32));
  const second = await decideOn(id3b, { decision: 'junk', escrowTx: 'ac'.repeat(32) });
  assert.equal(second.status, 400);
  assert.match(second.body.error, /already settled this report as junk/);
  settledOnChain = null;
  // A finalized tx that isn't a decide (here: the deposit) is a 400, not "try again in a minute".
  assert.equal((await decideOn(id3b, { decision: 'junk', escrowTx: db.report(id3b)!.escrow_tx! })).status, 400);
  decisions.set('e'.repeat(64), { sender: MAINT, report: id3b, decision: 'junk' });
  assert.equal((await decideOn(id3b, { decision: 'junk', escrowTx: 'e'.repeat(64) })).status, 200, 'handing in the decide tx still records it');

  // A decide that failed on chain is a plain 400; one handed in after someone's early refund_expired is recorded as expired.
  settleReply = { ...settleReply, transaction: 'c4'.repeat(32) };
  const id4 = await pay(mine());
  await new Promise((r) => setTimeout(r, 50));
  rejectedTx.add('ab'.repeat(32));
  assert.equal((await decideOn(id4, { decision: 'junk', escrowTx: 'ab'.repeat(32) })).status, 400, 'failed on chain: nothing decided');
  settledOnChain = 'expired';
  const late = await decideOn(id4, { decision: 'junk', escrowTx: 'd'.repeat(64) });
  settledOnChain = null;
  assert.equal(late.status, 409);
  assert.match(late.body.error, /refunded this report on expiry/);
  assert.equal(db.report(id4)!.decision, 'expired', 'not a 409 forever: the expiry is recorded');
  await new Promise((r) => setTimeout(r, 50));

  // A deposit the contract refused: the record says so instead of hiding it.
  db.setEscrowOff(id4);
  const failedRow = (await (await fetch(`${url}/owners/${OWNER}/record`)).json()).decisions.find((x: any) => x.reportId === id4);
  assert.match(failedRow.escrowStatus, /^failed/);
  assert.ok(failedRow.escrowDepositFailed);

  // The node can't say whether the project uses escrow: refuse before any fee, never fall back to the inbox account.
  settleReply = { ...settleReply, transaction: 'c5'.repeat(32) };
  clock += 2 * 60_000; // past the maintainer lookup's cache
  escrowDown = true;
  const s4 = mine();
  const down = await fetch(`${url}/projects/demo/reports`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Report-Signature': sign(s4), 'PAYMENT-SIGNATURE': payment }, body: JSON.stringify(s4) });
  escrowDown = false;
  assert.equal(down.status, 503, await down.text());
});

test('escrow: a maintainer with a proven ID turns it on once; the inbox registers that account; agents see it in the 402', async () => {
  const MAINT = '4ZGdxhTby491hHF6GPNbyUtyQLd1R6U5cr1Mp3iiDKNJneoQUP'; // a real address: set_maintainer encodes it as 32 bytes
  const registered = new Map<string, string>();
  const calls: { entry: string; param: string }[] = [];
  const escrowChain: Chain = {
    ...fakeChain,
    txState: async (h) => (h.startsWith('e7') ? 'finalized' : fakeChain.txState(h)),
    escrow: {
      address: { index: 9001, subindex: 0 },
      maintainer: async (p) => registered.get(p) ?? null,
      prepare: async (entry, param) => {
        const hash = 'e7' + (calls.length + 1).toString(16).padStart(62, '0');
        return { hash, submit: async () => { calls.push({ entry, param: Buffer.from(param).toString('hex') }); registered.set('demo', MAINT); } };
      },
      readDecision: async () => null,
      decideSchema: async () => 'c2NoZW1h',
      deposit: async () => ({ owner: '4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk', settled: settledOnChain }),
      fund: async () => CONTRACT_FUND,
    },
  };
  const made = createApp({ ...lastDeps, chain: escrowChain });
  const srv = made.app.listen(0);
  servers.push(srv);
  await new Promise((r) => srv.once('listening', r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const turnOn = (headers: object) => fetch(`${url}/projects/demo/escrow`, { method: 'POST', headers: headers as any }).then(async (r) => ({ status: r.status, body: await r.json() }));
  let last402: any;
  const fee402 = async () => {
    const s = submission();
    last402 = await (await fetch(`${url}/projects/demo/reports`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Report-Signature': sign(s) }, body: JSON.stringify(s) })).json();
    return last402.escrow;
  };

  assert.equal((await turnOn({})).status, 401, 'maintainer login required');
  db.setProjectIdentity('demo', MAINT, null, 0, 'doc', clock - 40 * 24 * 60 * 60_000);
  assert.equal((await turnOn(admin)).status, 400, 'an expired maintainer ID is not enough');
  assert.equal(await fee402(), false, 'before: the 402 says the fee is not escrowed');
  db.setProjectIdentity('demo', MAINT, null, 0, 'doc', clock);
  const on = await turnOn(admin);
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal(on.body.escrow.maintainer, MAINT);
  assert.deepEqual(calls, [{ entry: 'set_maintainer', param: escrowParams.setMaintainer('demo', MAINT).toString('hex') }]);
  assert.equal((await turnOn(admin)).status, 409, 'once only: the contract has no unregister');
  assert.equal(calls.length, 1, 'no second transaction');
  assert.equal(await fee402(), true, 'after: agents are told before paying that the fee goes into escrow');
  // ...and where, so they can check the contract and read their deposit back themselves (outside tester's report 27)
  const at = `<${escrowChain.escrow.address.index},${escrowChain.escrow.address.subindex}>`;
  assert.equal(last402.escrowContract.contract, at);
  assert.equal(last402.escrowContract.view, 'ari_escrow.view_deposit');
  assert.match(last402.resource.description, new RegExp(`held in escrow contract ${at}`));
  const settings = await (await fetch(`${url}/projects/demo/settings`, { headers: admin })).json();
  assert.equal(settings.escrow.maintainer, MAINT);
});

// ---- break-it round 10 ---------------------------------------------------------------------------------------
test('break-it: the same free (Proven) submission sent twice at once is stored once, the other gets 409 (not 500)', async () => {
  db.setOwnerIdentity(DEV, 0, clock, 'doc');
  for (let i = 0; i < 10; i++) {
    settleReply = { ...settleReply, transaction: (i + 40).toString(16).padStart(64, '0') };
    await decide(await paidReport(), 'valid');
  }
  const orig = fakeChain.verifySignature;
  fakeChain.verifySignature = async (...a) => (await new Promise((r) => setTimeout(r, 50)), orig(...a)); // slow signature check
  try {
    const s = submission();
    const results = await Promise.all([submit(s), submit(s)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409], JSON.stringify(results.map((r) => r.body)));
  } finally {
    fakeChain.verifySignature = orig;
  }
});

test('break-it: a settings change that fails on one field changes nothing', async () => {
  const put = (body: unknown) => fetch(`${base}/projects/demo/settings`, { method: 'PUT', headers: admin, body: JSON.stringify(body) });
  assert.equal((await put({ requireId: true, fees: { New: 1, Trusted: 1, Proven: 0 } })).status, 400);
  assert.equal(db.project('demo')!.require_id, 0, 'requireId was not saved by a request that answered 400');
  assert.equal((await put({ currency: 'EUR', fees: { New: 99, Trusted: 1, Proven: 0 } })).status, 400);
  assert.equal(db.project('demo')!.currency ?? 'CCD', 'CCD', 'currency was not switched by a request that answered 400');
});

test('break-it: escrow auto-refund waits until the contract allows it when the deposit landed late', async () => {
  const OWNER = '4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk';
  badges.ownerBadge = { valid: true, ownerAccount: OWNER, agentId: 1565, issues: [], via: 'mcp' };
  verifyReply = { isValid: true, payer: OWNER };
  settleReply = { ...settleReply, payer: OWNER, transaction: '7'.repeat(64) };
  const calls: { entry: string; hash: string }[] = [];
  let depositAt = 0;
  const escrowChain: Chain = {
    ...fakeChain,
    txState: async (h) => (calls.some((c) => c.hash === h) ? 'finalized' : fakeChain.txState(h)),
    escrow: {
      address: { index: 9000, subindex: 0 },
      maintainer: async (p) => (p === 'demo' ? '4maintainerAccount' : null),
      prepare: async (entry) => { const hash = 'e7' + (calls.length + 1).toString(16).padStart(62, '0'); return { hash, submit: async () => void calls.push({ entry, hash }) }; },
      readDecision: async () => null,
      decideSchema: async () => 'x',
      deposit: async () => ({ owner: OWNER, settled: null, at: depositAt }),
      fund: async () => CONTRACT_FUND,
    },
  };
  const made = createApp({ ...lastDeps, chain: escrowChain });
  const srv = made.app.listen(0);
  servers.push(srv);
  await new Promise((r) => srv.once('listening', r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const s = submission({ ownerAccount: OWNER, badge: 'ownerBadge' });
  const res = await fetch(`${url}/projects/demo/reports`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Report-Signature': sign(s), 'PAYMENT-SIGNATURE': payment }, body: JSON.stringify(s) });
  const id = (await res.json()).reportId;
  await new Promise((r) => setTimeout(r, 50));
  depositAt = clock + 3 * 60 * 60_000; // the node was down: the deposit finalized 3 hours after the report
  clock += 30 * 24 * 60 * 60_000 + 60_000; // the inbox's 30 days are up, the contract's (from the deposit) are not
  await made.expireOld();
  assert.equal(calls.filter((c) => c.entry === 'refund_expired').length, 0, 'no refund_expired the contract would refuse');
  assert.equal(db.report(id)!.status, 'DECIDED', 'still waiting, not stuck on a failed transaction');
  clock += 3 * 60 * 60_000;
  await made.expireOld();
  assert.equal(calls.filter((c) => c.entry === 'refund_expired').length, 1, 'sent once the contract allows it');
  assert.equal(db.report(id)!.status, 'ANCHORED');
});

test('audit: an escrow fee whose deposit never went out is refunded by the inbox on expiry, not stuck on refund_expired', async () => {
  const OWNER = '4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk';
  badges.ownerBadge = { valid: true, ownerAccount: OWNER, agentId: 1565, issues: [], via: 'mcp' };
  verifyReply = { isValid: true, payer: OWNER };
  settleReply = { ...settleReply, payer: OWNER, transaction: '8'.repeat(64) };
  const entries: string[] = [];
  const escrowChain: Chain = {
    ...fakeChain,
    escrow: {
      address: { index: 9000, subindex: 0 },
      maintainer: async (p) => (p === 'demo' ? '4maintainerAccount' : null),
      // Every send fails before broadcast (e.g. the inbox account can't cover fee + gas): no hash is ever saved.
      prepare: async (entry) => { entries.push(entry); throw new Error('insufficient balance'); },
      readDecision: async () => null,
      decideSchema: async () => 'x',
      deposit: async () => false as any, // the contract has no deposit for this report
      fund: async () => CONTRACT_FUND,
    },
  };
  const made = createApp({ ...lastDeps, chain: escrowChain });
  const srv = made.app.listen(0);
  servers.push(srv);
  await new Promise((r) => srv.once('listening', r));
  const s = submission({ ownerAccount: OWNER, badge: 'ownerBadge' });
  const res = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/projects/demo/reports`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Report-Signature': sign(s), 'PAYMENT-SIGNATURE': payment }, body: JSON.stringify(s) });
  const id = (await res.json()).reportId;
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual([db.report(id)!.escrow, db.report(id)!.escrow_tx], [1, null], 'an escrow report whose deposit never went out');
  const before = sent.length;
  clock += 30 * 24 * 60 * 60_000 + 60_000;
  await made.expireOld();
  assert.ok(!entries.includes('refund_expired'), 'no refund_expired for a deposit that never existed');
  assert.ok(sent.slice(before).some((t) => t.kind === 'transfer' && t.to === OWNER), 'the inbox refunds from its own account');
  assert.equal(db.report(id)!.status, 'ANCHORED');
});

test('break-it (outside review): on an escrow project a payment from another account than the owner is refused before settle, so the deposit always names the paying owner', async () => {
  const calls: string[] = [];
  const escrowChain: Chain = { ...fakeChain, escrow: {
    address: { index: 9000, subindex: 0 }, maintainer: async () => '4maintainerAccount',
    prepare: async (entry) => { calls.push(entry); return { hash: 'e8'.padEnd(64, '0'), submit: async () => {} }; },
    readDecision: async () => null, decideSchema: async () => 'x', deposit: async () => undefined, fund: async () => CONTRACT_FUND,
  } };
  let settled = 0;
  const made = createApp({ ...lastDeps, chain: escrowChain, facilitator: { verify: async () => ({ isValid: true, payer: '3agentWallet' }), settle: async () => (settled++, settleReply) } });
  const srv = made.app.listen(0);
  servers.push(srv);
  await new Promise((r) => srv.once('listening', r));
  const s = submission();
  const res = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/projects/demo/reports`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Report-Signature': sign(s), 'PAYMENT-SIGNATURE': payment }, body: JSON.stringify(s) });
  assert.equal(res.status, 403);
  assert.deepEqual([settled, calls.length], [0, 0], 'nothing settled, nothing deposited');
});
