// Client SDK: submit one report to an Accountable Report Inbox in a single call.
//   const result = await submitReport(report, { inboxUrl, projectId, account, accountKey, badge });
// It signs the submission, and if the inbox asks for a fee (HTTP 402) it checks the inbox first, then pays over x402
// (gas paid by the facilitator's sponsor) and resends. Nothing is paid when the inbox rejects the agent.
import { createPrivateKey, createPublicKey, randomUUID, sign } from 'node:crypto';
import { AccountAddress, ContractAddress, Parameter, ReceiveName, ReturnValue, TokenId, buildBasicAccountSigner, signMessage } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { ExactConcordiumScheme } from '@x402/concordium/exact/client';
import { encodePaymentSignatureHeader } from '@x402/core/http';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { EVM_AGENT_KEY, inboxAgentOf, signedMessage, type Report, type Submission } from '../../../packages/shared/submission.ts';

export interface SubmitOptions {
  inboxUrl: string;        // e.g. http://localhost:3000
  projectId: string;
  account: string;         // owner's Concordium account (pays the fee, receives refunds)
  accountKey: string;      // that account's signing key (hex)
  badge: string;           // the agent's Verified by Concordium badge
  // optional: the agent's own key, linked on CIS-8; signs instead of the account. An ed25519 key (PKCS#8 hex, Solana-style)
  // or an Ethereum private key (32-byte hex, optional 0x).
  agentKey?: string;
  agentNamespace?: string; // Ethereum keys only: the eip155:<chain id> the key is registered under (default Base Sepolia)
  maxFeeCcd?: number;      // never pay more than this (default 150 CCD, the inbox fee ceiling)
  // Tokens this agent may pay fees in, with a limit each, e.g. { EUDemo: 10 }. Any token not listed is refused, so an
  // inbox can't switch an agent to a currency its owner never agreed to.
  maxFeeTokens?: Record<string, number>;
  verifyInbox?: boolean;   // check that the fee goes to an account with a valid agent badge (default true)
  // Pin the inbox: the fee must go to the account that owns this agent id (from the project's SECURITY.md line).
  // Without it, any badged account passes, and anyone can mint a badge, so a look-alike inbox could take the fee.
  inboxAgent?: number;
  tokenDecimals?: (tokenId: string) => Promise<number>; // default: read from the chain
  requireEscrow?: boolean; // pay only fees the 402 says go into the escrow contract (the inbox can't move them itself), then read the deposit back from the contract
  escrowWaitMs?: number;   // requireEscrow: how long to wait for the deposit to appear (default 2 min)
  escrowContracts?: string[]; // requireEscrow: the only contracts trusted to hold the fee, as "<index,subindex>" (default: the inbox's escrow v2 on testnet)
  readEscrowDeposit?: (contract: string, reportId: number) => Promise<{ owner: string; amount: bigint } | undefined>; // default: the chain
  maxJunkRate?: number;    // refuse a project that marked more than this share of its decided reports junk (default 0.5, from 3 decisions)
  registryUrl?: string;
  network?: 'testnet' | 'mainnet'; // the chain this agent pays on (default testnet); a 402 for any other network is refused
  log?: (message: string) => void;
}

export interface SubmitResult {
  ok: boolean;             // true when the report was accepted (201)
  status: number;          // final HTTP status (or 0 when this client refused to pay)
  body: any;               // the inbox's answer, or { error } when this client refused
  paid?: { feeCcd: number; asset: string; payTo: string; inboxAgent: number | null }; // feeCcd: the fee in `asset`
  // requireEscrow only: what the escrow contract itself holds for this report (amount in microCCD).
  escrowDeposit?: { ok: boolean; contract?: string; owner?: string; amount?: string; problem?: string };
}

export { inboxAgentOf };

// A token's decimals, read from the chain (never from the inbox): the fee in whole tokens is amount / 10^decimals.
// x402 network ids (CAIP-2: each chain's genesis hash) and public nodes.
const NETWORKS = {
  testnet: { id: 'ccd:4221332d34e1694168c2a0c0b3fd0f27', grpc: 'grpc.testnet.concordium.com' },
  mainnet: { id: 'ccd:9dd9ca4d19e9393877d2c44b70f89acb', grpc: 'grpc.mainnet.concordium.software' },
};
// requireEscrow trusts only these contracts, never the one an inbox names: a look-alike inbox could name its own contract
// whose view_deposit says whatever it likes. Same code isn't enough either (the junk fund is set at init).
const ESCROW_CONTRACTS: Record<keyof typeof NETWORKS, string[]> = { testnet: ['<13325,0>'], mainnet: [] };
const knownEscrow = (c: unknown, o: SubmitOptions) => (o.escrowContracts ?? ESCROW_CONTRACTS[o.network ?? 'testnet']).includes(String(c));
async function chainDecimals(tokenId: string, network: keyof typeof NETWORKS): Promise<number> {
  const grpc = new ConcordiumGRPCNodeClient(NETWORKS[network].grpc, 20000, credentials.createSsl());
  return (await grpc.getTokenInfo(TokenId.fromString(tokenId))).state.decimals;
}

// "EUDemo:10,Other:5" → { EUDemo: 10, Other: 5 } (the MAX_FEE_TOKENS env format).
export const parseFeeTokens = (s = '') =>
  Object.fromEntries(s.split(',').map((p) => p.split(':')).filter(([t, n]) => t?.trim() && n?.trim() && Number(n) >= 0).map(([t, n]) => [t.trim(), Number(n)]));

// Network failures (DNS, connection lost, a non-JSON reply from a proxy) become a plain answer instead of a crash.
// Before the payment is sent, retrying is safe; after it, a retry signs a new submission and could pay twice.
export async function submitReport(report: Report, o: SubmitOptions): Promise<SubmitResult> {
  const step = { paying: false };
  try {
    return await send(report, o, step);
  } catch (e: any) {
    if (!(e?.message === 'fetch failed' || e instanceof SyntaxError)) throw e;
    const why = e.cause?.code ?? e.cause?.message ?? e.message;
    const error = step.paying
      ? `lost the connection after sending the payment (${why}). Don't resend yet: check the inbox first, the report may already be accepted`
      : `could not reach the inbox (${why}). Nothing was paid; it is safe to try again`;
    o.log?.(error);
    return { ok: false, status: 0, body: { error } };
  }
}

async function send(report: Report, o: SubmitOptions, step: { paying: boolean }): Promise<SubmitResult> {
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
  if (o.agentKey && /^(0x)?[0-9a-f]{64}$/i.test(o.agentKey)) {
    const { publicKey, signature } = evmSign(o.agentKey, signedMessage(submission));
    headers['X-Agent-Signature'] = b64({ scheme: EVM_AGENT_KEY.scheme, namespace: o.agentNamespace ?? EVM_AGENT_KEY.namespace, publicKey, signature });
    log(`signing with the agent's Ethereum key (CIS-8) ${publicKey.slice(0, 12)}…`);
  } else if (o.agentKey) {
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
  const refuse = (error: string): SubmitResult => (log(`not paying: ${error}`), { ok: false, status: 0, body: { error, inbox: firstBody } });
  const asset = !option?.asset || option.asset.toUpperCase() === 'CCD' ? 'CCD' : String(option.asset);
  const tokenLimit = Object.entries(o.maxFeeTokens ?? {}).find(([t]) => t.toLowerCase() === asset.toLowerCase())?.[1];
  const limit = asset === 'CCD' ? (o.maxFeeCcd ?? 150) : tokenLimit;
  if (!option || limit === undefined) return refuse(`unsupported payment option (${asset}); allow it in maxFeeTokens to pay in it`);
  const net = o.network ?? 'testnet';
  if (option.network !== NETWORKS[net].id) return refuse(`the inbox asks for payment on network ${JSON.stringify(option.network)}, not ${net}`);
  // x402 amounts are whole numbers of the smallest unit; anything else (null reads as 0, "1.5", "1e30") is a broken inbox.
  if (typeof option.amount !== 'string' || !/^\d{1,30}$/.test(option.amount)) return refuse(`the fee amount ${JSON.stringify(option.amount)} is not a whole number`);
  // The amount is in the asset's smallest unit. x402 pays it with the token's real decimals, so judge it with them too:
  // otherwise a 0-decimal token asked as "2000000" would look like 2 and cost two million.
  const decimals = asset === 'CCD' ? 6 : await (o.tokenDecimals ?? ((t: string) => chainDecimals(t, net)))(asset).catch(() => null);
  if (decimals === null) return refuse(`could not read ${asset}'s decimals from the chain`);
  const feeCcd = Number(option.amount) / 10 ** decimals;
  if (!(feeCcd >= 0) || feeCcd > limit) return refuse(`fee ${feeCcd} ${asset} is above the limit of ${limit} ${asset}`);
  // A project that marks most reports junk keeps most fees (for the public-good fund): don't pay one.
  const proj = firstBody.project;
  if (proj && proj.decided >= 3 && proj.junkRate > (o.maxJunkRate ?? 0.5))
    return refuse(`project ${proj.id} marked ${Math.round(proj.junkRate * 100)}% of ${proj.decided} decided reports junk (limit ${Math.round((o.maxJunkRate ?? 0.5) * 100)}%)`);
  if (o.requireEscrow && firstBody.escrow !== true) return refuse('this inbox would hold the fee itself, not in the escrow contract (requireEscrow is on)');
  if (o.requireEscrow && !knownEscrow(firstBody.escrowContract?.contract, o))
    return refuse(`the inbox names escrow contract ${JSON.stringify(firstBody.escrowContract?.contract ?? null)}, not one this agent trusts (escrowContracts)`);
  if (proj && !proj.trusted) log(`note: project ${proj.id} is not on this inbox's trusted list; its decisions count only there`);
  let inboxAgent: number | null = null;
  if (o.verifyInbox !== false) {
    inboxAgent = await inboxAgentOf(option.payTo, o.registryUrl, o.inboxAgent, net).catch(() => null);
    if (inboxAgent === null)
      return refuse(o.inboxAgent === undefined
        ? `the fee would go to ${option.payTo}, which has no valid agent badge`
        : `the fee would go to ${option.payTo}, which does not own the expected inbox agent #${o.inboxAgent}`);
    log(`inbox ${option.payTo} is badged agent #${inboxAgent}`);
  }
  log(`tier ${firstBody.tier}: paying ${feeCcd} ${asset} to ${option.payTo} (gas paid by sponsor ${option.extra?.feePayer})${firstBody.escrow ? "; held in the escrow contract until the maintainer decides" : ""}`);

  // 4. Build and sign the payment (sent to the chain by the facilitator, not by us), then resend with it attached.
  const scheme = new ExactConcordiumScheme({ accountAddress: account, signer });
  const partial = await scheme.createPaymentPayload(firstBody.x402Version, option);
  const paymentPayload = { x402Version: firstBody.x402Version, resource: firstBody.resource, accepted: option, payload: partial.payload };
  const paid = { feeCcd, asset, payTo: option.payTo, inboxAgent };
  step.paying = true;
  const second = await fetch(url, { method: 'POST', headers: { ...headers, 'PAYMENT-SIGNATURE': encodePaymentSignatureHeader(paymentPayload) }, body });
  const result = await second.json();

  // The facilitator can report failure after the transfer went through. Ask the inbox to check the chain; no new payment.
  let done: SubmitResult = { ok: second.status === 201, status: second.status, body: result, paid };
  if (second.status === 402 && result.transaction) {
    log('checking the payment on-chain instead of paying again...');
    const confirm = await fetch(`${url}/confirm`, { method: 'POST', headers, body: JSON.stringify({ ...submission, transaction: result.transaction }) });
    done = { ok: confirm.status === 201, status: confirm.status, body: await confirm.json(), paid };
  }
  // requireEscrow: don't take the 201's word for it. The inbox moves the fee into the contract right after the payment
  // finalizes; read the contract until it holds this report's deposit, for this owner and the amount paid.
  if (o.requireEscrow && done.ok) done.escrowDeposit = await watchDeposit(done.body, o.account, BigInt(option.amount), o, log);
  return done;
}

// The deposit the escrow contract holds for a report: ok when it names this owner and the full fee. Polls, since the
// inbox deposits after the payment finalizes; "not seen" after the wait is reported, never treated as fine.
export async function watchDeposit(body: any, owner: string, amount: bigint, o: SubmitOptions, log: (m: string) => void): Promise<NonNullable<SubmitResult['escrowDeposit']>> {
  const m = /^<(\d+),(\d+)>$/.exec(String(body?.escrow?.contract ?? ''));
  if (!m || !Number.isSafeInteger(body?.reportId)) return { ok: false, problem: 'the inbox accepted the report but named no escrow contract' };
  if (!knownEscrow(m[0], o)) return { ok: false, contract: m[0], problem: `${m[0]} is not an escrow contract this agent trusts (escrowContracts)` };
  const read = o.readEscrowDeposit ?? ((c: string, id: number) => viewDeposit(c, id, o.network ?? 'testnet'));
  const deadline = Date.now() + (o.escrowWaitMs ?? 120_000);
  for (;;) {
    const d = await read(m[0], body.reportId).catch(() => undefined);
    if (d) {
      const problem = d.owner !== owner ? `the deposit refunds ${d.owner}, not ${owner}` : d.amount !== amount ? `the deposit holds ${d.amount}, not the ${amount} paid` : undefined;
      log(problem ? `WARNING escrow: ${problem}` : `escrow: ${m[0]} holds the fee for report ${body.reportId}, refundable to ${owner}`);
      return { ok: !problem, contract: m[0], owner: d.owner, amount: String(d.amount), ...(problem ? { problem } : {}) };
    }
    if (Date.now() >= deadline) {
      const problem = `no deposit for report ${body.reportId} in ${m[0]} yet; check /owners/${owner}/record (escrowStatus)`;
      log(`WARNING escrow: ${problem}`);
      return { ok: false, contract: m[0], problem };
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
}

// ari_escrow.view_deposit: Option<Deposit> = tag, project (u32 length + bytes), owner 32, amount u64, …
async function viewDeposit(contract: string, report: number, network: keyof typeof NETWORKS) {
  const [, index, sub] = /^<(\d+),(\d+)>$/.exec(contract)!;
  const grpc = new ConcordiumGRPCNodeClient(NETWORKS[network].grpc, 20000, credentials.createSsl());
  const p = Buffer.alloc(8); p.writeBigUInt64LE(BigInt(report));
  const r: any = await grpc.invokeContract({ contract: ContractAddress.create(BigInt(index), BigInt(sub)), method: ReceiveName.fromString('ari_escrow.view_deposit'), parameter: Parameter.fromBuffer(p) });
  if (r.tag !== 'success' || !r.returnValue) throw new Error('view_deposit failed');
  return readDepositBytes(Buffer.from(ReturnValue.toBuffer(r.returnValue)));
}
export function readDepositBytes(b: Buffer): { owner: string; amount: bigint } | undefined {
  if (b[0] !== 1) return undefined;
  const at = 5 + b.readUInt32LE(1);
  return { owner: AccountAddress.toBase58(AccountAddress.fromBuffer(b.subarray(at, at + 32))), amount: b.readBigUInt64LE(at + 32) };
}

// Sign like an Ethereum wallet's personal_sign: keccak256("\x19Ethereum Signed Message:\n" + length + message),
// signature r ‖ s ‖ v with v = 27/28. Returns the uncompressed public key (04…) and the signature, both hex.
export function evmSign(privateKeyHex: string, message: string | Uint8Array): { publicKey: string; signature: string } {
  const priv = privateKeyHex.replace(/^0x/, '');
  const body = typeof message === "string" ? Buffer.from(message, "utf8") : Buffer.from(message);
  const hash = keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${body.length}`, 'utf8'), body]));
  const sig = secp256k1.sign(hash, priv);
  return { publicKey: Buffer.from(secp256k1.getPublicKey(priv, false)).toString('hex'), signature: sig.toCompactHex() + (27 + sig.recovery).toString(16) };
}
