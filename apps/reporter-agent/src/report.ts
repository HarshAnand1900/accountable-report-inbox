// Reporter agent: send a report, get the 402 price, sign the payment, resend with the payment attached.
import { AccountAddress, buildBasicAccountSigner } from '@concordium/web-sdk';
import { ExactConcordiumScheme } from '@x402/concordium/exact/client';
import { encodePaymentSignatureHeader } from '@x402/core/http';

const TRIAGE_URL = process.env.TRIAGE_URL ?? 'http://localhost:3000/reports';
const REPORTER_ACCOUNT = process.env.REPORTER_ACCOUNT;
const REPORTER_PRIVATE_KEY = process.env.REPORTER_PRIVATE_KEY;
if (!REPORTER_ACCOUNT || !REPORTER_PRIVATE_KEY) {
  throw new Error('REPORTER_ACCOUNT and REPORTER_PRIVATE_KEY must be set in .env');
}

const body = { ownerAccount: REPORTER_ACCOUNT};
const JSON_HEADERS = { 'Content-Type': 'application/json' };

// 1. Send the report. The triage server should answer 402 with the price.
const first = await fetch(TRIAGE_URL, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
if (first.status !== 402) {
  console.log('status:', first.status, await first.text());
  process.exit(0);
}
const required = await first.json();
const option = required.accepts[0];
console.log(`price: ${option.amount} microCCD to ${option.payTo}`);

// 2. Build the payment and sign it with the reporter's key. This does not send anything to the chain.
const scheme = new ExactConcordiumScheme({
  accountAddress: AccountAddress.fromBase58(REPORTER_ACCOUNT),
  signer: buildBasicAccountSigner(REPORTER_PRIVATE_KEY),
});
const partial = await scheme.createPaymentPayload(required.x402Version, option);
const paymentPayload = {
  x402Version: required.x402Version,
  resource: required.resource,
  accepted: option,
  payload: partial.payload,
};

// 3. Resend the same report with the signed payment in the PAYMENT-SIGNATURE header.
const second = await fetch(TRIAGE_URL, {
  method: 'POST',
  headers: { ...JSON_HEADERS, 'PAYMENT-SIGNATURE': encodePaymentSignatureHeader(paymentPayload) },
  body: JSON.stringify(body),
});
console.log('status:', second.status);
const result = await second.json();
console.log(result);

// If the server could not settle, but the payment may already be on-chain, ask the server to check it.
// This does not send a new payment.
if (second.status === 402 && result.transaction) {
  console.log('checking the payment on-chain instead of paying again...');
  const confirm = await fetch(`${TRIAGE_URL}/confirm`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ ...body, transaction: result.transaction }),
  });
  console.log('confirm status:', confirm.status);
  console.log(await confirm.json());
}
