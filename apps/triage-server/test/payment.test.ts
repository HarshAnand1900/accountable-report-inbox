// Reading CCD and token payments from a finalized transaction, and building a token refund the way chain.ts does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKeyPairSync } from 'node:crypto';
import {
  AccountAddress, Cbor, CborAccountAddress, CborMemo, SequenceNumber, TokenAmount, TokenId, TokenOperationType, Transaction, buildBasicAccountSigner,
} from '@concordium/web-sdk';
import { paymentIn } from '../src/chain.ts';

const INBOX = '4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk';
const PAYER = '4GCZnKJdkynC32vss97B2qA3m1mQRrw7gDXKZ574gc5NWZyGMy';
const tokenSummary = (over: object = {}) => ({
  transactionType: 'tokenUpdate',
  sender: PAYER,
  events: [{ tag: 'TokenTransfer', tokenId: { value: 'EUDemo' }, to: { address: INBOX }, amount: { value: 2_000_000n, decimals: 6 }, ...over }],
});

test('a token payment counts only in the right token, to the inbox, for enough', () => {
  const want = { payTo: INBOX, amount: '2000000', asset: 'EUDemo' };
  assert.deepEqual(paymentIn(tokenSummary(), want), { payer: PAYER, microCcd: 2_000_000 });
  assert.equal(paymentIn(tokenSummary({ tokenId: { value: 'EURQ' } }), want), null, 'another token');
  assert.equal(paymentIn(tokenSummary({ to: { address: PAYER } }), want), null, 'paid to someone else');
  assert.equal(paymentIn(tokenSummary({ amount: { value: 1_000_000n, decimals: 6 } }), want), null, 'too little');
  assert.equal(paymentIn(tokenSummary({ amount: { value: 2n, decimals: 0 } }), want), null, 'other decimals');
  assert.equal(paymentIn(tokenSummary(), { payTo: INBOX, amount: '2000000' }), null, 'a token transfer is not a CCD payment');
});

test('a CCD payment is read as before', () => {
  const ccd = { sender: PAYER, transfer: { to: INBOX, amount: { microCcdAmount: 100_000_000n } } };
  assert.deepEqual(paymentIn(ccd, { payTo: INBOX, amount: '100000000' }), { payer: PAYER, microCcd: 100_000_000 });
  assert.equal(paymentIn(ccd, { payTo: INBOX, amount: '100000000', asset: 'EUDemo' }), null);
});

test('a token refund with a memo builds and signs offline', async () => {
  const seed = Buffer.from(generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' }).d!, 'base64url').toString('hex');
  const tx = Transaction.tokenUpdate({
    tokenId: TokenId.fromString('EUDemo'),
    operations: Cbor.encode([{ [TokenOperationType.Transfer]: {
      amount: TokenAmount.create(2_000_000n, 6),
      recipient: CborAccountAddress.fromAccountAddress(AccountAddress.fromBase58(PAYER)),
      memo: CborMemo.fromString('ARI refund report 1'),
    } }]),
  });
  const signed = await Transaction.signAndFinalize((tx as any).addMetadata({ sender: AccountAddress.fromBase58(INBOX), nonce: SequenceNumber.create(1) }).build(), buildBasicAccountSigner(seed));
  assert.ok(Transaction.serializeBlockItem(signed).length > 100);
});
