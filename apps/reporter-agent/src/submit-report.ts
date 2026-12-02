// Client SDK: submit one report to an Accountable Report Inbox in a single call.
//   const result = await submitReport(report, { inboxUrl, projectId, account, accountKey, badge });
// It signs the submission, and if the inbox asks for a fee (HTTP 402) it checks the inbox first, then pays over x402
// (gas paid by the facilitator's sponsor) and resends. Nothing is paid when the inbox rejects the agent.
import { createPrivateKey, createPublicKey, randomUUID, sign } from 'node:crypto';
import { AccountAddress, buildBasicAccountSigner, signMessage } from '@concordium/web-sdk';
import { ExactConcordiumScheme } from '@x402/concordium/exact/client';
import { encodePaymentSignatureHeader } from '@x402/core/http';
import { signedMessage, type Report, type Submission } from '../../../packages/shared/submission.ts';

export interface SubmitOptions {
  inboxUrl: string;        // e.g. http://localhost:3000
  projectId: string;
  account: string;         // owner's Concordium account (pays the fee, receives refunds)
  accountKey: string;      // that account's signing key (hex)
  badge: string;           // the agent's Verified by Concordium badge
  agentKey?: string;       // optional: the agent's own ed25519 key (PKCS#8 hex), linked on CIS-8; signs instead of the account
  maxFeeCcd?: number;      // never pay more than this (default 150 CCD, the inbox fee ceiling)
  // Tokens this agent may pay fees in, with a limit each, e.g. { EUDemo: 10 }. Any token not listed is refused, so an
  // inbox can't switch an agent to a currency its owner never agreed to.
  maxFeeTokens?: Record<string, number>;
  verifyInbox?: boolean;   // check that the fee goes to an account with a valid agent badge (default true)
  maxJunkRate?: number;    // refuse a project that marked more than this share of its decided reports junk (default 0.5, from 3 decisions)
  registryUrl?: string;
  log?: (message: string) => void;
}

export interface SubmitResult {
  ok: boolean;             // true when the report was accepted (201)
  status: number;          // final HTTP status (or 0 when this client refused to pay)
  body: any;               // the inbox's answer, or { error } when this client refused
  paid?: { feeCcd: number; asset: string; payTo: string; inboxAgent: number | null }; // feeCcd: the fee in `asset`
}

// Is `payTo` an account that owns at least one agent with a valid badge? Returns that agent's id, or null.
export async function inboxAgentOf(payTo: string, registryUrl = 'https://agent-registry-mcp.concordium.com/'): Promise<number | null> {
  const res = await fetch(new URL(`v1/check-badge/${encodeURIComponent(payTo)}?network=testnet`, registryUrl));
  if (!res.ok) return null;
  const body = await res.json();
  const agent = (body.agents ?? []).find((a: any) => a.badge_valid === true && a.on_chain?.owner_account === payTo);
  return agent ? Number(agent.token_id) : null;
}

// "EUDemo:10,Other:5" → { EUDemo: 10, Other: 5 } (the MAX_FEE_TOKENS env format).
export const parseFeeTokens = (s = '') =>
  Object.fromEntries(s.split(',').map((p) => p.split(':')).filter(([t, n]) => t?.trim() && n?.trim() && Number(n) >= 0).map(([t, n]) => [t.trim(), Number(n)]));

export async function submitReport(report: Report, o: SubmitOptions): Promise<SubmitResult> {
  const log = o.log ?? (() => {});
  const account = AccountAddress.fromBase58(o.account);
  const signer = buildBasicAccountSigner(o.accountKey);
  const submission: Submission = {
    projectId: o.projectId, ownerAccount: o.account, badge: o.badge, report,
    nonce: randomUUID(), expiresAt: Date.now() + 10 * 60_000,
  };

  // 1. Sign: with the agent's own CIS-8-linked key if given, else with the owner account's key.
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (o.agentKey) {
    const key = createPrivateKey({ key: Buffer.from(o.agentKey, 'hex'), format: 'der', type: 'pkcs8' });
    const publicKey = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
    headers['X-Agent-Signature'] = b64({ publicKey, signature: sign(null, Buffer.from(signedMessage(submission)), key).toString('hex') });
    log(`signing with the agent's CIS-8 key ${publicKey.slice(0, 12)}…`);
  } else {
    headers['X-Report-Signature'] = b64(await signMessage(account, signedMessage(submission), signer));
  }
  const url = `${o.inboxUrl.replace(/\/$/, '')}/projects/${encodeURIComponent(o.projectId)}/reports`;
  const body = JSON.stringify(submission);

  // 2. First try. Anything but 402 is the final answer (accepted for free, or rejected before any fee).
  const first = await fetch(url, { method: 'POST', headers, body });
  const firstBody = await first.json();
  // The inbox says when the owner hasn't proved a verified human yet: pass it on, so the agent's human sees it.
  if (firstBody?.owner?.idVerified === false && firstBody.owner.verifyAt)
    log(`tip: the owner account isn't ID-verified yet. Its human can prove it once (Concordium wallet, zero-knowledge) at ${firstBody.owner.verifyAt}`);
  if (first.status !== 402) return { ok: first.status === 201, status: first.status, body: firstBody };

  // 3. The inbox wants a fee. Check it before paying: an agent should never pay an unknown or greedy inbox.
  const option = firstBody.accepts?.[0];
  const feeCcd = Number(option?.amount) / 1e6;
  const refuse = (error: string): SubmitResult => (log(`not paying: ${error}`), { ok: false, status: 0, body: { error, inbox: firstBody } });
  const asset = !option?.asset || option.asset.toUpperCase() === 'CCD' ? 'CCD' : String(option.asset);
  const tokenLimit = Object.entries(o.maxFeeTokens ?? {}).find(([t]) => t.toLowerCase() === asset.toLowerCase())?.[1];
  const limit = asset === 'CCD' ? (o.maxFeeCcd ?? 150) : tokenLimit;
  if (!option || limit === undefined) return refuse(`unsupported payment option (${asset}); allow it in maxFeeTokens to pay in it`);
  if (!(feeCcd >= 0) || feeCcd > limit) return refuse(`fee ${feeCcd} ${asset} is above the limit of ${limit} ${asset}`);
  // A project that marks most reports junk keeps most fees (for the public-good fund): don't pay one.
  const proj = firstBody.project;
  if (proj && proj.decided >= 3 && proj.junkRate > (o.maxJunkRate ?? 0.5))
    return refuse(`project ${proj.id} marked ${Math.round(proj.junkRate * 100)}% of ${proj.decided} decided reports junk (limit ${Math.round((o.maxJunkRate ?? 0.5) * 100)}%)`);
  if (proj && !proj.trusted) log(`note: project ${proj.id} is not on this inbox's trusted list; its decisions count only there`);
  let inboxAgent: number | null = null;
  if (o.verifyInbox !== false) {
    inboxAgent = await inboxAgentOf(option.payTo, o.registryUrl).catch(() => null);
    if (inboxAgent === null) return refuse(`the fee would go to ${option.payTo}, which has no valid agent badge`);
    log(`inbox ${option.payTo} is badged agent #${inboxAgent}`);
  }
  log(`tier ${firstBody.tier}: paying ${feeCcd} ${asset} to ${option.payTo} (gas paid by sponsor ${option.extra?.feePayer})`);

  // 4. Build and sign the payment (sent to the chain by the facilitator, not by us), then resend with it attached.
  const scheme = new ExactConcordiumScheme({ accountAddress: account, signer });
  const partial = await scheme.createPaymentPayload(firstBody.x402Version, option);
  const paymentPayload = { x402Version: firstBody.x402Version, resource: firstBody.resource, accepted: option, payload: partial.payload };
  const paid = { feeCcd, asset, payTo: option.payTo, inboxAgent };
  const second = await fetch(url, { method: 'POST', headers: { ...headers, 'PAYMENT-SIGNATURE': encodePaymentSignatureHeader(paymentPayload) }, body });
  const result = await second.json();

  // The facilitator can report failure after the transfer went through. Ask the inbox to check the chain; no new payment.
  if (second.status === 402 && result.transaction) {
    log('checking the payment on-chain instead of paying again...');
    const confirm = await fetch(`${url}/confirm`, { method: 'POST', headers, body: JSON.stringify({ ...submission, transaction: result.transaction }) });
    return { ok: confirm.status === 201, status: confirm.status, body: await confirm.json(), paid };
  }
  return { ok: second.status === 201, status: second.status, body: result, paid };
}
