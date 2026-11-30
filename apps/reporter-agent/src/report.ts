// Reporter agent: sign a report with the owner account's key, send it, pay the 402 fee over x402, resend.
// Run from the repo root:
//   node --env-file=.env apps/reporter-agent/src/report.ts [report.json]
//   node --env-file=.env --env-file=.env.spam apps/reporter-agent/src/report.ts apps/reporter-agent/reports/junk.json
import { readFile } from 'node:fs/promises';
import { createPrivateKey, createPublicKey, randomUUID, sign } from 'node:crypto';
import { AccountAddress, buildBasicAccountSigner, signMessage } from '@concordium/web-sdk';
import { ExactConcordiumScheme } from '@x402/concordium/exact/client';
import { encodePaymentSignatureHeader } from '@x402/core/http';
import { signedMessage, type Report, type Submission } from '../../../packages/shared/submission.ts';

const TRIAGE_URL = process.env.TRIAGE_URL ?? 'http://localhost:3000';
const PROJECT_ID = process.env.PROJECT_ID ?? 'demo';
const ACCOUNT = process.env.REPORTER_ACCOUNT;
const KEY = process.env.REPORTER_PRIVATE_KEY;
const BADGE = process.env.REPORTER_BADGE;
if (!ACCOUNT || !KEY || !BADGE) throw new Error('REPORTER_ACCOUNT, REPORTER_PRIVATE_KEY and REPORTER_BADGE must be set in .env');

const reportFile = process.argv[2] ?? new URL('../reports/security.json', import.meta.url);
const report: Report = JSON.parse(await readFile(reportFile, 'utf8'));
const account = AccountAddress.fromBase58(ACCOUNT);
const signer = buildBasicAccountSigner(KEY);

// 1. Build the submission and sign it with the owner account's key (proves this account sent it).
const submission: Submission = {
  projectId: PROJECT_ID,
  ownerAccount: ACCOUNT,
  badge: BADGE,
  report,
  nonce: randomUUID(),
  expiresAt: Date.now() + 10 * 60_000,
};
// With AGENT_KEY (linked on CIS-8 by link-key.ts) the agent signs with its own key; otherwise the owner account signs.
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64');
const headers: Record<string, string> = { 'Content-Type': 'application/json' };
if (process.env.AGENT_KEY) {
  const key = createPrivateKey({ key: Buffer.from(process.env.AGENT_KEY, 'hex'), format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
  headers['X-Agent-Signature'] = b64({ publicKey, signature: sign(null, Buffer.from(signedMessage(submission)), key).toString('hex') });
  console.log(`signing with the agent's CIS-8 key ${publicKey.slice(0, 12)}…`);
} else {
  headers['X-Report-Signature'] = b64(await signMessage(account, signedMessage(submission), signer));
}
const url = `${TRIAGE_URL}/projects/${PROJECT_ID}/reports`;
const body = JSON.stringify(submission);
console.log(`submitting "${report.title}" as agent ${BADGE}`);

// 2. Send it. A verified agent gets 402 with the fee; anything else is the final answer.
const first = await fetch(url, { method: 'POST', headers, body });
const firstBody = await first.json();
if (first.status !== 402) {
  console.log('status:', first.status, firstBody);
  process.exit(first.ok ? 0 : 1);
}
const option = firstBody.accepts[0];
console.log(`tier ${firstBody.tier}: fee ${Number(option.amount) / 1e6} CCD to ${option.payTo} (gas paid by sponsor ${option.extra.feePayer})`);

// 3. Build and sign the payment. This does not send anything to the chain; the facilitator does.
const scheme = new ExactConcordiumScheme({ accountAddress: account, signer });
const partial = await scheme.createPaymentPayload(firstBody.x402Version, option);
const paymentPayload = { x402Version: firstBody.x402Version, resource: firstBody.resource, accepted: option, payload: partial.payload };

// 4. Resend the same signed submission with the payment attached.
const second = await fetch(url, { method: 'POST', headers: { ...headers, 'PAYMENT-SIGNATURE': encodePaymentSignatureHeader(paymentPayload) }, body });
const result = await second.json();
console.log('status:', second.status, result);

// The facilitator can report failure after the payment was sent. Ask the server to check the chain; no new payment.
if (second.status === 402 && result.transaction) {
  console.log('checking the payment on-chain instead of paying again...');
  const confirm = await fetch(`${url}/confirm`, { method: 'POST', headers, body: JSON.stringify({ ...submission, transaction: result.transaction }) });
  console.log('confirm status:', confirm.status, await confirm.json());
}
