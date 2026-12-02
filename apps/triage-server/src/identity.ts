// Owner ID proof (Concordium ID, zero-knowledge). The owner's Concordium wallet proves, from the identity behind their
// account, that the identity document an identity provider checked is still valid (default), or that they are 18+.
// Only a range proof is shown: no name, no document number, no dates. We check the proof
// cryptographically, that it answers the exact challenge and statement we issued, that the identity provider is a
// real one on this chain and the credential is active, and that the credential belongs to the owner's account.
import {
  CredentialRegistrationId,
  getPublicData,
  VerifiablePresentation,
  verifyPresentation,
  Web3StatementBuilder,
  type ConcordiumGRPCClient,
  type CredentialStatements,
  type Web3IdProofRequest,
} from '@concordium/web-sdk';

export const MIN_AGE = 18;
export type Claim = 'age' | 'doc';

export interface IdentityProofs {
  // The statement the owner must prove now, from any identity provider on this chain: 'age' = 18 or older;
  // 'doc' = the identity document the provider checked hasn't expired.
  statements(claim?: Claim): Promise<CredentialStatements>;
  // Verifies a presentation against the challenge and statements we issued; returns the identity provider or an error.
  verify(account: string, challenge: string, expected: CredentialStatements, presentationJson: string): Promise<{ issuer: number } | { error: string }>;
}

const CRED_DID = /^did:ccd:(testnet|mainnet):cred:([0-9a-f]{96})$/;
const IDP_DID = /^did:ccd:(testnet|mainnet):idp:(\d+)$/;

// Same content, whatever the field order or number type: the SDK returns the proved statement with its own key order.
const canon = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canon).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${k}:${canon((v as any)[k])}`).join(',')}}`
  : JSON.stringify(String(v));

// The checks after the cryptography: same challenge, exactly the statement we asked for, one account credential from
// an allowed identity provider. Separate from the SDK calls so it can be tested without a wallet.
export function checkRequest(request: Web3IdProofRequest, challenge: string, expected: CredentialStatements, credIssuer: number): string | null {
  if (request.challenge !== challenge) return 'The proof answers a different challenge';
  if (request.credentialStatements.length !== 1 || expected.length !== 1) return 'Expected exactly one account credential';
  const want = expected[0] as { idQualifier: { issuers: number[] }; statement: unknown[] };
  if (canon(request.credentialStatements[0].statement) !== canon(want.statement)) return 'The proof is for a different statement';
  if (!want.idQualifier.issuers.includes(credIssuer)) return 'The identity provider is not one we accept';
  return null;
}

export function identityProofs(client: ConcordiumGRPCClient, network: 'Testnet' | 'Mainnet'): IdentityProofs {
  let issuers: number[] | null = null; // identity providers on this chain (rarely changes)
  return {
    async statements(claim = 'doc') {
      if (!issuers) {
        const list: number[] = [];
        for await (const ip of client.getIdentityProviders()) list.push(Number(ip.ipIdentity));
        issuers = list;
      }
      const today = new Date().toISOString().slice(0, 10).replaceAll('-', ''); // YYYYMMDD, the attribute format
      return new Web3StatementBuilder()
        .addForIdentityCredentials(issuers, (b) => (claim === 'doc' ? b.addRange('idDocExpiresAt', today, '99991231') : b.addMinimumAge(MIN_AGE)))
        .getStatements();
    },

    async verify(account, challenge, expected, presentationJson) {
      let presentation: VerifiablePresentation;
      try {
        presentation = VerifiablePresentation.fromString(presentationJson);
      } catch {
        return { error: 'The presentation is not valid JSON' };
      }
      const vc = presentation.verifiableCredential?.[0] as any;
      const cred = CRED_DID.exec(String(vc?.credentialSubject?.id));
      const idp = IDP_DID.exec(String(vc?.issuer));
      if (presentation.verifiableCredential?.length !== 1 || !cred || !idp) return { error: 'Expected one Concordium account credential' };
      if ((cred[1] === 'testnet') !== (network === 'Testnet')) return { error: 'The proof is for a different network' };
      try {
        // Checks the credential on chain (issuer, validity dates) and returns the public commitments the proof refers to.
        const publicData = await getPublicData(client, network, presentation);
        if (publicData[0].status !== 0) return { error: 'The identity credential is not active (expired or not yet valid)' }; // 0 = Active
        const request = verifyPresentation(presentation, await client.getCryptographicParameters(), publicData.map((p) => p.inputs));
        const problem = checkRequest(request, challenge, expected, Number(idp[2]));
        if (problem) {
          console.warn(`ID proof refused (${problem}). proved: ${canon(request.credentialStatements)} asked: ${canon(expected)}`);
          return { error: problem };
        }
        // The credential must be one of the owner's account's own credentials.
        const info = await client.getAccountInfo(CredentialRegistrationId.fromHexString(cred[2]));
        // The wallet lets the user pick any of their accounts in the proof window, so say which one answered.
        if (info.accountAddress.address !== account)
          return { error: `Your wallet answered with account ${info.accountAddress.address}, not ${account}. In the wallet's proof window, pick the owner account and try again` };
        return { issuer: Number(idp[2]) };
      } catch (e) {
        return { error: `The proof did not verify: ${(e as Error).message}` };
      }
    },
  };
}
