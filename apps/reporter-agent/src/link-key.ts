// One-time setup: give the agent its own key from another chain (ed25519 Solana-style, or Ethereum with AGENT_KEY_SCHEME=evm) and link it to the owner's Concordium account
// on the CIS-8 contract. After this, report.ts signs submissions with the agent key instead of the account key.
// Run from the repo root: node --env-file=.env apps/reporter-agent/src/link-key.ts
//   - no AGENT_KEY in .env yet: generates one and appends it to .env (never printed)
//   - sends up to two transactions from REPORTER_ACCOUNT (testnet gas): CIS-8 registerExternalKey (key -> account)
//     and CIS-8004 setExternalReference (agent -> key, the agent becomes cross-chain). Each is skipped if already done.
import { appendFileSync } from 'node:fs';
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import {
  AccountAddress, CcdAmount, ContractAddress, Energy, Parameter, ReceiveName, Transaction, TransactionHash, buildBasicAccountSigner,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { credentials } from '@grpc/grpc-js';
import { secp256k1 } from '@noble/curves/secp256k1';
import { AGENT_KEY, EVM_AGENT_KEY } from '../../../packages/shared/submission.ts';
import { evmSign } from './submit-report.ts';

const REGISTRY = process.env.REGISTRY_URL ?? 'https://agent-registry-mcp.concordium.com/';
const ACCOUNT = process.env.REPORTER_ACCOUNT;
const ACCOUNT_KEY = process.env.REPORTER_PRIVATE_KEY;
const ENV_FILE = process.env.ENV_FILE ?? '.env';
if (!ACCOUNT || !ACCOUNT_KEY) throw new Error('REPORTER_ACCOUNT and REPORTER_PRIVATE_KEY must be set');

async function mcp(name: string, args: object): Promise<any> {
  const res = await fetch(new URL('mcp', REGISTRY), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { ...args, network: 'testnet' } } }),
  });
  const rpc = await res.json();
  const text = rpc?.result?.content?.[0]?.text;
  if (!res.ok || rpc.result?.isError || typeof text !== 'string') throw new Error(`${name} failed: ${text ?? JSON.stringify(rpc)}`);
  return JSON.parse(text);
}

// 1. The agent's key. Generated once and kept in .env like the other keys.
//    AGENT_KEY_SCHEME=evm: an Ethereum key (secp256k1), the kind an ERC-8004 agent on Base or Ethereum already has.
//    Bring your own as a 32-byte hex AGENT_KEY, or one is generated.
const EVM = process.env.AGENT_KEY_SCHEME === 'evm';
const KIND = EVM ? { ...EVM_AGENT_KEY, namespace: process.env.AGENT_KEY_NAMESPACE || EVM_AGENT_KEY.namespace } : AGENT_KEY;
let keyHex = process.env.AGENT_KEY;
if (!keyHex) {
  keyHex = EVM
    ? Buffer.from(secp256k1.utils.randomPrivateKey()).toString('hex')
    : generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex');
  appendFileSync(ENV_FILE, `\n# Agent's own ${EVM ? 'Ethereum' : 'ed25519'} key, linked to REPORTER_ACCOUNT on CIS-8 (link-key.ts)\nAGENT_KEY=${keyHex}\n`);
  console.log(`generated a new agent key and saved it to ${ENV_FILE} as AGENT_KEY`);
}
if (EVM !== /^(0x)?[0-9a-f]{64}$/i.test(keyHex)) throw new Error(`AGENT_KEY does not match AGENT_KEY_SCHEME (${EVM ? 'evm' : 'ed25519'})`);
const privateKey = EVM ? null : createPrivateKey({ key: Buffer.from(keyHex, 'hex'), format: 'der', type: 'pkcs8' });
const publicKeyHex = EVM
  ? Buffer.from(secp256k1.getPublicKey(keyHex.replace(/^0x/, ''), false)).toString('hex')
  : createPublicKey(privateKey!).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
const externalKey = { namespace: KIND.namespace, key_type: KIND.keyType, public_key_hex: publicKeyHex };
console.log(`agent public key: ${publicKeyHex}`);

const client = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
const sender = AccountAddress.fromBase58(ACCOUNT);

// Sends one contract call built by the registry MCP, from the owner's account, and waits for it to finalize.
async function send(built: any, what: string) {
  const { nonce } = await client.getNextAccountNonce(sender);
  const tx = (Transaction.updateContract(
    {
      amount: CcdAmount.zero(),
      address: ContractAddress.create(built.contract_address.index, built.contract_address.subindex),
      receiveName: ReceiveName.fromString(built.receive_name),
      message: Parameter.fromHexString(built.parameter_hex),
    },
    Energy.create(built.suggested_energy),
  ) as any).addMetadata({ sender, nonce }).build();
  const signed = await Transaction.signAndFinalize(tx, buildBasicAccountSigner(ACCOUNT_KEY!));
  const hash = TransactionHash.toHexString(await client.sendTransaction(signed));
  console.log(`sent ${what}: https://ccdexplorer.io/testnet/transaction/${hash}`);
  const outcome: any = await client.waitForTransactionFinalization(TransactionHash.fromHexString(hash));
  if (outcome.summary?.transactionType === 'failed') throw new Error(`rejected on-chain: ${JSON.stringify(outcome.summary.rejectReason)}`);
}

// 2. Link the key to the owner's account on CIS-8 (skipped if already linked).
if (await mcp('owner_of_key', { external_key: externalKey })) console.log('key already linked to the account on CIS-8');
else await linkToAccount();

// 3. Point the agent (CIS-8004 token) at the key, so the key belongs to this exact agent. The registry then
//    lists the agent as cross-chain. Skipped if already set.
const BADGE = process.env.REPORTER_BADGE;
if (!BADGE) throw new Error('REPORTER_BADGE must be set');
const agent = await mcp('agent_by_token_address', { token_address: BADGE });
const tokenId = Number(agent.token_id_u64 ?? agent.token_id);
const reference = { contract_address: { index: 12801, subindex: 0 }, kind: 'Cis8', key: externalKey };
if (await mcp('agent_by_external_reference', { external_reference: reference })) console.log(`agent #${tokenId} already points at the key`);
else await send(await mcp('build_set_external_reference', { token_id: tokenId, external_reference: reference, sender: ACCOUNT }), `setExternalReference for agent #${tokenId}`);

console.log('owner_of_key:', JSON.stringify(await mcp('owner_of_key', { external_key: externalKey })));
console.log('agent_by_external_reference:', JSON.stringify(await mcp('agent_by_external_reference', { external_reference: reference })));

async function linkToAccount() {
  // The agent key signs the canonical bytes: proof that whoever links it really controls it.
  const canonical = await mcp('build_cis8_canonical_bytes', {
    concordium_account: ACCOUNT,
    external_namespace: KIND.namespace,
    external_key_namespace: KIND.namespace,
    external_key_type: KIND.keyType,
    external_public_key_hex: publicKeyHex,
    proof_scheme: KIND.scheme,
  });
  // solana-ed25519 signs the bytes directly; ethereum-personal-sign wraps them like a wallet's personal_sign.
  const bytes = Buffer.from(canonical.bytes_hex, 'hex');
  const proofHex = EVM ? evmSign(keyHex!, bytes).signature : sign(null, bytes, privateKey!).toString('hex');
  const built = await mcp('build_cis8_register', {
    external_key: externalKey,
    proof: { scheme: KIND.scheme, signature_hex: proofHex },
    metadata: [{ key: 'purpose', value: 'accountable-report-inbox reporter agent' }],
    sender: ACCOUNT,
  });

  // The owner's Concordium account sends the registration to the CIS-8 contract; the contract checks the proof.
  await send(built, 'CIS-8 registerExternalKey');
}
