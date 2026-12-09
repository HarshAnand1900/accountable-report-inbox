// Dispute a Junk decision: `accountable-report dispute <reportId>`. The owner account sends one RegisterData with the
// dispute record (testnet gas, a few CCD), then hands its hash to the inbox. It moves no money and changes no reputation:
// it is a public, on-chain mark against the project's decision (counted on its /stats). Open 14 days after the Junk.
import { AccountAddress, DataBlob, Transaction, TransactionHash, buildBasicAccountSigner } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { disputeBytes } from '../../../packages/shared/submission.ts';

export async function dispute(reportId: number, o: { inboxUrl: string; account: string; accountKey: string; network?: 'testnet' | 'mainnet'; log?: (m: string) => void }) {
  const log = o.log ?? console.log;
  // Which project the report belongs to, and that it is a Junk of this owner: from the public record.
  const record = await (await fetch(`${o.inboxUrl}/owners/${o.account}/record`)).json();
  const row = record?.decisions?.find((d: any) => d.reportId === reportId);
  if (!row) throw new Error(`report ${reportId} is not on ${o.account}'s record`);
  if (row.decision !== 'junk') throw new Error(`report ${reportId} was decided ${row.decision ?? '(not yet)'}; only a Junk can be disputed`);
  if (row.disputed) return { tx: null, dispute: row.disputed, already: true };

  const mainnet = o.network === 'mainnet';
  const client = new ConcordiumGRPCNodeClient(mainnet ? 'grpc.mainnet.concordium.software' : 'grpc.testnet.concordium.com', 20000, credentials.createSsl());
  const sender = AccountAddress.fromBase58(o.account);
  const { nonce } = await client.getNextAccountNonce(sender);
  const tx = (Transaction.registerData({ data: new DataBlob(disputeBytes(reportId, row.project)) }) as any).addMetadata({ sender, nonce }).build();
  const hash = TransactionHash.toHexString(await client.sendTransaction(await Transaction.signAndFinalize(tx, buildBasicAccountSigner(o.accountKey))));
  log(`dispute sent from ${o.account}: https://ccdexplorer.io/${mainnet ? 'mainnet' : 'testnet'}/transaction/${hash}`);
  const outcome: any = await client.waitForTransactionFinalization(TransactionHash.fromHexString(hash));
  if (outcome.summary?.transactionType === 'failed') throw new Error(`rejected on chain: ${JSON.stringify(outcome.summary.rejectReason)}`);

  // Hand it in. A node a little behind may not show it yet: a few tries.
  for (let i = 0; ; i++) {
    const res = await fetch(`${o.inboxUrl}/reports/${reportId}/dispute`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tx: hash }) });
    const body = await res.json();
    if (res.ok) return { tx: hash, dispute: body.dispute, already: false };
    if (i >= 4 || ![409, 503].includes(res.status) || /already|14 days/.test(body.error ?? '')) throw new Error(`the inbox refused the dispute (${res.status}): ${body.error}; the on-chain record ${hash} stands`);
    await new Promise((r) => setTimeout(r, 5000));
  }
}
