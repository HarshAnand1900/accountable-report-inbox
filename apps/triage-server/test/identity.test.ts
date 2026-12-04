// The checks that run after the zero-knowledge proof itself verifies (that part needs a real wallet; see live run).
// Run from the repo root: node --test apps/triage-server/test/identity.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkRequest } from '../src/identity.ts';

const statement = [{ type: 'AttributeInRange', attributeTag: 'dob', lower: '18000101', upper: '20081202' }];
const expected = [{ idQualifier: { type: 'cred', issuers: [0, 1, 3] }, statement }] as any;
const request = (over: object = {}) => ({ challenge: 'c1', credentialStatements: [{ id: 'did:ccd:testnet:cred:ab', statement }], ...over }) as any;

test('a proof of the issued statement, for the issued challenge, from an accepted provider passes', () => {
  assert.equal(checkRequest(request(), 'c1', expected, 3), null);
});

test('the same statement with fields in another order (as the SDK returns it) still matches', () => {
  const reordered = [{ upper: '20081202', lower: '18000101', attributeTag: 'dob', type: 'AttributeInRange' }];
  assert.equal(checkRequest(request({ credentialStatements: [{ id: 'x', statement: reordered }] }), 'c1', expected, 0), null);
});

test('another challenge, another statement, extra credentials or an unknown provider are refused', () => {
  assert.match(checkRequest(request(), 'c2', expected, 0)!, /different challenge/);
  const younger = [{ ...statement[0], upper: '20151202' }]; // proves only "10+"
  assert.match(checkRequest(request({ credentialStatements: [{ id: 'x', statement: younger }] }), 'c1', expected, 0)!, /different statement/);
  assert.match(checkRequest(request({ credentialStatements: [] }), 'c1', expected, 0)!, /exactly one/);
  assert.match(checkRequest(request(), 'c1', expected, 9)!, /identity provider/);
});

test('Verify & Access (V1): the request uses the real SDK, is anchored first, and round-trips through JSON', async () => {
  const { identityProofs } = await import('../src/identity.ts');
  const { VerificationRequestV1 } = await import('@concordium/web-sdk');
  const client = { async *getIdentityProviders() { yield { ipIdentity: 0 }; yield { ipIdentity: 3 }; } } as any;
  const anchored: Uint8Array[] = [];
  const json = await identityProofs(client, 'Testnet').requestV1('doc', 'https://inbox.example', async (d) => (anchored.push(d), 'ab'.repeat(32)));
  assert.equal(anchored.length, 1);
  const anchor = VerificationRequestV1.decodeAnchor(anchored[0]);
  assert.equal(anchor.type, 'CCDVRA');
  const back = VerificationRequestV1.fromJSON(JSON.parse(JSON.stringify(json)));
  assert.deepEqual(Buffer.from(anchor.hash), Buffer.from(VerificationRequestV1.computeAnchorHash(back.context, back.subjectClaims)), 'anchor = hash of this exact request');
  const claim = back.subjectClaims[0] as any;
  assert.deepEqual(claim.source, ['accountCredential'], 'account credentials only, so the proof ties to an account');
  assert.equal(claim.issuers.length, 2);
  assert.equal(claim.statements[0].attributeTag, 'idDocExpiresAt');

  // 'person' asks the wallet to reveal the document's issuer, type and number too.
  const person = VerificationRequestV1.fromJSON(JSON.parse(JSON.stringify(await identityProofs(client, 'Testnet').requestV1('person', 'https://inbox.example', async () => 'ab'.repeat(32)))));
  const st = (person.subjectClaims[0] as any).statements;
  assert.equal(st[0].attributeTag, 'idDocExpiresAt');
  assert.deepEqual(st.slice(1).map((x: any) => [x.type, x.attributeTag]), [['RevealAttribute', 'idDocIssuer'], ['RevealAttribute', 'idDocType'], ['RevealAttribute', 'idDocNo']]);
});
