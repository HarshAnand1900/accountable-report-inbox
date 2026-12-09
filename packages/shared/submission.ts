// What a reporter agent sends, and the exact bytes it signs. Used by both the reporter and the triage server,
// so both sides build the signed message the same way.
import { createHash, createPublicKey, verify } from 'node:crypto';

// CIS-8: an agent may sign with its own key from another chain (here a Solana-style ed25519 key), which its
// owner linked to their Concordium account on the CIS-8 contract. Namespace = Solana devnet (CAIP-2).
export const AGENT_KEY = { namespace: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', keyType: 'ed25519', scheme: 'solana-ed25519' } as const;
// An Ethereum / EVM agent key (the kind ERC-8004 agents on Base or Ethereum already have). Default namespace = Base Sepolia;
// an agent may send any `eip155:<chain id>` it registered the key under.
export const EVM_AGENT_KEY = { namespace: 'eip155:84532', keyType: 'secp256k1-uncompressed', scheme: 'ethereum-personal-sign' } as const;

export function verifyAgentSignature(publicKeyHex: unknown, message: string, signatureHex: unknown): boolean {
  if (typeof publicKeyHex !== 'string' || typeof signatureHex !== 'string') return false;
  if (!/^[0-9a-f]{64}$/i.test(publicKeyHex) || !/^[0-9a-f]{128}$/i.test(signatureHex)) return false;
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(publicKeyHex, 'hex').toString('base64url') }, format: 'jwk' });
  return verify(null, Buffer.from(message, 'utf8'), key, Buffer.from(signatureHex, 'hex'));
}

export type Kind = 'security' | 'bug';
export const SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;

export interface Report {
  kind: Kind;
  title: string;
  description: string;
  severity?: (typeof SEVERITIES)[number]; // required for security reports
  ref?: string; // optional https link this report is about, e.g. the GitHub pull request it vouches for
}

export interface Submission {
  projectId: string;
  ownerAccount: string; // Concordium account that owns the agent; it signs the submission
  badge: string;        // the agent's Verified by Concordium badge (CIS-2 token address)
  report: Report;
  nonce: string;        // random, single use: stops replaying the same signed submission
  expiresAt: number;    // unix ms; the server rejects expired submissions
}

// The badged agent owned by `payTo` (the inbox's fee account): its id, or null if none. With `want`, only that agent
// counts. Used by agents before paying, and by the inbox to publish its own agent id.
export async function inboxAgentOf(payTo: string, registryUrl = 'https://agent-registry-mcp.concordium.com/', want?: number, network: 'testnet' | 'mainnet' = 'testnet'): Promise<number | null> {
  const res = await fetch(new URL(`v1/check-badge/${encodeURIComponent(payTo)}?network=${network}`, registryUrl));
  if (!res.ok) return null;
  const body = await res.json();
  const agent = (body.agents ?? []).find((a: any) => a.badge_valid === true && a.on_chain?.owner_account === payTo && (want === undefined || Number(a.token_id) === want));
  return agent ? Number(agent.token_id) : null;
}

export const LIMITS ={ titleMax: 200, descriptionMax: 20_000, maxLifetimeMs: 15 * 60_000 };

// Returns an error message, or null if the report has the fields its kind needs. Plain rules only, no AI.
export function reportProblem(r: unknown): string | null {
  if (!r || typeof r !== 'object') return 'report (object) is required';
  const { kind, title, description, severity } = r as Record<string, unknown>;
  if (kind !== 'security' && kind !== 'bug') return "report.kind must be 'security' or 'bug'";
  if (typeof title !== 'string' || !title.trim() || title.length > LIMITS.titleMax)
    return `report.title is required (max ${LIMITS.titleMax} chars)`;
  if (typeof description !== 'string' || !description.trim() || description.length > LIMITS.descriptionMax)
    return `report.description is required (max ${LIMITS.descriptionMax} chars)`;
  if (kind === 'security' && !SEVERITIES.includes(severity as never))
    return `security reports need report.severity: ${SEVERITIES.join(', ')}`;
  if (kind === 'bug' && severity !== undefined && !SEVERITIES.includes(severity as never))
    return `report.severity must be one of ${SEVERITIES.join(', ')}`;
  const { ref } = r as Record<string, unknown>;
  if (ref !== undefined && (typeof ref !== 'string' || ref.length > 500 || !/^https:\/\/\S+$/.test(ref)))
    return 'report.ref must be an https URL (max 500 chars)';
  return null;
}

// The report's fingerprint. Only this hash ever goes on-chain, never the content.
export function reportHash(r: Report): string {
  // ref is hashed only when present, so hashes of reports without one are unchanged.
  return sha256(JSON.stringify(r.ref ? [r.kind, r.title, r.description, r.severity ?? null, r.ref] : [r.kind, r.title, r.description, r.severity ?? null]));
}

// The exact message the owner account signs. Fixed field order, so both sides produce identical bytes.
export function signedMessage(s: Submission): string {
  return JSON.stringify(['accountable-report-inbox/v1', s.projectId, s.ownerAccount, s.badge, reportHash(s.report), s.nonce, s.expiresAt]);
}

// A dispute: the report's owner says "this Junk was wrong" with a RegisterData transaction from their own account.
// It changes no money and no reputation; it is a public mark on the maintainer's side of the record (no arbiter).
export const DISPUTE_WINDOW_MS = 14 * 24 * 60 * 60_000; // after the Junk decision
export const disputeBytes = (reportId: number, projectId: string) =>
  Buffer.from('ARI' + JSON.stringify({ v: 1, x: 'dispute', r: reportId, p: projectId }), 'utf8');

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
