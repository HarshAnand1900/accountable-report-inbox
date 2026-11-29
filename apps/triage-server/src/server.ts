import express from 'express';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { TransactionHash } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { credentials } from '@grpc/grpc-js';
import { effectivePolicy, tierFor } from '../../../packages/shared/policy.ts';

// Our own connection to the testnet node, used to check payments on-chain.
const chain = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());

// Used payment hashes are saved in a file, so a payment can only count for one report, even after a restart.
const USED_FILE = new URL('../data/used-transactions.json', import.meta.url);

async function readUsed(): Promise<string[]> {
  try {
    return JSON.parse(await readFile(USED_FILE, 'utf8'));
  } catch {
    return [];
  }
}

async function markUsed(txHash: string): Promise<void> {
  const used = await readUsed();
  used.push(txHash);
  await mkdir(new URL('../data/', import.meta.url), { recursive: true });
  await writeFile(USED_FILE, JSON.stringify(used, null, 2));
}

// Look the transaction up on-chain. Returns the payer's address if it is finalized and matches what we asked for,
// otherwise null. The transaction can take a little while to show up, so keep checking for up to 60 seconds.
async function checkPaymentOnChain(
  txHash: string,
  requirements: { payTo: string; amount: string },
): Promise<string | null> {
  const hash = TransactionHash.fromHexString(txHash);
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const status = await chain.getBlockItemStatus(hash).catch(() => undefined);
    if (status?.status === 'finalized') {
      const summary = status.outcome?.summary;
      const matches =
        String(summary?.transfer?.to) === requirements.payTo &&
        String(summary?.transfer?.amount?.microCcdAmount) === requirements.amount;
      return matches ? String(summary?.sender) : null;
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  return null;
}

const PAY_TO = process.env.PAY_TO_ACCOUNT;
const CCD_NETWORK = process.env.CCD_NETWORK ?? 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
if (!PAY_TO) throw new Error('PAY_TO_ACCOUNT is not set in .env');

// Ask the facilitator which account pays gas (the sponsor). Reporters need it to build payments.
const FACILITATOR_URL = process.env.X402_FACILITATOR_URL ?? '';
const FACILITATOR_KEY = process.env.X402_FACILITATOR_API_KEY ?? '';
const supported = await fetch(new URL('supported', FACILITATOR_URL), {
  headers: { 'X-API-KEY': FACILITATOR_KEY },
}).then((r) => r.json());
const FEE_PAYER: string = supported.kinds[0].extra.feePayer;

const records: Record<string, { validCount: number; junkCount: number}> = {};

const app = express();
app.use(express.json());

// Health check: confirms the server is up
app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

// Return the fee in CCD for this owner, or null if the owner is Blocked.
function feeFor(record: { validCount: number; junkCount: number }): number | null {
  const policy = effectivePolicy();
  const tier = tierFor(record, policy);
  if (tier === 'Blocked') return null;
  return policy.tiers[tier].feeCcd;
}

// The payment we ask for. The reporter must sign exactly these values.
// CCD has 6 decimals, so 1 CCD = 1,000,000 microCCD.
function requirementsFor(fee: number) {
  return {
    scheme: 'exact',
    network: CCD_NETWORK,
    asset: 'CCD',
    amount: String(fee * 1_000_000),
    payTo: PAY_TO,
    maxTimeoutSeconds: 600,
    extra: { feePayer: FEE_PAYER },
  };
}

// Submit a report. No payment header: answer 402. Payment header: check it, settle it, then accept the report.
app.post('/reports', async (req, res) => {
  const { ownerAccount } = req.body ?? {};

  // Check the input before using it
  if (typeof ownerAccount !== 'string') {
    res.status(400).json({ error: 'ownerAccount (string) is required' });
    return;
  }

  const record = records[ownerAccount] ?? {validCount: 0, junkCount: 0};
  const fee = feeFor(record);
  if (fee === null) {
    res.status(403).json({ error: 'This owner is blocked' });
    return;
  }

  const requirements = requirementsFor(fee);
  const header = req.header('PAYMENT-SIGNATURE');

  // No payment yet: ask for it
  if (!header) {
    res.status(402).json({
      x402Version: 2,
      error: 'Payment required to submit a report',
      resource: { url: req.originalUrl, description: 'Submit a security report' },
      accepts: [requirements],
    });
    return;
  }

  // Payment sent: decode it (base64 JSON). A broken header is the caller's mistake.
  let paymentPayload: unknown;
  try {
    paymentPayload = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
  } catch {
    res.status(400).json({ error: 'PAYMENT-SIGNATURE header is not valid base64 JSON' });
    return;
  }

  // Ask the facilitator to check the payment against the requirements we issued
  const verifyRes = await fetch(new URL('verify', FACILITATOR_URL), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': FACILITATOR_KEY },
    body: JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements: requirements }),
  });
  const verdict = await verifyRes.json();

  if (!verdict.isValid) {
    res.status(402).json({ error: 'Payment not valid', reason: verdict.invalidReason ?? null });
    return;
  }

  // Settle: the facilitator sends the payment on-chain and waits for it to finalize
  const settleRes = await fetch(new URL('settle', FACILITATOR_URL), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': FACILITATOR_KEY },
    body: JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements: requirements }),
  });
  const settlement = await settleRes.json();

  if (!settlement.success) {
    // The facilitator can report a failure after the transaction was already sent. Check the chain itself.
    if (String(settlement.errorReason).startsWith('finalization_failed') && settlement.transaction) {
      const payer = await checkPaymentOnChain(settlement.transaction, requirements);
      if (payer && !(await readUsed()).includes(settlement.transaction)) {
        await markUsed(settlement.transaction);
        res.status(201).json({
          status: 'report accepted (confirmed on-chain)',
          payer,
          transaction: settlement.transaction,
          network: CCD_NETWORK,
        });
        return;
      }
    }
    // Include the transaction hash, so a failed payment can be looked up on-chain
    res.status(402).json({
      error: 'Payment could not be settled',
      reason: settlement.errorReason ?? null,
      transaction: settlement.transaction ?? null,
    });
    return;
  }

  await markUsed(settlement.transaction);
  res.status(201).json({
    status: 'report accepted',
    payer: settlement.payer,
    transaction: settlement.transaction,
    network: settlement.network,
  });
});

// Accept a payment that already went through on-chain, identified by its transaction hash.
// Used when the facilitator reported an error after the payment was sent. Sends nothing new.
app.post('/reports/confirm', async (req, res) => {
  const { ownerAccount,transaction } = req.body ?? {};
  
  if (
    typeof ownerAccount !== 'string' ||
    typeof transaction !== 'string'
  ) {
    res.status(400).json({ error: 'ownerAccount and transaction (hash) are required' });
    return;
  }

  const record = records[ownerAccount] ?? { validCount: 0, junkCount: 0 };

  const fee = feeFor(record);
  if (fee === null) {
    res.status(403).json({ error: 'This owner is blocked' });
    return;
  }

  if ((await readUsed()).includes(transaction)) {
    res.status(409).json({ error: 'This payment was already used for a report' });
    return;
  }

  let payer: string | null;
  try {
    payer = await checkPaymentOnChain(transaction, requirementsFor(fee));
  } catch {
    res.status(400).json({ error: 'transaction is not a valid transaction hash' });
    return;
  }
  if (!payer) {
    res.status(402).json({ error: 'No finalized payment matching this report was found on-chain' });
    return;
  }
  // The payment must come from the owner named in the report
  if (payer !== ownerAccount) {
    res.status(403).json({ error: 'The payment was sent by a different account than ownerAccount' });
    return;
  }

  await markUsed(transaction);
  res.status(201).json({ status: 'report accepted (confirmed on-chain)', payer, transaction, network: CCD_NETWORK });
});

const PORT = Number(process.env.PORT ?? 3000);
app.listen(PORT, () => {
  console.log(`triage server listening on http://localhost:${PORT}`);
});
