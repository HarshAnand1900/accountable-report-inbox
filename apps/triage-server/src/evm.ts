// Ethereum-style agent keys (CIS-8 scheme `ethereum-personal-sign`): the agent signs like any EVM wallet's
// personal_sign, and we recover the signer's public key from the signature.
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';

// What personal_sign signs: keccak256("\x19Ethereum Signed Message:\n" + byte length + message).
export function personalHash(message: string): Uint8Array {
  const body = Buffer.from(message, 'utf8');
  return keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${body.length}`, 'utf8'), body]));
}

// publicKeyHex: uncompressed secp256k1 key (65 bytes, 04…). signatureHex: r ‖ s ‖ v (65 bytes, v = 27/28 or 0/1).
export function verifyEvmSignature(publicKeyHex: unknown, message: string, signatureHex: unknown): boolean {
  if (typeof publicKeyHex !== 'string' || typeof signatureHex !== 'string') return false;
  if (!/^04[0-9a-f]{128}$/i.test(publicKeyHex) || !/^[0-9a-f]{130}$/i.test(signatureHex)) return false;
  const v = parseInt(signatureHex.slice(128), 16);
  const bit = v >= 27 ? v - 27 : v;
  if (bit !== 0 && bit !== 1) return false;
  try {
    const sig = secp256k1.Signature.fromCompact(signatureHex.slice(0, 128)).addRecoveryBit(bit);
    return Buffer.from(sig.recoverPublicKey(personalHash(message)).toRawBytes(false)).toString('hex') === publicKeyHex.toLowerCase();
  } catch {
    return false;
  }
}

// The address an EVM wallet shows for this key (last 20 bytes of keccak256 of the key without its 04 prefix).
export function evmAddress(publicKeyHex: string): string {
  return '0x' + Buffer.from(keccak_256(Buffer.from(publicKeyHex.slice(2), 'hex'))).subarray(-20).toString('hex');
}
