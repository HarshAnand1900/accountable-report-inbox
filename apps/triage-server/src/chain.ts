// Everything the server does on Concordium testnet directly (not through the x402 facilitator):
// check a payment, verify a signed submission, send refunds/keeps, and anchor decisions with RegisterData.
import {
  AccountAddress,
  CcdAmount,
  Cbor,
  CborAccountAddress,
  CborMemo,
  ContractAddress,
  ContractName,
  Energy,
  EntrypointName,
  Parameter,
  ReceiveName,
  ReturnValue,
  getEmbeddedModuleSchema,
  getUpdateContractParameterSchema,
  DataBlob,
  TokenAmount,
  TokenId,
  TokenOperationType,
  Transaction,
  TransactionExpiry,
  TransactionHash,
  buildBasicAccountSigner,
  verifyMessageSignature,
  type AccountTransactionSignature,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { credentials } from '@grpc/grpc-js';
import { createHash } from 'node:crypto';

export type TxState = 'finalized' | 'failed' | 'pending' | 'unknown';

// A signed transaction whose hash is known before it is sent, so the caller can save the hash first.
// That is what makes refunds idempotent: if we crash after sending, the saved hash shows it was sent.
export interface PreparedTx {
  hash: string;
  submit(): Promise<string | void>; // the hash the node reports, if it gives one
}

export interface Chain {
  // A finalized transfer to want.payTo of at least want.amount (6-decimal units) in want.asset (default CCD, else a
  // token id): its sender and the amount, else null.
  findPayment(txHash: string, want: { payTo: string; amount: string; asset?: string }, waitMs?: number): Promise<{ payer: string; microCcd: number } | null>;
  verifySignature(account: string, message: string, signature: unknown): Promise<boolean>;
  prepareTransfer(to: string, microCcd: number, memo: string, asset?: string): Promise<PreparedTx>;
  prepareAnchor(data: Uint8Array): Promise<PreparedTx>;
  txState(txHash: string): Promise<TxState>;
  // A finalized RegisterData transaction's sender and bytes, or null if it isn't one (or isn't finalized).
  readAnchor(txHash: string): Promise<{ sender: string; data: Buffer } | null>;
  escrow?: EscrowChain; // only when ESCROW_CONTRACT is set
  escrowV1?: EscrowChain; // ESCROW_CONTRACT_V1: the first contract, kept for reports deposited before v2 (read and decide only)
  isAccount?(account: string): boolean; // a well-formed account address (base58check); test fakes leave it out
}

// The `ari_escrow` contract (contracts/escrow): holds CCD fees; only the project's maintainer releases them.
export interface EscrowChain {
  address: { index: number; subindex: number };
  prepare(entry: 'deposit' | 'refund_expired' | 'set_maintainer', param: Uint8Array, microCcd?: number): Promise<PreparedTx>;
  // A finalized, successful `decide` call on this contract: who sent it, for which report, which decision. Null if it
  // isn't one (or didn't finalize within waitMs).
  readDecision(txHash: string, waitMs?: number): Promise<{ sender: string; report: number; decision: EscrowDecision } | null>;
  maintainer(project: string): Promise<string | null>; // the account the contract lets decide this project's reports
  decideSchema(): Promise<string>; // base64 parameter schema of `decide`, for the wallet
  deposit(report: number): Promise<{ owner: string; amount?: number; settled: EscrowDecision | null; at?: number } | undefined>; // undefined: never deposited; amount: microCCD; at: deposit time (ms)
  fund(): Promise<string>; // where the contract sends junk fees
}
export type EscrowDecision = 'valid' | 'junk' | 'duplicate' | 'expired';
const DECISIONS: EscrowDecision[] = ['valid', 'junk', 'duplicate', 'expired']; // the contract's enum order

// The contract's parameters, in Concordium's binary format (u64 little-endian, strings with a u32 length).
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const str = (s: string) => { const b = Buffer.from(s, 'utf8'); const l = Buffer.alloc(4); l.writeUInt32LE(b.length); return Buffer.concat([l, b]); };
export const escrowParams = {
  // v2 adds the agent (CIS-8004 token id) last: the contract asks the Agent Registry that `owner` owns it and it's Active.
  deposit: (report: number, project: string, owner: string, agent: number) => Buffer.concat([u64(report), str(project), Buffer.from(AccountAddress.fromBase58(owner).decodedAddress), u64(agent)]),
  refund: (report: number) => u64(report),
  maintainer: (project: string) => str(project),
  setMaintainer: (project: string, account: string) => Buffer.concat([str(project), Buffer.from(AccountAddress.fromBase58(account).decodedAddress)]),
  // Option<Deposit>: tag, then project (u32 length + bytes), owner 32, amount u64, at u64, settled Option<Decision>.
  readDeposit(b: Buffer): { owner: string; amount: number; settled: EscrowDecision | null; at: number } | undefined {
    if (b[0] !== 1) return undefined;
    const at = 5 + b.readUInt32LE(1);
    const off = at + 32 + 8 + 8;
    return { owner: AccountAddress.toBase58(AccountAddress.fromBuffer(b.subarray(at, at + 32))), amount: Number(b.readBigUInt64LE(at + 32)), settled: b[off] === 1 ? DECISIONS[b[off + 1]] : null, at: Number(b.readBigUInt64LE(at + 40)) };
  },
  // DecideParams = report u64 + decision enum tag (u8).
  readDecide(hex: string): { report: number; decision: EscrowDecision } | null {
    const b = Buffer.from(hex, 'hex');
    return b.length === 9 && DECISIONS[b[8]] ? { report: Number(b.readBigUInt64LE(0)), decision: DECISIONS[b[8]] } : null;
  },
};

export const escrowKey = (at: { index: number; subindex: number }) => `<${at.index},${at.subindex}>`;
// The contract holding a report's fee: the one it records, or for rows from before v2 (no record) the v1 contract.
export function escrowOf(chain: Chain, r: { escrow_at?: string | null }): EscrowChain | undefined {
  if (!r.escrow_at) return chain.escrowV1 ?? chain.escrow;
  return [chain.escrow, chain.escrowV1].find((e) => e && escrowKey(e.address) === r.escrow_at);
}

// The decide call in a finalized update. A decide that pays out logs Interrupted / Transferred / Resumed first and
// its own Updated event last, so search the events instead of reading the first one.
export function decideIn(summary: any, at: { index: bigint | number; subindex: bigint | number }) {
  if (summary?.transactionType !== 'update') return null;
  const ev = (summary.events ?? []).find((e: any) => e?.tag === 'Updated' && BigInt(e.address?.index) === BigInt(at.index) &&
    BigInt(e.address?.subindex) === BigInt(at.subindex) && String(e.receiveName?.value ?? e.receiveName) === 'ari_escrow.decide');
  if (!ev) return null;
  const call = escrowParams.readDecide(typeof ev.message === 'string' ? ev.message : Parameter.toHexString(ev.message));
  return call && { sender: String(summary.sender), ...call };
}

// Memos are read as CBOR by wallets and CCDExplorer. A CBOR text string = header (type 3 + length) + UTF-8 bytes.
export function cborText(s: string): Buffer {
  const b = Buffer.from(s, 'utf8');
  if (b.length > 250) throw new Error('memo too long');
  return Buffer.concat([b.length < 24 ? Buffer.from([0x60 + b.length]) : Buffer.from([0x78, b.length]), b]);
}

// What a finalized transaction paid `want.payTo`: a CCD transfer, or (when want.asset is a token id) a token transfer
// of that token. Amounts are in 6-decimal units (microCCD, or the token's smallest unit). Null if it doesn't pay enough.
export function paymentIn(summary: any, want: { payTo: string; amount: string; asset?: string }): { payer: string; microCcd: number } | null {
  let paid = 0n;
  if (!want.asset || want.asset === 'CCD') {
    if (String(summary?.transfer?.to) === want.payTo) paid = BigInt(summary?.transfer?.amount?.microCcdAmount ?? 0);
  } else if (summary?.transactionType === 'tokenUpdate') {
    for (const ev of summary.events ?? []) {
      const token = String(ev?.tokenId?.value ?? ev?.tokenId ?? '');
      if (ev?.tag === 'TokenTransfer' && token.toLowerCase() === want.asset.toLowerCase() && String(ev.to?.address) === want.payTo && ev.amount?.decimals === 6)
        paid += BigInt(ev.amount.value);
    }
  }
  return paid > 0n && paid >= BigInt(want.amount) ? { payer: String(summary?.sender), microCcd: Number(paid) } : null;
}

export function concordiumChain(opts: { host: string; port: number; sender?: string; senderKey?: string; escrow?: { index: number; subindex: number }; escrowV1?: { index: number; subindex: number } }): Chain {
  const client = new ConcordiumGRPCNodeClient(opts.host, opts.port, credentials.createSsl());
  const accountKeys = new Map<string, { at: number; info: Awaited<ReturnType<typeof client.getAccountInfo>> }>();

  async function prepare(build: () => ReturnType<typeof Transaction.transfer> | ReturnType<typeof Transaction.registerData> | ReturnType<typeof Transaction.tokenUpdate> | ReturnType<typeof Transaction.updateContract>): Promise<PreparedTx> {
    if (!opts.sender || !opts.senderKey) throw new Error('TRIAGE_ACCOUNT and TRIAGE_PRIVATE_KEY must be set to send transactions');
    const sender = AccountAddress.fromBase58(opts.sender);
    const { nonce } = await client.getNextAccountNonce(sender);
    // Expiry stays well under payouts.ts RESEND_AFTER_MS: an unseen tx older than that can never land, so a resend never pays twice.
    const signable = (build() as any).addMetadata({ sender, nonce, expiry: TransactionExpiry.futureMinutes(5) }).build();
    const finalized = await Transaction.signAndFinalize(signable, buildBasicAccountSigner(opts.senderKey));
    // The node hashes the whole block item (kind byte + transaction). web-sdk 12.1's getAccountTransactionHash
    // leaves out the kind byte for v0 transactions, so its hash never shows up on-chain.
    const hash = createHash('sha256').update(Transaction.serializeBlockItem(finalized)).digest('hex');
    return {
      hash,
      submit: async () => TransactionHash.toHexString(await client.sendTransaction(finalized)),
    };
  }

  const escrow = opts.escrow ? escrowChain(client, opts.escrow, prepare) : undefined;
  return {
    escrow,
    escrowV1: opts.escrowV1 ? escrowChain(client, opts.escrowV1, prepare) : undefined,
    isAccount(account) {
      try { AccountAddress.fromBase58(account); return true; } catch { return false; }
    },
    // Returns the payer if the transaction is finalized and pays `amount` microCCD to `payTo`, else null.
    // A just-sent transaction can take a little while to appear, so keep looking for up to `waitMs`.
    async findPayment(txHash, want, waitMs = 60_000) {
      const hash = TransactionHash.fromHexString(txHash);
      const deadline = Date.now() + waitMs;
      for (;;) {
        const status = await client.getBlockItemStatus(hash).catch(() => undefined);
        if (status?.status === 'finalized') return paymentIn(status.outcome?.summary, want);
        if (Date.now() >= deadline) return null;
        await new Promise((r) => setTimeout(r, 3000));
      }
    },

    // True if `signature` is a valid signature by `account`'s on-chain keys over `message`.
    async verifySignature(account, message, signature) {
      try {
        // Keys are read once a minute per account: repeated free checks before any fee don't each cost a node call.
        let hit = accountKeys.get(account);
        if (!hit || Date.now() - hit.at > 60_000) {
          if (accountKeys.size > 10_000) accountKeys.clear();
          hit = { at: Date.now(), info: await client.getAccountInfo(AccountAddress.fromBase58(account)) };
          accountKeys.set(account, hit);
        }
        return await verifyMessageSignature(message, signature as AccountTransactionSignature, hit.info);
      } catch {
        return false;
      }
    },

    prepareTransfer: (to, microCcd, memo, asset = 'CCD') =>
      prepare(() =>
        asset === 'CCD'
          ? Transaction.transfer(
              { amount: CcdAmount.fromMicroCcd(BigInt(microCcd)), toAddress: AccountAddress.fromBase58(to) },
              new DataBlob(cborText(memo)),
            )
          : Transaction.tokenUpdate({
              tokenId: TokenId.fromString(asset),
              operations: Cbor.encode([{ [TokenOperationType.Transfer]: {
                amount: TokenAmount.create(BigInt(microCcd), 6),
                recipient: CborAccountAddress.fromAccountAddress(AccountAddress.fromBase58(to)),
                memo: CborMemo.fromString(memo),
              } }]),
            }),
      ),

    prepareAnchor: (data) => prepare(() => Transaction.registerData({ data: new DataBlob(Buffer.from(data)) })),

    async readAnchor(txHash) {
      // Only "never seen it" means no anchor; a busy node must not look like a mismatch.
      const status = await client.getBlockItemStatus(TransactionHash.fromHexString(txHash)).catch((e) => {
        if ((e as { code?: string })?.code === 'NOT_FOUND') return undefined;
        throw e;
      });
      const summary: any = status?.status === 'finalized' ? status.outcome?.summary : null;
      if (summary?.transactionType !== 'registerData' || typeof summary.dataRegistered?.data !== 'string') return null;
      return { sender: String(summary.sender), data: Buffer.from(summary.dataRegistered.data, 'hex') };
    },

    async txState(txHash) {
      try {
        const status = await client.getBlockItemStatus(TransactionHash.fromHexString(txHash));
        if (status.status !== 'finalized') return 'pending';
        const summary: any = status.outcome?.summary;
        return summary?.type === 'accountTransaction' && summary?.transactionType === 'failed' ? 'failed' : 'finalized';
      } catch (e) {
        // Only the node's own "never seen it" means unknown. Any other error (unavailable, rate-limited) must not look
        // like "never sent", or a retry would send a second refund.
        if ((e as { code?: string })?.code === 'NOT_FOUND') return 'unknown';
        throw e;
      }
    },
  };
}

function escrowChain(client: ConcordiumGRPCNodeClient, at: { index: number; subindex: number }, prepare: (build: () => any) => Promise<PreparedTx>): EscrowChain {
  const contract = ContractAddress.create(at.index, at.subindex);
  let schema: Promise<string> | null = null;
  let fund: Promise<string> | null = null;
  return {
    address: at,
    prepare: (entry, param, microCcd = 0) =>
      prepare(() => Transaction.updateContract({
        amount: CcdAmount.fromMicroCcd(BigInt(microCcd)),
        address: contract,
        receiveName: ReceiveName.fromString(`ari_escrow.${entry}`),
        message: Parameter.fromBuffer(param),
      }, Energy.create(20_000))),

    async readDecision(txHash, waitMs = 60_000) {
      const deadline = Date.now() + waitMs;
      for (;;) {
        const status = await client.getBlockItemStatus(TransactionHash.fromHexString(txHash)).catch(() => undefined);
        if (status?.status === 'finalized') return decideIn(status.outcome?.summary, at);
        if (Date.now() >= deadline) return null;
        await new Promise((r) => setTimeout(r, 2000));
      }
    },

    async maintainer(project) {
      const r: any = await client.invokeContract({ contract, method: ReceiveName.fromString('ari_escrow.view_maintainer'), parameter: Parameter.fromBuffer(escrowParams.maintainer(project)) });
      if (r.tag !== 'success' || !r.returnValue) throw new Error('escrow view_maintainer failed');
      const b = Buffer.from(ReturnValue.toBuffer(r.returnValue));
      return b[0] === 1 ? AccountAddress.toBase58(AccountAddress.fromBuffer(b.subarray(1, 33))) : null; // Option tag, then 32 bytes
    },

    // The contract's record of a report's fee: who it refunds, and how it was settled (null: still open).
    async deposit(report) {
      const r: any = await client.invokeContract({ contract, method: ReceiveName.fromString('ari_escrow.view_deposit'), parameter: Parameter.fromBuffer(escrowParams.refund(report)) });
      if (r.tag !== 'success' || !r.returnValue) throw new Error('escrow view_deposit failed');
      return escrowParams.readDeposit(Buffer.from(ReturnValue.toBuffer(r.returnValue)));
    },

    // The junk fund, fixed when the contract was created (ContractInfo = operator 32 bytes, fund 32 bytes, refund_after).
    fund: () =>
      (fund ??= (async () => {
        const r: any = await client.invokeContract({ contract, method: ReceiveName.fromString('ari_escrow.view') });
        if (r.tag !== 'success' || !r.returnValue) throw new Error('escrow view failed');
        return AccountAddress.toBase58(AccountAddress.fromBuffer(Buffer.from(ReturnValue.toBuffer(r.returnValue)).subarray(32, 64)));
      })().catch((e) => { fund = null; throw e; })),

    decideSchema: () =>
      (schema ??= (async () => {
        const info = await client.getInstanceInfo(contract);
        const module = await client.getModuleSource(info.sourceModule);
        const embedded = await getEmbeddedModuleSchema(module);
        if (!embedded) throw new Error('the escrow module has no embedded schema');
        return Buffer.from(getUpdateContractParameterSchema(embedded.buffer, ContractName.fromString('ari_escrow'), EntrypointName.fromString('decide'))).toString('base64');
      })().catch((e) => { schema = null; throw e; })),
  };
}
