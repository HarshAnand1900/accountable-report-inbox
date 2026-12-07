// Sets up the escrow contract (contracts/escrow). Sent and paid in gas by the triage account, which becomes the
// contract's operator: the only account that may deposit fees and register a project's first maintainer.
// Run from the repo root:
//   node --env-file=.env apps/triage-server/src/deploy-escrow.ts deploy <module.wasm.v1>
//       deploys the module, creates the contract with junk fund = KEEP_ACCOUNT, prints ESCROW_CONTRACT=<index,0>
//   node --env-file=.env apps/triage-server/src/deploy-escrow.ts maintainer <project id> <maintainer account>
//       registers the account that alone may decide that project's reports (once; after that only it can hand on)
// Uses PAY_TO_ACCOUNT, TRIAGE_PRIVATE_KEY, KEEP_ACCOUNT and ESCROW_CONTRACT from .env. Never prints a key.
import {
  AccountAddress,
  CcdAmount,
  ContractAddress,
  ContractName,
  Energy,
  Parameter,
  ReceiveName,
  Transaction,
  buildBasicAccountSigner,
  calculateModuleReference,
  versionedModuleSourceFromBuffer,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { credentials } from '@grpc/grpc-js';
import { readFileSync } from 'node:fs';

const REFUND_AFTER_MS = 30 * 24 * 60 * 60_000 - 60 * 60_000; // 30 days, minus an hour so the inbox's own 30-day refund never comes too early

const [cmd, a, b] = process.argv.slice(2);
const { PAY_TO_ACCOUNT, TRIAGE_PRIVATE_KEY, KEEP_ACCOUNT, ESCROW_CONTRACT } = process.env;
if (!PAY_TO_ACCOUNT || !TRIAGE_PRIVATE_KEY) throw new Error('PAY_TO_ACCOUNT and TRIAGE_PRIVATE_KEY must be set');
const client = new ConcordiumGRPCNodeClient(process.env.CCD_GRPC_HOST || 'grpc.testnet.concordium.com', Number(process.env.CCD_GRPC_PORT || 20000), credentials.createSsl());
const sender = AccountAddress.fromBase58(PAY_TO_ACCOUNT);
const signer = buildBasicAccountSigner(TRIAGE_PRIVATE_KEY);
const link = (h: string) => `https://ccdexplorer.io/testnet/transaction/${h}`;

async function send(tx: any) {
  const { nonce } = await client.getNextAccountNonce(sender);
  const signed = await Transaction.signAndFinalize(tx.addMetadata({ sender, nonce }).build(), signer);
  const hash = await client.sendTransaction(signed);
  const { summary }: any = await client.waitForTransactionFinalization(hash);
  if (summary.transactionType === 'failed') throw new Error(`Transaction failed: ${JSON.stringify(summary.rejectReason, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
  return summary;
}

if (cmd === 'deploy') {
  if (!a) throw new Error('Usage: deploy-escrow.ts deploy <module.wasm.v1>');
  if (!KEEP_ACCOUNT) throw new Error('KEEP_ACCOUNT (the public-good fund) must be set: it is fixed in the contract forever');
  if (KEEP_ACCOUNT === PAY_TO_ACCOUNT) throw new Error('KEEP_ACCOUNT must not be the triage account');
  const source = readFileSync(a);
  const moduleRef = calculateModuleReference(versionedModuleSourceFromBuffer(source));
  if (!(await client.getModuleSource(moduleRef).then(() => true, () => false))) {
    console.log(`Module deployed: ${link((await send(Transaction.deployModule({ source }))).hash)}`);
  } else console.log('Module already on chain, skipping deploy.');
  // InitParams = fund (32 bytes) + refund_after (u64 milliseconds, little-endian).
  const wait = Buffer.alloc(8);
  wait.writeBigUInt64LE(BigInt(REFUND_AFTER_MS));
  const param = Parameter.fromBuffer(Buffer.concat([Buffer.from(AccountAddress.fromBase58(KEEP_ACCOUNT).decodedAddress), wait]));
  const s = await send(Transaction.initContract({ amount: CcdAmount.zero(), moduleRef, initName: ContractName.fromString('ari_escrow'), param }, Energy.create(10_000)));
  const { index, subindex } = s.contractInitialized.address;
  console.log(`Escrow created: ${link(s.hash)}`);
  console.log(`Put this in .env: ESCROW_CONTRACT=<${index},${subindex}>`);
} else if (cmd === 'maintainer') {
  const at = ESCROW_CONTRACT?.match(/^<?(\d+),\s*(\d+)>?$/);
  if (!at || !a || !b) throw new Error('Usage: deploy-escrow.ts maintainer <project id> <maintainer account> (with ESCROW_CONTRACT in .env)');
  if (b === PAY_TO_ACCOUNT) throw new Error('The maintainer must not be the triage (operator) account');
  // MaintainerParams = project (u32 length + UTF-8) + maintainer (32 bytes).
  const p = Buffer.from(a, 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32LE(p.length);
  const message = Parameter.fromBuffer(Buffer.concat([len, p, Buffer.from(AccountAddress.fromBase58(b).decodedAddress)]));
  const s = await send(Transaction.updateContract({ amount: CcdAmount.zero(), address: ContractAddress.create(Number(at[1]), Number(at[2])), receiveName: ReceiveName.fromString('ari_escrow.set_maintainer'), message }, Energy.create(10_000)));
  console.log(`Maintainer of ${a} is now ${b}: ${link(s.hash)}`);
} else {
  throw new Error('Usage: deploy-escrow.ts deploy <module.wasm.v1> | maintainer <project id> <maintainer account>');
}
