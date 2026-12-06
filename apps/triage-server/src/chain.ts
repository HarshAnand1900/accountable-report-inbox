// Everything the server does on Concordium testnet directly (not through the x402 facilitator):
// check a payment, verify a signed submission, send refunds/keeps, and anchor decisions with RegisterData.
import {
  AccountAddress,
  CcdAmount,
  Cbor,
  CborAccountAddress,
  CborMemo,
  DataBlob,
  TokenAmount,
  TokenId,
  TokenOperationType,
  Transaction,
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

export function concordiumChain(opts: { host: string; port: number; sender?: string; senderKey?: string }): Chain {
  const client = new ConcordiumGRPCNodeClient(opts.host, opts.port, credentials.createSsl());

  async function prepare(build: () => ReturnType<typeof Transaction.transfer> | ReturnType<typeof Transaction.registerData> | ReturnType<typeof Transaction.tokenUpdate>): Promise<PreparedTx> {
    if (!opts.sender || !opts.senderKey) throw new Error('TRIAGE_ACCOUNT and TRIAGE_PRIVATE_KEY must be set to send transactions');
    const sender = AccountAddress.fromBase58(opts.sender);
    const { nonce } = await client.getNextAccountNonce(sender);
    const signable = (build() as any).addMetadata({ sender, nonce }).build();
    const finalized = await Transaction.signAndFinalize(signable, buildBasicAccountSigner(opts.senderKey));
    // The node hashes the whole block item (kind byte + transaction). web-sdk 12.1's getAccountTransactionHash
    // leaves out the kind byte for v0 transactions, so its hash never shows up on-chain.
    const hash = createHash('sha256').update(Transaction.serializeBlockItem(finalized)).digest('hex');
    return {
      hash,
      submit: async () => TransactionHash.toHexString(await client.sendTransaction(finalized)),
    };
  }

  return {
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
        const accountInfo = await client.getAccountInfo(AccountAddress.fromBase58(account));
        return await verifyMessageSignature(message, signature as AccountTransactionSignature, accountInfo);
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
