// Carries out a decision: move the money (refund or keep), then anchor the decision on-chain.
// Safe to run again at any time: each step saves its transaction hash before sending, and is skipped once done.
import { createHash } from 'node:crypto';
import { escrowOf, escrowParams, type Chain, type PreparedTx } from './chain.ts';
import type { Db, ReportRow } from './db.ts';

// How long a saved-but-unseen transaction is trusted to still show up before it is sent again. Our transactions expire
// 5 min after they are built (chain.ts), so one still unseen 10 min after we first had its hash can never land.
export const RESEND_AFTER_MS = 10 * 60_000;
// The inbox's own auto-refund delay; the escrow contract allows refund_expired an hour earlier (counted from the deposit).
const ESCROW_REFUND_AFTER_MS = 30 * 24 * 60 * 60_000;
// When this process first had each saved hash. After a restart the clock starts again: a later resend, never an early one.
const firstSeen = new Map<string, number>();

export interface AnchorRecord {
  v: 1;
  r: number;   // report id
  p: string;   // project id
  a: number;   // agent id (CIS-8004 token id)
  o: string;   // owner account
  d: string;   // decision
  h: string;   // sha256 of the report content (never the content itself)
  s?: string;  // signed decisions only: base64url sha256 of "<maintainer account>\n<signature JSON>"
  u?: number;  // duplicate decisions only: the earlier report (same project) this one repeats
}

type AnchorRow = Pick<ReportRow, 'id' | 'project_id' | 'agent_id' | 'owner_account' | 'decision' | 'content_hash'> & Partial<Pick<ReportRow, 'decision_signer' | 'decision_sig' | 'duplicate_of'>>;

// What a maintainer signs with their Concordium Wallet to make a decision their own, not just the operator's.
// A duplicate adds the report it repeats (the dashboard appends the same line to the message it gets for "duplicate").
export const decisionMessage = (r: Pick<ReportRow, 'id' | 'project_id' | 'content_hash'>, decision: string, duplicateOf?: number | null) =>
  `Accountable Report Inbox decision\nreport: ${r.id}\nproject: ${r.project_id}\ncontent: ${r.content_hash}\ndecision: ${decision}` + (duplicateOf != null ? `\nduplicate of: ${duplicateOf}` : '');

export const signatureHash = (signer: string, sig: string) => createHash('sha256').update(`${signer}\n${sig}`).digest('base64url');

// The bytes written on-chain with RegisterData. Compact JSON so it is readable on CCDExplorer. Max 256 bytes.
// Unsigned decisions give the same bytes as before signing existed, so old anchors still verify.
export function anchorBytes(r: AnchorRow): Uint8Array {
  const rec: AnchorRecord = { v: 1, r: r.id, p: r.project_id, a: r.agent_id, o: r.owner_account, d: r.decision!, h: r.content_hash };
  if (r.decision_signer && r.decision_sig) rec.s = signatureHash(r.decision_signer, r.decision_sig);
  if (r.duplicate_of != null) rec.u = r.duplicate_of;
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
  const signatureVerified = await chain.verifySignature(r.decision_signer, decisionMessage(r, r.decision!, r.duplicate_of), JSON.parse(r.decision_sig));
  // A signature we can't confirm is never reported as verified. Not `false` either: the node may just be busy (verifySignature
  // can't tell that apart from a wrong signature), so it stays unconfirmed and is checked again next time.
  if (!signatureVerified) return { verified: null, issue: "the anchor matches, but the maintainer's signature could not be confirmed (node busy, or the account's keys changed); try again", signatureVerified };
  return { verified: true, issue: null, signatureVerified };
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
export async function step(
  chain: Chain,
  saved: string | null,
  now: () => number,
  prepare: () => Promise<PreparedTx>,
  save: (hash: string) => void,
  waitMs: number,
  retryFailed: boolean,
): Promise<boolean> {
  if (saved) {
    if (!firstSeen.has(saved)) firstSeen.set(saved, now());
    const state = await waitFinal(chain, saved, waitMs);
    if (state === 'finalized') return true;
    // A failed transaction moved nothing, so sending a new one is safe. Only on a maintainer's retry: an automatic
    // retry while the cause lasts (token paused, account off the allow-list, low balance) would burn gas every hour.
    if (state === 'failed') {
      if (!retryFailed) throw new Error(`transaction ${saved} failed on-chain; the maintainer can retry it from the dashboard`);
    } else if (state === 'pending' || now() - firstSeen.get(saved)! < RESEND_AFTER_MS) {
      return false; // still on its way: check again later
    } // else: never seen for a long time, so it was never sent
  }
  const tx = await prepare();
  firstSeen.set(tx.hash, now());
  save(tx.hash);
  const sent = (await tx.submit()) || tx.hash;
  if (sent !== tx.hash) { firstSeen.set(sent, now()); save(sent); } // trust the node's hash, or a retry would look for the wrong one and pay twice
  return (await waitFinal(chain, sent, waitMs)) === 'finalized';
}

// Returns the report after doing as much as possible. Status ANCHORED means fully done.
// retryFailed: resend a step whose transaction failed on-chain (a maintainer's retry, never the hourly job).
export async function finishReport(db: Db, chain: Chain, id: number, waitMs = 60_000, now = Date.now, retryFailed = false): Promise<ReportRow> {
  let r = db.report(id)!;

  if (r.status === 'DECIDED') {
    const needsTransfer = r.fee_micro > 0 && r.payout_to;
    if (needsTransfer) {
      const memo = `ARI ${r.decision === 'junk' ? 'keep' : 'refund'} report ${r.id}`;
      // An escrow fee leaves the contract only through it: the maintainer's own decide (its hash is saved as payout_tx
      // before this runs, so this step just confirms it), or after 30 days the contract's refund_expired, which anyone may call.
      const escrow = r.escrow ? escrowOf(chain, r) : undefined;
      const prepare = escrow
        ? () => escrow.prepare('refund_expired', escrowParams.refund(r.id))
        : () => chain.prepareTransfer(r.payout_to!, r.fee_micro, memo, r.currency);
      // Anyone may call refund_expired on the contract (the owner too, an hour before the inbox's own 30 days). If someone
      // already did, the fee is back with the owner: sending ours would only fail, so this step is done.
      const held = escrow && r.decision === 'expired' ? await escrow.deposit(r.id) : undefined;
      if (held?.settled && held.settled !== 'expired') throw new Error(`report ${r.id}: the contract settled it as ${held.settled}, not expired; hand in the maintainer's decide tx`);
      const refundedOnChain = held?.settled === 'expired';
      // The contract counts 30 days (less an hour) from the deposit, the inbox from the report. A deposit that landed late
      // (node down, retried hourly) would make our refund_expired fail on chain and stick there: wait until it is due.
      if (held && !refundedOnChain && !r.payout_tx && held.at !== undefined && now() < held.at + ESCROW_REFUND_AFTER_MS) return r;
      const done = refundedOnChain || (await step(chain, r.payout_tx, now, prepare, (h) => db.setPayoutTx(id, h), waitMs, retryFailed));
      if (!done) return db.report(id)!;
    }
    db.setStatus(id, 'PAID_OUT');
    r = db.report(id)!;
  }

  if (r.status === 'PAID_OUT') {
    const done = await step(chain, r.anchor_tx, now, () => chain.prepareAnchor(anchorBytes(r)), (h) => db.setAnchorTx(id, h), waitMs, retryFailed);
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
  const escrow = r.escrow ? escrowOf(chain, r) : undefined;
  if (!escrow) return true;
  if (r.escrow_tx && (await chain.txState(r.escrow_tx)) === 'failed') {
    db.setEscrowOff(id);
    return true;
  }
  return step(chain, r.escrow_tx, now,
    () => escrow.prepare('deposit', escrowParams.deposit(r.id, r.project_id, r.payer!, r.agent_id!), r.fee_micro), (h) => db.setEscrowTx(id, h), waitMs, false);
}
