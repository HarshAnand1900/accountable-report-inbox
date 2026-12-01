// Live checks against real Concordium testnet. Read-only: sends nothing, moves no CCD.
// Run from the repo root: node --test apps/triage-server/test/live.readonly.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { concordiumChain } from '../src/chain.ts';
import { registryClient } from '../src/registry.ts';
import { verifyAnchor } from '../src/payouts.ts';

const DEV_BADGE = 'JyP9USAeM9wq5pCT1iDJi';
const DEV_OWNER = '4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk';
const TRIAGE_BADGE = 'JyP9Y5QLjxKs2cG6cTi2N';

const check = registryClient('https://agent-registry-mcp.concordium.com/', 'testnet', 0);
const chain = concordiumChain({ host: 'grpc.testnet.concordium.com', port: 20000 });

test("Dev's badge is valid on testnet and owned by Dev's account (via MCP)", async () => {
  const v = await check(DEV_BADGE);
  assert.deepEqual([v?.valid, v?.ownerAccount, v?.agentId, v?.via], [true, DEV_OWNER, 1565, 'mcp']);
});

test('triage agent badge is valid on testnet', async () => {
  assert.equal((await check(TRIAGE_BADGE))?.valid, true);
});

test('a made-up badge is rejected, not treated as an outage', async () => {
  const v = await check('JyP9AAAAAAAAAAAAAAAAA');
  assert.equal(v?.valid, false);
});

test('the testnet node answers: a wrong signature for a real account is rejected', async () => {
  const fake = { 0: { 0: '00'.repeat(64) } };
  assert.equal(await chain.verifySignature(DEV_OWNER, 'hello', fake), false);
});

test("report 1's real anchor verifies against the chain; a different trusted sender or decision does not", async () => {
  const row = {
    id: 1, project_id: 'demo', agent_id: 1565, owner_account: DEV_OWNER, decision: 'valid' as const,
    content_hash: '7db53ee268088136c80e48aac297fb4c6d215fd779f60b555c1fd9d691d4ac72',
    anchor_tx: 'd8400f959fda4ab7f9d69fbb43ac927a1fe2e5828a4879ef3d8042a981211788',
  };
  const TRIAGE = '3w5rLHPY2NXQxAYvvd6c9uQF6kBa3LeqM5szS4LGPVWtCGNhEU';
  assert.deepEqual(await verifyAnchor(chain, row, [TRIAGE]), { verified: true, issue: null });
  assert.equal((await verifyAnchor(chain, row, [DEV_OWNER])).verified, false, 'only trusted triage accounts count');
  assert.equal((await verifyAnchor(chain, { ...row, decision: 'junk' }, [TRIAGE])).verified, false);
});

test('an unknown transaction hash reads as unknown', async () => {
  assert.equal(await chain.txState('0'.repeat(64)), 'unknown');
});

test('ID proofs: the default statement (identity document still valid) is built from the identity providers really on testnet; junk presentations are refused', async () => {
  const { identityProofs } = await import('../src/identity.ts');
  const { ConcordiumGRPCNodeClient, credentials } = await import('@concordium/web-sdk/nodejs');
  const id = identityProofs(new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl()), 'Testnet');
  const [s] = (await id.statements()) as any[];
  assert.ok(s.idQualifier.issuers.includes(0), 'Concordium testnet IP is accepted');
  assert.equal(s.statement[0].type, 'AttributeInRange');
  assert.equal(s.statement[0].attributeTag, 'idDocExpiresAt');
  assert.equal(((await id.statements('age')) as any[])[0].statement[0].attributeTag, 'dob', 'the 18+ claim is still available');
  const r = await id.verify('4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk', 'aa'.repeat(32), [s], '{"not":"a presentation"}');
  assert.ok('error' in r);
});
