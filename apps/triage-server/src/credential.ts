// "Verified Reporter" credential (Concordium Web3 ID, CIS-4). The inbox issues an owner a credential that sits in their
// own Concordium Wallet and states their track record (valid and junk counts, tier). Any other site can then check it
// with a zero-knowledge proof, without asking this inbox: reputation the owner carries.
// Signing the commitments and registering on chain is done by Concordium's own `web3id-issuer` service
// (github.com/Concordium/concordium-web3id, services/web3id-issuer), against a CIS-4 `credential_registry` contract.

export const CREDENTIAL_TYPE = 'VerifiedReporterCredential';

export type ReporterAttributes = { ownerAccount: string; validReports: number; junkReports: number; tier: string; inbox: string };

export interface CredentialIssuer {
  registry: { index: number; subindex: number };
  network: 'testnet' | 'mainnet';
  // Returns the issuer's transaction and the signed credential ({ proof, randomness, ... }) for the wallet.
  issue(holderId: string, attributes: ReporterAttributes, validUntil: Date, metadataUrl: string): Promise<{ txHash: string; credential: any }>;
}

export function web3idIssuer(issuerUrl: string, registry: { index: number; subindex: number }, network: 'testnet' | 'mainnet'): CredentialIssuer {
  const base = issuerUrl.replace(/\/$/, '');
  return {
    registry,
    network,
    async issue(holderId, attributes, validUntil, metadataUrl) {
      const res = await fetch(`${base}/v0/issue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          credentialSubject: { id: `did:ccd:${network}:pkc:${holderId}`, attributes },
          validFrom: new Date().toISOString(),
          validUntil: validUntil.toISOString(),
          holderRevocable: true,
          metadataUrl: { url: metadataUrl, hash: null },
        }),
      });
      if (!res.ok) throw new Error(`Issuer refused: ${res.status} ${await res.text()}`);
      return res.json();
    },
  };
}

// The JSON documents the wallet and verifiers read (served by the inbox; their URLs go into the contract at setup).
export function credentialDocs(publicUrl: string) {
  const base = publicUrl.replace(/\/$/, '');
  return {
    schemaUrl: `${base}/credential/JsonSchema2023-verified-reporter.json`,
    metadataUrl: `${base}/credential/credential-metadata.json`,
    issuerMetadataUrl: `${base}/credential/issuer-metadata.json`,
    schema: {
      $id: `${base}/credential/JsonSchema2023-verified-reporter.json`,
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      name: 'Verified Reporter',
      description: "An AI-agent owner's track record of human-reviewed reports on the Accountable Report Inbox.",
      type: 'object',
      properties: {
        credentialSubject: {
          type: 'object',
          properties: {
            id: { title: 'Credential subject id', type: 'string', description: 'Credential subject identifier' },
            attributes: {
              type: 'object',
              properties: {
                ownerAccount: { title: 'Owner account', type: 'string', description: 'Concordium account that owns the agents' },
                validReports: { title: 'Valid reports', type: 'integer', description: 'Reports a maintainer marked valid (trusted projects)' },
                junkReports: { title: 'Junk reports', type: 'integer', description: 'Reports a maintainer marked junk (trusted projects)' },
                tier: { title: 'Tier', type: 'string', description: 'New, Trusted or Proven when issued' },
                inbox: { title: 'Issued by', type: 'string', description: 'The inbox that issued this credential' },
              },
              required: ['ownerAccount', 'validReports', 'junkReports', 'tier', 'inbox'],
            },
          },
          required: ['id', 'attributes'],
        },
      },
      required: ['credentialSubject'],
    },
    metadata: { title: 'Verified Reporter', logo: { url: `${base}/logo.svg` }, backgroundColor: '#1B2E22' },
    issuerMetadata: { name: 'Accountable Report Inbox', description: 'Issues Verified Reporter credentials to AI-agent owners.', url: base, icon: { url: `${base}/logo.svg` } },
  };
}
