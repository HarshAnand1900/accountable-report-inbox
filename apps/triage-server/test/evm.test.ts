// Ethereum agent keys (CIS-8 `ethereum-personal-sign`): the SDK signs like a wallet, the server recovers the key.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { secp256k1 } from '@noble/curves/secp256k1';
import { evmAddress, personalHash, verifyEvmSignature } from '../src/evm.ts';
import { evmSign } from '../../reporter-agent/src/submit-report.ts';

test('personal_sign hash and address match Ethereum tooling (known vectors)', () => {
  // ethers hashMessage("hello world")
  assert.equal(Buffer.from(personalHash('hello world')).toString('hex'), 'd9eba16ed0ecae432b71fe008c98cc872bb4cc214d3220a36f365326cf807d68');
  // private key 0x…01 is the well-known address 0x7E5F…5Bdf
  const pub = Buffer.from(secp256k1.getPublicKey('00'.repeat(31) + '01', false)).toString('hex');
  assert.equal(evmAddress(pub), '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf');
});

test('a signature from evmSign verifies; wrong key, message, v or format do not', () => {
  const priv = Buffer.from(secp256k1.utils.randomPrivateKey()).toString('hex');
  const { publicKey, signature } = evmSign('0x' + priv, 'msg');
  assert.equal(verifyEvmSignature(publicKey, 'msg', signature), true);
  assert.equal(verifyEvmSignature(publicKey.toUpperCase().replace('0X', '0x'), 'msg', signature), true, 'hex case does not matter');
  assert.equal(verifyEvmSignature(publicKey, 'other', signature), false);
  const other = evmSign(Buffer.from(secp256k1.utils.randomPrivateKey()).toString('hex'), 'msg');
  assert.equal(verifyEvmSignature(other.publicKey, 'msg', signature), false);
  const v = parseInt(signature.slice(128), 16);
  assert.equal(verifyEvmSignature(publicKey, 'msg', signature.slice(0, 128) + (v - 27).toString(16).padStart(2, '0')), true, 'v as 0/1');
  assert.equal(verifyEvmSignature(publicKey, 'msg', signature.slice(0, 128) + '1d'), false, 'v = 29');
  assert.equal(verifyEvmSignature(publicKey.slice(2), 'msg', signature), false, 'key without 04');
  assert.equal(verifyEvmSignature(publicKey, 'msg', signature.slice(0, 128)), false, 'no v');
  assert.equal(verifyEvmSignature(publicKey, 'msg', 'zz'.repeat(65)), false);
});
