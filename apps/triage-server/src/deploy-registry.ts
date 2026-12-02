// Deploys Concordium's CIS-4 credential registry and creates our registry from it. Two testnet transactions, sent and
// paid in gas by the triage account. The issuer is a separate account: Concordium's web3id-issuer counts the account's
// transaction numbers (nonces) itself from startup, so refunds from a shared account would break its next registration.
// Run from the repo root:
//   node --env-file=.env apps/triage-server/src/deploy-registry.ts <registry.wasm.v1> <issuer public key hex> <issuer account>
// Prints the contract address for CREDENTIAL_REGISTRY. Uses PAY_TO_ACCOUNT, TRIAGE_PRIVATE_KEY and PUBLIC_URL from .env.
import {
  AccountAddress,
  CcdAmount,
  ContractName,
  Energy,
  Transaction,
  buildBasicAccountSigner,
  calculateModuleReference,
  getEmbeddedModuleSchema,
  serializeInitContractParameters,
  versionedModuleSourceFromBuffer,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { credentials } from '@grpc/grpc-js';
import { readFileSync } from 'node:fs';
import { CREDENTIAL_TYPE, credentialDocs } from './credential.ts';

const [wasmPath, issuerKey, issuerAccount] = process.argv.slice(2);
if (!wasmPath || !/^[0-9a-f]{64}$/.test(issuerKey ?? '') || !issuerAccount) throw new Error('Usage: deploy-registry.ts <registry.wasm.v1> <issuer public key, 64 hex> <issuer account>');
const { PAY_TO_ACCOUNT, TRIAGE_PRIVATE_KEY, PUBLIC_URL } = process.env;
if (!PAY_TO_ACCOUNT || !TRIAGE_PRIVATE_KEY || !PUBLIC_URL) throw new Error('PAY_TO_ACCOUNT, TRIAGE_PRIVATE_KEY and PUBLIC_URL must be set');
if (issuerAccount === PAY_TO_ACCOUNT) throw new Error('Use a separate issuer account, not the triage account (see the comment at the top)');
AccountAddress.fromBase58(issuerAccount); // throws on a typo

const client = new ConcordiumGRPCNodeClient(process.env.CCD_GRPC_HOST || 'grpc.testnet.concordium.com', Number(process.env.CCD_GRPC_PORT || 20000), credentials.createSsl());
const sender = AccountAddress.fromBase58(PAY_TO_ACCOUNT);
const signer = buildBasicAccountSigner(TRIAGE_PRIVATE_KEY);

async function send(tx: any) {
  const { nonce } = await client.getNextAccountNonce(sender);
  const signed = await Transaction.signAndFinalize(tx.addMetadata({ sender, nonce }).build(), signer);
  const hash = await client.sendTransaction(signed);
  const { summary }: any = await client.waitForTransactionFinalization(hash);
  if (summary.transactionType === 'failed') throw new Error(`Transaction failed: ${JSON.stringify(summary.rejectReason)}`);
  return summary;
}

// The URLs go into the contract, so they must load before we pay for it.
const docs = credentialDocs(PUBLIC_URL);
for (const url of [docs.issuerMetadataUrl, docs.schemaUrl]) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} must load first (got ${res.status}). Is the inbox running at PUBLIC_URL?`);
}

const module = versionedModuleSourceFromBuffer(readFileSync(wasmPath));
const moduleRef = calculateModuleReference(module);
const deployed = await client.getModuleSource(moduleRef).then(() => true, () => false);
if (!deployed) {
  const s = await send(Transaction.deployModule({ source: readFileSync(wasmPath) }));
  console.log(`Module deployed: https://ccdexplorer.io/testnet/transaction/${s.hash}`);
} else console.log('Module already on chain, skipping deploy.');

const schema = await getEmbeddedModuleSchema(module);
if (!schema) throw new Error('No embedded schema; build with cargo concordium build');
const name = ContractName.fromString('credential_registry');
const none = { None: [] };
const param = serializeInitContractParameters(name, {
  issuer_metadata: { url: docs.issuerMetadataUrl, hash: none },
  credential_type: { credential_type: CREDENTIAL_TYPE },
  schema: { schema_ref: { url: docs.schemaUrl, hash: none } },
  issuer_account: { Some: [issuerAccount] },
  issuer_key: issuerKey,
  revocation_keys: [],
}, schema.buffer);

const s = await send(Transaction.initContract({ amount: CcdAmount.zero(), moduleRef, initName: name, param }, Energy.create(30_000)));
const { index, subindex } = s.contractInitialized.address;
console.log(`Registry created: https://ccdexplorer.io/testnet/transaction/${s.hash}`);
console.log(`Put this in .env: CREDENTIAL_REGISTRY=<${index},${subindex}>`);
