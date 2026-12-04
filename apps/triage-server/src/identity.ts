// Owner ID proof (Concordium ID, zero-knowledge). The owner's Concordium wallet proves, from the identity behind their
// account, that the identity document an identity provider checked is still valid (default), or that they are 18+.
// Only a range proof is shown: no name, no document number, no dates. We check the proof
// cryptographically, that it answers the exact challenge and statement we issued, that the identity provider is a
// real one on this chain and the credential is active, and that the credential belongs to the owner's account.
import {
  CredentialRegistrationId,
  getPublicData,
  IdentityProviderDID,
  TransactionHash,
  VerifiablePresentationV1,
  VerificationAuditRecordV1,
  VerificationRequestV1,
  VerifiablePresentation,
  verifyPresentation,
  Web3StatementBuilder,
  type ConcordiumGRPCClient,
  type CredentialStatements,
  type Web3IdProofRequest,
} from '@concordium/web-sdk';
import { randomBytes, randomUUID } from 'node:crypto';

export const MIN_AGE = 18;
// 'person': 'doc' plus the document's issuer, type and number revealed to the inbox, so one person's accounts share a record.
export type Claim = 'age' | 'doc' | 'person';
export const PERSON_ATTRIBUTES = ['idDocIssuer', 'idDocType', 'idDocNo'] as const;

export interface IdentityProofs {
  // The statement the owner must prove now, from any identity provider on this chain: 'age' = 18 or older;
  // 'doc' = the identity document the provider checked hasn't expired.
  statements(claim?: Claim): Promise<CredentialStatements>;
  // Verifies a presentation against the challenge and statements we issued; returns the identity provider or an error.
  verify(account: string, challenge: string, expected: CredentialStatements, presentationJson: string): Promise<{ issuer: number } | { error: string }>;
  // Verify & Access (V1): the request is anchored on chain (RegisterData) before the wallet sees it; the answer is
  // checked against that anchor and the chain, and an audit record (hash only) is anchored too. `anchor` sends the
  // bytes and resolves with the finalized transaction hash.
  requestV1(claim: Claim, site: string, anchor: Anchor): Promise<VerificationRequestV1.JSON>;
  verifyV1(account: string, request: VerificationRequestV1.JSON, presentationJson: string, anchor: Anchor): Promise<{ issuer: number; auditTx: string; revealed: Record<string, string> } | { error: string }>;
}
export type Anchor = (data: Uint8Array) => Promise<string>;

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
  const idps = async () => {
    if (!issuers) {
      const list: number[] = [];
      for await (const ip of client.getIdentityProviders()) list.push(Number(ip.ipIdentity));
      issuers = list;
    }
    return issuers;
  };
  const today = () => new Date().toISOString().slice(0, 10).replaceAll('-', ''); // YYYYMMDD, the attribute format
  return {
    async statements(claim = 'doc') {
      return new Web3StatementBuilder()
        .addForIdentityCredentials(await idps(), (b) => (claim === 'age' ? b.addMinimumAge(MIN_AGE) : b.addRange('idDocExpiresAt', today(), '99991231')))
        .getStatements();
    },

    async requestV1(claim, site, anchor) {
      const dids = (await idps()).map((i) => new IdentityProviderDID(network, i));
      // Account credentials only: an identity-only proof (no account) couldn't be tied to the owner's account.
      const claims = VerificationRequestV1.claimsBuilder()
        .addAccountClaims(dids, (b) => {
          if (claim === 'age') return void b.addMinimumAge(MIN_AGE);
          b.addRange('idDocExpiresAt', today(), '99991231');
          if (claim === 'person') for (const a of PERSON_ATTRIBUTES) b.revealAttribute(a);
        })
        .getClaims();
      const context = VerificationRequestV1.createSimpleContext(randomBytes(32), randomUUID(), site, `accountable-report-inbox owner ID (${claim})`);
      const tx = await anchor(VerificationRequestV1.createAnchor(context, claims, { app: 'accountable-report-inbox' }));
      return VerificationRequestV1.create(context, claims, TransactionHash.fromHexString(tx)).toJSON();
    },

    async verifyV1(account, requestJson, presentationJson, anchor) {
      let presentation: VerifiablePresentationV1.Type;
      try {
        presentation = VerifiablePresentationV1.fromJSON(JSON.parse(presentationJson));
      } catch {
        return { error: 'The presentation is not valid V1 JSON' };
      }
      const vc = (presentation.toJSON().verifiableCredential ?? []) as any[];
      const cred = CRED_DID.exec(String(vc[0]?.credentialSubject?.id));
      const idp = IDP_DID.exec(String(vc[0]?.issuer));
      if (vc.length !== 1 || !cred || !idp) return { error: 'Expected one Concordium account credential' };
      try {
        // The SDK's full check: the presentation answers this exact anchored request (context + claims), the proofs
        // verify against chain data, the credential is active, and the request anchor is on chain.
        const request = VerificationRequestV1.fromJSON(requestJson);
        const checked = await VerificationAuditRecordV1.createChecked(randomUUID(), request, presentation, client, network);
        if (checked.type === 'failed') {
          console.warn(`V1 ID proof refused: ${checked.error.message}`);
          return { error: `The proof did not verify: ${checked.error.message}` };
        }
        const info = await client.getAccountInfo(CredentialRegistrationId.fromHexString(cred[2]));
        if (info.accountAddress.address !== account)
          return { error: `Your wallet answered with account ${info.accountAddress.address}, not ${account}. Pick the owner account and try again` };
        // The public audit trail: only a hash of request + presentation goes on chain.
        const auditTx = await anchor(VerificationAuditRecordV1.createAnchor(checked.result, { app: 'accountable-report-inbox' }));
        // Revealed attributes come back as proven "attribute = value" statements (checked by createChecked above).
        const revealed: Record<string, string> = {};
        for (const st of vc[0]?.credentialSubject?.statement ?? []) if (st?.type === 'AttributeValue') revealed[st.attributeTag] = String(st.attributeValue);
        return { issuer: Number(idp[2]), auditTx, revealed };
      } catch (e) {
        return { error: `The proof did not verify: ${(e as Error).message}` };
      }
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
