// Carries out a decision: move the money (refund or keep), then anchor the decision on-chain.
// Safe to run again at any time: each step saves its transaction hash before sending, and is skipped once done.
import { createHash } from 'node:crypto';
import { escrowParams, type Chain, type PreparedTx } from './chain.ts';
import type { Db, ReportRow } from './db.ts';

// How long a saved-but-unseen transaction is trusted to still show up before it is sent again.
// shortcut: assumes a tx the node has never seen after 10 min was never sent (crash between save and send); fine on testnet.
const RESEND_AFTER_MS = 10 * 60_000;

export interface AnchorRecord {
  v: 1;
  r: number;   // report id
  p: string;   // project id
  a: number;   // agent id (CIS-8004 token id)
  o: string;   // owner account
  d: string;   // decision
  h: string;   // sha256 of the report content (never the content itself)
  s?: string;  // signed decisions only: base64url sha256 of "<maintainer account>\n<signature JSON>"
}

type AnchorRow = Pick<ReportRow, 'id' | 'project_id' | 'agent_id' | 'owner_account' | 'decision' | 'content_hash'> & Partial<Pick<ReportRow, 'decision_signer' | 'decision_sig'>>;

// What a maintainer signs with their Concordium Wallet to make a decision their own, not just the operator's.
export const decisionMessage = (r: Pick<ReportRow, 'id' | 'project_id' | 'content_hash'>, decision: string) =>
  `Accountable Report Inbox decision\nreport: ${r.id}\nproject: ${r.project_id}\ncontent: ${r.content_hash}\ndecision: ${decision}`;

export const signatureHash = (signer: string, sig: string) => createHash('sha256').update(`${signer}\n${sig}`).digest('base64url');

// The bytes written on-chain with RegisterData. Compact JSON so it is readable on CCDExplorer. Max 256 bytes.
// Unsigned decisions give the same bytes as before signing existed, so old anchors still verify.
export function anchorBytes(r: AnchorRow): Uint8Array {
  const rec: AnchorRecord = { v: 1, r: r.id, p: r.project_id, a: r.agent_id, o: r.owner_account, d: r.decision!, h: r.content_hash };
  if (r.decision_signer && r.decision_sig) rec.s = signatureHash(r.decision_signer, r.decision_sig);
  const bytes = Buffer.from('ARI' + JSON.stringify(rec), 'utf8');
  if (bytes.length > 256) throw new Error(`anchor is ${bytes.length} bytes, max 256`);
  return bytes;
}

// Checks one decision against the chain: the anchor must be sent by a trusted triage account, and its bytes must say
// exactly what our database says. Anyone can write "ARI{...}" with RegisterData, so the sender check is what matters.
export async function verifyAnchor(
  chain: Chain,
  r: AnchorRow & Pick<ReportRow, 'anchor_tx'>,
  trustedSenders: readonly string[],
): Promise<{ verified: boolean | null; issue: string | null; signatureVerified?: boolean }> {
  if (!r.anchor_tx) return { verified: null, issue: 'not anchored yet' };
  const read = () => chain.readAnchor(r.anchor_tx!);
  let onChain;
  try { onChain = await read(); } catch {
    await new Promise((ok) => setTimeout(ok, 2000)); // testnet nodes give brief 502s: one retry
    try { onChain = await read(); } catch { return { verified: null, issue: 'the testnet node did not answer (not a mismatch); try again in a minute' }; }
  }
  if (!onChain) return { verified: false, issue: 'anchor transaction not found on-chain as finalized RegisterData' };
  if (!trustedSenders.includes(onChain.sender)) return { verified: false, issue: `anchor sent by ${onChain.sender}, not a trusted triage account` };
  if (!onChain.data.equals(Buffer.from(anchorBytes(r)))) return { verified: false, issue: 'on-chain record differs from this decision' };
  if (!r.decision_signer || !r.decision_sig) return { verified: true, issue: null };
  // The anchor holds the signature's hash; this checks the signature itself against the maintainer's on-chain keys.
  const signatureVerified = await chain.verifySignature(r.decision_signer, decisionMessage(r, r.decision!), JSON.parse(r.decision_sig));
  return { verified: true, issue: signatureVerified ? null : "the maintainer's signature could not be confirmed (node busy or keys changed); try again", signatureVerified };
}

export async function waitFinal(chain: Chain, hash: string, waitMs: number): Promise<'finalized' | 'failed' | 'pending' | 'unknown'> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const state = await chain.txState(hash);
    if (state === 'finalized' || state === 'failed' || Date.now() >= deadline) return state;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// One step (payout or anchor): reuse the saved hash if there is one, else prepare, save the hash, send.
async function step(
  chain: Chain,
  saved: string | null,
  ageMs: number, // time since the decision
  prepare: () => Promise<PreparedTx>,
  save: (hash: string) => void,
  waitMs: number,
  retryFailed: boolean,
): Promise<boolean> {
  if (saved) {
    const state = await waitFinal(chain, saved, waitMs);
    if (state === 'finalized') return true;
    // A failed transaction moved nothing, so sending a new one is safe. Only on a maintainer's retry: an automatic
    // retry while the cause lasts (token paused, account off the allow-list, low balance) would burn gas every hour.
    if (state === 'failed') {
      if (!retryFailed) throw new Error(`transaction ${saved} failed on-chain; the maintainer can retry it from the dashboard`);
    } else if (state === 'pending' || ageMs < RESEND_AFTER_MS) {
      return false; // still on its way: check again later
    } // else: never seen for a long time, so it was never sent
  }
  const tx = await prepare();
  save(tx.hash);
  const sent = (await tx.submit()) || tx.hash;
  if (sent !== tx.hash) save(sent); // trust the node's hash, or a retry would look for the wrong one and pay twice
  return (await waitFinal(chain, sent, waitMs)) === 'finalized';
}

// Returns the report after doing as much as possible. Status ANCHORED means fully done.
// retryFailed: resend a step whose transaction failed on-chain (a maintainer's retry, never the hourly job).
export async function finishReport(db: Db, chain: Chain, id: number, waitMs = 60_000, now = Date.now, retryFailed = false): Promise<ReportRow> {
  let r = db.report(id)!;
  const decidedAt = r.decided_at ?? 0;

  if (r.status === 'DECIDED') {
    const needsTransfer = r.fee_micro > 0 && r.payout_to;
    if (needsTransfer) {
      const memo = `ARI ${r.decision === 'junk' ? 'keep' : 'refund'} report ${r.id}`;
      // An escrow fee leaves the contract only through it: the maintainer's own decide (its hash is saved as payout_tx
      // before this runs, so this step just confirms it), or after 30 days the contract's refund_expired, which anyone may call.
      const prepare = r.escrow && chain.escrow
        ? () => chain.escrow!.prepare('refund_expired', escrowParams.refund(r.id))
        : () => chain.prepareTransfer(r.payout_to!, r.fee_micro, memo, r.currency);
      // Anyone may call refund_expired on the contract (the owner too, an hour before the inbox's own 30 days). If someone
      // already did, the fee is back with the owner: sending ours would only fail, so this step is done.
      const refundedOnChain = r.escrow && chain.escrow && r.decision === 'expired' && !!(await chain.escrow.deposit(r.id))?.settled;
      const done = refundedOnChain || (await step(chain, r.payout_tx, now() - decidedAt, prepare, (h) => db.setPayoutTx(id, h), waitMs, retryFailed));
      if (!done) return db.report(id)!;
    }
    db.setStatus(id, 'PAID_OUT');
    r = db.report(id)!;
  }

  if (r.status === 'PAID_OUT') {
    const done = await step(chain, r.anchor_tx, now() - decidedAt, () => chain.prepareAnchor(anchorBytes(r)), (h) => db.setAnchorTx(id, h), waitMs, retryFailed);
    if (!done) return db.report(id)!;
    db.setStatus(id, 'ANCHORED');
  }
  return db.report(id)!;
}

// Moves a report's fee from the inbox account into the escrow contract (after x402 paid the inbox). True once it is
// final. A deposit the chain refused (e.g. no maintainer registered) moved nothing: the report then stays on the normal
// path, where the inbox account itself refunds or keeps the fee.
export async function depositReport(db: Db, chain: Chain, id: number, waitMs = 60_000, now = Date.now): Promise<boolean> {
  const r = db.report(id)!;
  if (!r.escrow || !chain.escrow) return true;
  if (r.escrow_tx && (await chain.txState(r.escrow_tx)) === 'failed') {
    db.setEscrowOff(id);
    return true;
  }
  return step(chain, r.escrow_tx, now() - r.created_at,
    () => chain.escrow!.prepare('deposit', escrowParams.deposit(r.id, r.project_id, r.payer!), r.fee_micro), (h) => db.setEscrowTx(id, h), waitMs, false);
}
