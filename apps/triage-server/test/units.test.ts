// Unit tests: badge client (MCP first, REST fallback), anchor size, submission rules. No network.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { anchorBytes } from '../src/payouts.ts';
import { registryClient } from '../src/registry.ts';
import { reportHash, reportProblem, signedMessage, type Submission } from '../../../packages/shared/submission.ts';

const verdict = { token_id: 1565, badge_valid: true, issues: [], on_chain: { owner_account: '4euPK8owner' } };

// A fake registry. `mode` decides how its MCP endpoint behaves.
async function fakeRegistry(mode: 'mcp-ok' | 'mcp-down' | 'all-down' | 'not-found') {
  const calls: string[] = [];
  const server = createServer((req, res) => {
    calls.push(`${req.method} ${req.url}`);
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (mode === 'all-down' || (mode === 'mcp-down' && req.url === '/mcp')) return void res.writeHead(502).end();
      if (req.url === '/mcp') {
        const args = JSON.parse(raw).params.arguments;
        assert.deepEqual(args, { id: 'JyP9USAeM9wq5pCT1iDJi', network: 'testnet' });
        const result = mode === 'not-found'
          ? { content: [{ type: 'text', text: 'no agent at that address' }], isError: true }
          : { content: [{ type: 'text', text: JSON.stringify(verdict) }], isError: false };
        return void res.setHeader('Content-Type', 'application/json').end(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
      }
      res.setHeader('Content-Type', 'application/json').end(JSON.stringify(verdict));
    });
  }).listen(0);
  await new Promise((r) => server.once('listening', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, calls, close: () => server.close() };
}

test('badge check uses MCP check_badge and reads badge_valid, owner and agent id', async () => {
  const reg = await fakeRegistry('mcp-ok');
  const v = await registryClient(reg.url, 'testnet')('JyP9USAeM9wq5pCT1iDJi');
  assert.deepEqual(v, { valid: true, ownerAccount: '4euPK8owner', agentId: 1565, issues: [], via: 'mcp' });
  reg.close();
});

test('badge check falls back to REST when MCP is down', async () => {
  const reg = await fakeRegistry('mcp-down');
  const v = await registryClient(reg.url, 'testnet')('JyP9USAeM9wq5pCT1iDJi');
  assert.equal(v?.via, 'rest');
  assert.ok(reg.calls.includes('GET /v1/check-badge/JyP9USAeM9wq5pCT1iDJi?network=testnet'));
  reg.close();
});

test('badge check returns null when the registry is unreachable (caller fails closed)', async () => {
  const reg = await fakeRegistry('all-down');
  assert.equal(await registryClient(reg.url, 'testnet')('JyP9USAeM9wq5pCT1iDJi'), null);
  reg.close();
});

test('an unknown badge is a "no", not an outage', async () => {
  const reg = await fakeRegistry('not-found');
  const v = await registryClient(reg.url, 'testnet')('JyP9USAeM9wq5pCT1iDJi');
  assert.equal(v?.valid, false);
  reg.close();
});

test('badge results are cached', async () => {
  const reg = await fakeRegistry('mcp-ok');
  const check = registryClient(reg.url, 'testnet');
  await check('JyP9USAeM9wq5pCT1iDJi');
  await check('JyP9USAeM9wq5pCT1iDJi');
  assert.equal(reg.calls.length, 1);
  reg.close();
});

test('badge ids are URL-encoded in the REST path', async () => {
  const reg = await fakeRegistry('mcp-down');
  await registryClient(reg.url, 'testnet')('../admin?x=1').catch(() => {});
  assert.ok(reg.calls.some((c) => c.startsWith('GET /v1/check-badge/..%2Fadmin%3Fx%3D1')), reg.calls.join());
  reg.close();
});

test('transfer memos are CBOR text strings (what wallets and CCDExplorer decode)', async () => {
  const { cborText } = await import('../src/chain.ts');
  assert.equal(cborText('ARI keep report 2').toString('hex'), '71' + Buffer.from('ARI keep report 2').toString('hex'));
  assert.equal(cborText('x'.repeat(30)).subarray(0, 2).toString('hex'), '781e');
});

test('worst-case anchor fits the 256-byte RegisterData limit', () => {
  const bytes = anchorBytes({
    id: 9_999_999, project_id: 'p'.repeat(32), agent_id: 99_999_999, owner_account: '4'.repeat(50),
    decision: 'duplicate', content_hash: 'f'.repeat(64), duplicate_of: 9_999_998,
  });
  assert.ok(bytes.length <= 256, `${bytes.length} bytes`);
  assert.equal(Buffer.from(bytes).toString().slice(0, 3), 'ARI');
});

test('report rules per kind', () => {
  assert.equal(reportProblem({ kind: 'security', title: 't', description: 'd', severity: 'high' }), null);
  assert.match(reportProblem({ kind: 'security', title: 't', description: 'd' })!, /severity/);
  assert.equal(reportProblem({ kind: 'bug', title: 't', description: 'd' }), null);
  assert.match(reportProblem({ kind: 'bug', title: '  ', description: 'd' })!, /title/);
  assert.match(reportProblem(null)!, /report/);
});

test('signed message changes when any signed field changes', () => {
  const s: Submission = { projectId: 'demo', ownerAccount: 'a', badge: 'b', report: { kind: 'bug', title: 't', description: 'd' }, nonce: 'n'.repeat(16), expiresAt: 1 };
  const base = signedMessage(s);
  for (const changed of [{ projectId: 'x' }, { ownerAccount: 'x' }, { badge: 'x' }, { nonce: 'x'.repeat(16) }, { expiresAt: 2 }, { report: { ...s.report, title: 'x' } }])
    assert.notEqual(signedMessage({ ...s, ...changed }), base);
  assert.equal(reportHash(s.report).length, 64);
});

// Real Concordium crypto (only the account lookup is faked): what the reporter signs, the server accepts.
test('signMessage (reporter) and verifyMessageSignature (server) agree; tampering is caught', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const { AccountAddress, buildBasicAccountSigner, signMessage, verifyMessageSignature } = await import('@concordium/web-sdk');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const priv = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32).toString('hex');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
  const address = AccountAddress.fromBase58('4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk');
  const accountInfo: any = {
    accountAddress: address,
    accountThreshold: 1,
    accountCredentials: { 0: { value: { contents: { credentialPublicKeys: { threshold: 1, keys: { 0: { schemeId: 'Ed25519', verifyKey: pub } } } } } } },
  };
  const s: Submission = { projectId: 'demo', ownerAccount: address.address, badge: 'b', report: { kind: 'bug', title: 't', description: 'd' }, nonce: 'n'.repeat(16), expiresAt: 1 };
  const sig = await signMessage(address, signedMessage(s), buildBasicAccountSigner(priv));
  const overWire = JSON.parse(JSON.stringify(sig)); // it travels as JSON in a header
  assert.equal(await verifyMessageSignature(signedMessage(s), overWire, accountInfo), true);
  assert.equal(await verifyMessageSignature(signedMessage({ ...s, nonce: 'm'.repeat(16) }), overWire, accountInfo), false);
});

test('status check: reads top-level TAP results, ignores subtests', async () => {
  const { parseTap } = await import('../src/status-check.ts');
  const tap = 'TAP version 13\n# Subtest: the inbox is up\nok 1 - the inbox is up\n  ---\n  ...\n    ok 1 - inner subtest\nnot ok 2 - every README tx is finalized\n# pass 1\n';
  assert.deepEqual(parseTap(tap), [{ name: 'the inbox is up', ok: true }, { name: 'every README tx is finalized', ok: false }]);
});

test('escrow: finds the decide call even when the payout events come first', async () => {
  const { decideIn } = await import('../src/chain.ts');
  const at = { index: 13286n, subindex: 0n };
  const updated = (index: bigint, name: string) => ({ tag: 'Updated', address: { index, subindex: 0n }, receiveName: name, message: '1900000000000000' + '00' });
  // The order a paying decide really logs: the contract is interrupted for the transfer, then its Updated event.
  const summary = { transactionType: 'update', sender: '4ZGdxh', events: [{ tag: 'Interrupted' }, { tag: 'Transferred' }, { tag: 'Resumed' }, updated(13286n, 'ari_escrow.decide')] };
  assert.deepEqual(decideIn(summary, at), { sender: '4ZGdxh', report: 25, decision: 'valid' });
  assert.equal(decideIn({ ...summary, events: [updated(999n, 'ari_escrow.decide')] }, at), null); // another contract
  assert.equal(decideIn({ ...summary, events: [updated(13286n, 'ari_escrow.deposit')] }, at), null); // another entrypoint
  assert.equal(decideIn({ ...summary, transactionType: 'failed' }, at), null);
});

test('a saved transaction the node has never seen is resent only 10 min after we first had its hash, never by decision age', async () => {
  const { step, RESEND_AFTER_MS } = await import('../src/payouts.ts');
  const chain = { txState: async () => 'unknown' } as any;
  let sends = 0;
  const prepare = async () => ({ hash: `new${++sends}`, submit: async () => `new${sends}` });
  let t = 1_000_000_000; // the decision was long ago; only the hash's own age counts
  const run = () => step(chain, 'old', () => t, prepare, () => {}, 0, false);
  assert.equal(await run(), false);
  t += RESEND_AFTER_MS - 1;
  assert.equal(await run(), false);
  assert.equal(sends, 0, 'still inside its window: it could land, so no second payment');
  t += 1;
  await run();
  assert.equal(sends, 1, 'past any expiry: it can never land, so resending is safe');
});

test('crash after broadcast, then restart: the payout is never sent twice', async () => {
  // Process A saves the hash, broadcasts, and dies before it learns the outcome.
  const a = await import('../src/payouts.ts?process=a');
  let saved: string | null = null, sends = 0, chainState = 'unknown';
  const chain = { txState: async () => chainState } as any;
  const prepare = async () => ({ hash: `tx${++sends}`, submit: async () => { throw new Error('process killed'); } });
  let t = 2_000_000_000;
  await assert.rejects(a.step(chain, saved, () => t, prepare, (h: string) => (saved = h), 0, false));
  assert.equal(saved, 'tx1', 'the hash was on disk before the broadcast');

  // Process B starts fresh (nothing in memory) with only what was saved.
  const b = await import('../src/payouts.ts?process=b');
  const run = () => b.step(chain, saved, () => t, prepare, (h: string) => (saved = h), 0, false);
  t += 60_000;
  chainState = 'pending'; // the broadcast did reach the node
  assert.equal(await run(), false);
  chainState = 'finalized';
  assert.equal(await run(), true, 'it landed: done, nothing resent');
  assert.equal(sends, 1);

  // The other case: the broadcast never left. B still waits a full window from its own start, longer than any expiry.
  chainState = 'unknown';
  saved = 'tx-lost';
  assert.equal(await run(), false);
  t += b.RESEND_AFTER_MS - 1;
  assert.equal(await run(), false);
  assert.equal(sends, 1, 'not yet: a 5-minute expiry means anything older than this window can never land');
  t += 1;
  await run().catch(() => {});
  assert.equal(sends, 2, 'only now a second send, which is the first that can ever land');
});

test("escrowOf: a report's fee is read and decided on the contract it went into; rows from before v2 use v1", async () => {
  const { escrowOf } = await import('../src/chain.ts');
  const v2 = { address: { index: 2, subindex: 0 } } as any, v1 = { address: { index: 1, subindex: 0 } } as any;
  const chain = { escrow: v2, escrowV1: v1 } as any;
  assert.equal(escrowOf(chain, { escrow_at: '<2,0>' }), v2);
  assert.equal(escrowOf(chain, { escrow_at: null }), v1, 'old rows: the first contract');
  assert.equal(escrowOf({ escrow: v2 } as any, { escrow_at: null }), v2, 'no v1 configured: the only contract');
  assert.equal(escrowOf(chain, { escrow_at: '<3,0>' }), undefined, 'an unknown contract is never guessed');
});

test('escrow view_deposit is read with its deposit time (the contract counts refund_expired from it)', async () => {
  const { escrowParams } = await import('../src/chain.ts');
  const { AccountAddress } = await import('@concordium/web-sdk');
  const owner = '4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk';
  const u64 = (n: number | bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const project = Buffer.from('demo');
  const len = Buffer.alloc(4); len.writeUInt32LE(project.length);
  const at = 1765000000000;
  const open = Buffer.concat([Buffer.from([1]), len, project, Buffer.from(AccountAddress.fromBase58(owner).decodedAddress), u64(50_000_000), u64(at), Buffer.from([0]), u64(1565)]);
  assert.deepEqual(escrowParams.readDeposit(open), { owner, amount: 50_000_000, settled: null, at });
  const settled = Buffer.concat([open.subarray(0, open.length - 9), Buffer.from([1, 0]), u64(1565)]);
  assert.equal(escrowParams.readDeposit(settled)!.settled, 'valid');
  assert.equal(escrowParams.readDeposit(Buffer.from([0])), undefined);
});

test('a signed decision whose signature cannot be confirmed is never reported as verified (outside review)', async () => {
  const { verifyAnchor, anchorBytes: bytes } = await import('../src/payouts.ts');
  const row = { id: 7, project_id: 'demo', agent_id: 1565, owner_account: 'o', decision: 'valid', content_hash: 'h', anchor_tx: 'a'.repeat(64), decision_signer: 'm', decision_sig: '{"x":1}', duplicate_of: null };
  const chain = (sigOk: boolean) => ({ readAnchor: async () => ({ sender: 'triage', data: Buffer.from(bytes(row)) }), verifySignature: async () => sigOk }) as any;
  assert.deepEqual(await verifyAnchor(chain(true), row, ['triage']), { verified: true, issue: null, signatureVerified: true });
  const bad = await verifyAnchor(chain(false), row, ['triage']);
  assert.equal(bad.verified, null, 'unconfirmed, not verified');
  assert.equal(bad.signatureVerified, false);
  assert.match(bad.issue!, /signature could not be confirmed/);
});
