// Creates the issuer's ed25519 key for Verified Reporter credentials and writes it to a file (never printed).
// Prints only the public key, which goes into the CIS-4 contract's init parameter.
// Run from the repo root: node apps/triage-server/src/make-issuer-key.ts ~/issuer-key.json
// File format: { "signKey": hex, "verifyKey": hex }, as Concordium's web3id-issuer reads it ([VERIFY] on first start).
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';

const path = process.argv[2];
if (!path) throw new Error('Usage: node make-issuer-key.ts <output path>');
if (existsSync(path)) throw new Error(`${path} already exists; not overwriting a key`);
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const signKey = Buffer.from(privateKey.export({ format: 'jwk' }).d!, 'base64url').toString('hex');
const verifyKey = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('hex');
writeFileSync(path, JSON.stringify({ signKey, verifyKey }), { mode: 0o600 });
console.log(`Issuer key written to ${path} (keep it private).`);
console.log(`Public key for the contract's issuer_key: ${verifyKey}`);
