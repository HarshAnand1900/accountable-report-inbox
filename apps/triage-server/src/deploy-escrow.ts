// Sets up the escrow contract (contracts/escrow). Sent and paid in gas by the triage account, which becomes the
// contract's operator: the only account that may deposit fees and register a project's first maintainer.
// Run from the repo root:
//   node --env-file=.env apps/triage-server/src/deploy-escrow.ts deploy <module.wasm.v1>
//       deploys the module, creates the contract with junk fund = KEEP_ACCOUNT and the Agent Registry REGISTRY_CONTRACT
//       (default <12802,0>, testnet CIS-8004) that every deposit is checked against, prints ESCROW_CONTRACT=<index,0>
//   node --env-file=.env apps/triage-server/src/deploy-escrow.ts maintainer <project id> [maintainer account]
//       registers the account that alone may decide that project's reports (once; after that only it can hand on).
//       Without an account: copies the project's maintainer from ESCROW_CONTRACT_V1 (moving projects to v2).
// Uses PAY_TO_ACCOUNT, TRIAGE_PRIVATE_KEY, KEEP_ACCOUNT, ESCROW_CONTRACT(_V1) from .env. Never prints a key.
import {
  AccountAddress,
  CcdAmount,
  ContractAddress,
  ContractName,
  Energy,
  Parameter,
  ReceiveName,
  ReturnValue,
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
// CCD_NET=mainnet switches the node, the registry default (mainnet CIS-8004 <10082,0>, read from the registry MCP's
// contract_info) and the explorer links, like server.ts.
const MAINNET = process.env.CCD_NET === 'mainnet';
if (process.env.CCD_NET && !['testnet', 'mainnet'].includes(process.env.CCD_NET)) throw new Error("CCD_NET must be 'testnet' or 'mainnet'");
const { PAY_TO_ACCOUNT, TRIAGE_PRIVATE_KEY, KEEP_ACCOUNT, ESCROW_CONTRACT, ESCROW_CONTRACT_V1, REGISTRY_CONTRACT = MAINNET ? '<10082,0>' : '<12802,0>' } = process.env;
if (!PAY_TO_ACCOUNT || !TRIAGE_PRIVATE_KEY) throw new Error('PAY_TO_ACCOUNT and TRIAGE_PRIVATE_KEY must be set');
const client = new ConcordiumGRPCNodeClient(process.env.CCD_GRPC_HOST || (MAINNET ? 'grpc.mainnet.concordium.software' : 'grpc.testnet.concordium.com'), Number(process.env.CCD_GRPC_PORT || 20000), credentials.createSsl());
const sender = AccountAddress.fromBase58(PAY_TO_ACCOUNT);
const signer = buildBasicAccountSigner(TRIAGE_PRIVATE_KEY);
const link = (h: string) => `https://ccdexplorer.io/${MAINNET ? 'mainnet' : 'testnet'}/transaction/${h}`;
console.log(`Network: ${MAINNET ? 'MAINNET (real CCD)' : 'testnet'}, sender ${PAY_TO_ACCOUNT}`);
const contractAt = (s?: string) => {
  const m = s?.match(/^<?(\d+),\s*(\d+)>?$/);
  return m ? ContractAddress.create(Number(m[1]), Number(m[2])) : undefined;
};
const u64 = (n: bigint | number) => { const x = Buffer.alloc(8); x.writeBigUInt64LE(BigInt(n)); return x; };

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
  const registry = contractAt(REGISTRY_CONTRACT);
  if (!registry) throw new Error('REGISTRY_CONTRACT must look like <index,subindex>');
  // Every deposit asks the registry's agentOf, so check it answers before fixing it in the contract forever (read-only, free).
  const probe: any = await client.invokeContract({ contract: registry, method: ReceiveName.fromString('CIS-8004.agentOf'), parameter: Parameter.fromBuffer(Buffer.concat([Buffer.from([8]), u64(1)])) });
  if (probe.tag !== 'success') throw new Error(`${REGISTRY_CONTRACT} does not answer CIS-8004.agentOf`);
  const source = readFileSync(a);
  const moduleRef = calculateModuleReference(versionedModuleSourceFromBuffer(source));
  if (!(await client.getModuleSource(moduleRef).then(() => true, () => false))) {
    console.log(`Module deployed: ${link((await send(Transaction.deployModule({ source }))).hash)}`);
  } else console.log('Module already on chain, skipping deploy.');
  // InitParams = fund (32 bytes) + refund_after (u64 milliseconds) + registry (index u64 + subindex u64), little-endian.
  const param = Parameter.fromBuffer(Buffer.concat([Buffer.from(AccountAddress.fromBase58(KEEP_ACCOUNT).decodedAddress), u64(REFUND_AFTER_MS), u64(registry.index), u64(registry.subindex)]));
  const s = await send(Transaction.initContract({ amount: CcdAmount.zero(), moduleRef, initName: ContractName.fromString('ari_escrow'), param }, Energy.create(10_000)));
  const { index, subindex } = s.contractInitialized.address;
  console.log(`Escrow created: ${link(s.hash)}`);
  console.log(`Put this in .env: ESCROW_CONTRACT=<${index},${subindex}>`);
  console.log(`Module ${moduleRef.moduleRef} (same bytes as testnet if it starts 78301fbd), registry ${REGISTRY_CONTRACT}`);
} else if (cmd === 'maintainer') {
  const at = contractAt(ESCROW_CONTRACT);
  if (!at || !a) throw new Error('Usage: deploy-escrow.ts maintainer <project id> [maintainer account] (with ESCROW_CONTRACT in .env)');
  // MaintainerParams = project (u32 length + UTF-8) + maintainer (32 bytes).
  const p = Buffer.from(a, 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32LE(p.length);
  let account = b;
  if (!account) {
    const v1 = contractAt(ESCROW_CONTRACT_V1);
    if (!v1) throw new Error('Give the maintainer account, or set ESCROW_CONTRACT_V1 to copy it from the first contract');
    const r: any = await client.invokeContract({ contract: v1, method: ReceiveName.fromString('ari_escrow.view_maintainer'), parameter: Parameter.fromBuffer(Buffer.concat([len, p])) });
    const out = r.tag === 'success' && r.returnValue ? Buffer.from(ReturnValue.toBuffer(r.returnValue)) : undefined;
    if (!out || out[0] !== 1) throw new Error(`${a} has no maintainer in ${ESCROW_CONTRACT_V1}`);
    account = AccountAddress.toBase58(AccountAddress.fromBuffer(out.subarray(1, 33))); // Option tag, then 32 bytes
  }
  if (account === PAY_TO_ACCOUNT) throw new Error('The maintainer must not be the triage (operator) account');
  const message = Parameter.fromBuffer(Buffer.concat([len, p, Buffer.from(AccountAddress.fromBase58(account).decodedAddress)]));
  const s = await send(Transaction.updateContract({ amount: CcdAmount.zero(), address: at, receiveName: ReceiveName.fromString('ari_escrow.set_maintainer'), message }, Energy.create(10_000)));
  console.log(`Maintainer of ${a} is now ${account}: ${link(s.hash)}`);
} else {
  throw new Error('Usage: deploy-escrow.ts deploy <module.wasm.v1> | maintainer <project id> [maintainer account]');
}
