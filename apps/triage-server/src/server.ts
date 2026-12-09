// Starts the triage server with the real services (Concordium node, facilitator, registry; CCD_NET picks testnet or mainnet).
// Run from the repo root: node --env-file=.env apps/triage-server/src/server.ts
import { readFile } from 'node:fs/promises';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { createApp, sha256 } from './app.ts';
import { judgeDemo } from './judges.ts';
import { concordiumChain } from './chain.ts';
import { openDb } from './db.ts';
import { githubAdapter } from './github.ts';
import { identityProofs } from './identity.ts';
import { web3idIssuer } from './credential.ts';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';
import { TokenId } from '@concordium/web-sdk';
import { keyRegistryClient, registryClient } from './registry.ts';
import { inboxAgentOf } from '../../../packages/shared/submission.ts';

const env = (name: string, fallback?: string) => {
  const v = process.env[name] || fallback;
  if (!v) throw new Error(`${name} is not set in .env`);
  return v;
};

// One switch for the network: the node, registry lookups, CIS-8 keys, ID proofs, credentials, the explorer and the x402
// network id all follow it (each can still be overridden on its own).
const NET = env('CCD_NET', 'testnet') as 'testnet' | 'mainnet';
if (NET !== 'testnet' && NET !== 'mainnet') throw new Error("CCD_NET must be 'testnet' or 'mainnet'");
const MAINNET = NET === 'mainnet';
const GRPC_HOST = env('CCD_GRPC_HOST', MAINNET ? 'grpc.mainnet.concordium.software' : 'grpc.testnet.concordium.com');
const EXPLORER = env('EXPLORER_URL', `https://ccdexplorer.io/${NET}`);
const REGISTRY_URL = env('REGISTRY_URL', 'https://agent-registry-mcp.concordium.com/');
// The CIS-8 key registry agents link their other-chain keys in. Testnet's is known; on mainnet it must be set.
const cis8At = env('CIS8_CONTRACT', MAINNET ? undefined : '<12801,0>').match(/^<?(\d+),\s*(\d+)>?$/);
if (!cis8At) throw new Error('CIS8_CONTRACT must look like <index,subindex>');

const PAY_TO = env('PAY_TO_ACCOUNT');
const FACILITATOR_URL = env('X402_FACILITATOR_URL');
const FACILITATOR_KEY = env('X402_FACILITATOR_API_KEY');

// Storage lives in apps/triage-server/data/ (gitignored).
const dataDir = new URL('../data/', import.meta.url);
mkdirSync(dataDir, { recursive: true });
const db = openDb(fileURLToPath(new URL('triage.db', dataDir)));
db.addProject(env('PROJECT_ID', 'demo'), env('PROJECT_NAME', 'Demo library'));
// Optional: the project's own maintainer token. Without it, the project uses ADMIN_TOKEN (the operator token).
if (process.env.PROJECT_ADMIN_TOKEN) db.setProjectToken(env('PROJECT_ID', 'demo'), sha256(process.env.PROJECT_ADMIN_TOKEN));

// Payments used before the database existed still count as used.
try {
  for (const tx of JSON.parse(await readFile(new URL('used-transactions.json', dataDir), 'utf8')) as string[]) db.markPaymentUsed(tx);
} catch {}

const escrowAt = process.env.ESCROW_CONTRACT?.match(/^<?(\d+),\s*(\d+)>?$/);
if (process.env.ESCROW_CONTRACT && !escrowAt) throw new Error('ESCROW_CONTRACT must look like <index,subindex>');
const escrowV1At = process.env.ESCROW_CONTRACT_V1?.match(/^<?(\d+),\s*(\d+)>?$/);
if (process.env.ESCROW_CONTRACT_V1 && !escrowV1At) throw new Error('ESCROW_CONTRACT_V1 must look like <index,subindex>');
const chain = concordiumChain({
  host: GRPC_HOST,
  port: Number(env('CCD_GRPC_PORT', '20000')),
  sender: PAY_TO,
  senderKey: process.env.TRIAGE_PRIVATE_KEY, // only needed to send refunds, keeps and anchors
  // Optional: the escrow contract (contracts/escrow, deployed by deploy-escrow.ts) that holds CCD fees until the maintainer decides.
  escrow: escrowAt ? { index: Number(escrowAt[1]), subindex: Number(escrowAt[2]) } : undefined,
  // After moving to the v2 contract: the first one, for reports whose fees were deposited there (read and decide only).
  escrowV1: escrowV1At ? { index: Number(escrowV1At[1]), subindex: Number(escrowV1At[2]) } : undefined,
});

// Concordium ID proofs for owners (zero-knowledge, verified against the chain).
const grpc = new ConcordiumGRPCNodeClient(GRPC_HOST, Number(env('CCD_GRPC_PORT', '20000')), credentials.createSsl());
const identity = identityProofs(grpc, MAINNET ? 'Mainnet' : 'Testnet');

// Optional: Verified Reporter credentials. Needs Concordium's web3id-issuer running and a CIS-4 registry (docs/CREDENTIAL.md).
const registry = process.env.CREDENTIAL_REGISTRY?.match(/^<?(\d+),\s*(\d+)>?$/);
// Needs PUBLIC_URL: the credential's document URLs must not come from a request's (fakeable) Host header.
const issuer = process.env.CREDENTIAL_ISSUER_URL && registry && process.env.PUBLIC_URL
  ? web3idIssuer(process.env.CREDENTIAL_ISSUER_URL, { index: Number(registry[1]), subindex: Number(registry[2]) }, NET)
  : undefined;
if (process.env.CREDENTIAL_ISSUER_URL && !issuer) console.warn('Credentials stay off: set CREDENTIAL_REGISTRY and PUBLIC_URL too');

// Optional euro fees: a Protocol-Level Token (e.g. EUDemo) projects can charge in. Amounts are stored like microCCD,
// so only a 6-decimal token works. PAY_TO_ACCOUNT and KEEP_ACCOUNT must be on the token's allow-list.
const EURO_TOKEN = process.env.EURO_TOKEN || undefined;
if (EURO_TOKEN) {
  const decimals = (await grpc.getTokenInfo(TokenId.fromString(EURO_TOKEN))).state.decimals;
  if (decimals !== 6) throw new Error(`EURO_TOKEN ${EURO_TOKEN} has ${decimals} decimals; only 6 is supported`);
}

const post = (path: string, body: unknown) =>
  fetch(new URL(path, FACILITATOR_URL), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': FACILITATOR_KEY },
    body: JSON.stringify(body),
  }).then((r) => r.json());

// The facilitator's sponsor account pays the reporter's gas. Reporters need it to build the payment.
const supported = await fetch(new URL('supported', FACILITATOR_URL), { headers: { 'X-API-KEY': FACILITATOR_KEY } }).then((r) => r.json());
// The x402 network id (CAIP-2: the genesis hash) of the chosen network; the sponsor must be the facilitator's for it.
const X402_NETWORK = env('CCD_NETWORK', MAINNET ? 'ccd:9dd9ca4d19e9393877d2c44b70f89acb' : 'ccd:4221332d34e1694168c2a0c0b3fd0f27');
const kinds: any[] = supported.kinds ?? [];
// On testnet the hosted facilitator's first entry has always been the sponsor; never guess like that on mainnet.
const FEE_PAYER: string | undefined = (kinds.find((k) => k.network === X402_NETWORK) ?? (MAINNET ? undefined : kinds[0]))?.extra?.feePayer;
if (!FEE_PAYER) throw new Error(`The facilitator offers no sponsor for ${X402_NETWORK}`);

// This inbox's own badged agent, published in the SECURITY.md line and bot comments so agents can pin it.
const INBOX_AGENT = await inboxAgentOf(PAY_TO, REGISTRY_URL, undefined, NET).catch(() => null);
if (INBOX_AGENT === null) console.warn(`PAY_TO_ACCOUNT owns no badged agent: agents will refuse to pay this inbox`);

// Optional GitHub App adapter (see docs/DEPLOY.md). Off unless GITHUB_APP_ID is set.
const github = process.env.GITHUB_APP_ID
  ? githubAdapter({
      appId: process.env.GITHUB_APP_ID,
      privateKey: readFileSync(env('GITHUB_APP_PRIVATE_KEY_PATH'), 'utf8'),
      webhookSecret: env('GITHUB_WEBHOOK_SECRET'),
      // Optional allowlist; empty = every repo the App is installed on gets its own project.
      repos: (process.env.GITHUB_REPOS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      inboxUrl: env('PUBLIC_URL', 'http://localhost:3000'),
      // A private repo's name is never stored, so the public directory and stats can't leak it.
      projectFor: (repo) => db.repoProject(repo.id, repo.private ? 'Private repository' : repo.full_name),
      closeProject: (repo) => db.closeRepoProject(repo.id),
      clientId: process.env.GITHUB_CLIENT_ID || undefined,
      clientSecret: process.env.GITHUB_CLIENT_SECRET || undefined,
      inboxAgent: INBOX_AGENT,
    })
  : null;

// Optional judges' "Try both sides" demo (see docs/DEPLOY.md): a dedicated demo agent account sends real paid reports to
// its own untrusted project. Off unless all three DEMO_AGENT_* lines are set.
const DEMO = process.env.DEMO_AGENT_ACCOUNT && process.env.DEMO_AGENT_KEY && process.env.DEMO_AGENT_BADGE
  ? { id: env('DEMO_PROJECT_ID', 'judge-demo'), account: process.env.DEMO_AGENT_ACCOUNT, key: process.env.DEMO_AGENT_KEY, badge: process.env.DEMO_AGENT_BADGE }
  : null;
const DEMO_TOKEN = randomBytes(24).toString('hex');
if (DEMO) {
  db.addProject(DEMO.id, 'Judges\' demo (try both sides)');
  db.setProjectToken(DEMO.id, sha256(DEMO_TOKEN));
  db.setProjectFees(DEMO.id, { New: 50, Trusted: 50, Proven: 0 }); // the lowest fee the policy allows
  // Judges are invited to click Junk: its deposit goes back to the demo agent itself, so a visitor (or someone with many
  // addresses) clicking Junk on every run can't empty the demo account. Only gas is spent. Said so on /judges.
  db.setProjectKeep(DEMO.id, DEMO.account);
}

const { app, expireOld } = createApp({
  onEvent: github?.onEvent,
  mountRaw: github?.mount,
  sessionProjects: github?.sessionProjects,
  identity,
  credentials: issuer,
  ownsAgent: (account) => inboxAgentOf(account, REGISTRY_URL, undefined, NET).then((id) => id !== null),
  db,
  chain,
  checkBadge: registryClient(REGISTRY_URL, NET),
  ownerOfKey: keyRegistryClient(REGISTRY_URL, NET, { index: Number(cis8At[1]), subindex: Number(cis8At[2]) }),
  facilitator: {
    verify: (paymentPayload, paymentRequirements) => post('verify', { x402Version: 2, paymentPayload, paymentRequirements }),
    settle: (paymentPayload, paymentRequirements) => post('settle', { x402Version: 2, paymentPayload, paymentRequirements }),
  },
  config: {
    payTo: PAY_TO,
    network: X402_NETWORK,
    feePayer: FEE_PAYER,
    adminToken: env('ADMIN_TOKEN'),
    keepAccount: process.env.KEEP_ACCOUNT || null,
    explorer: EXPLORER,
    // Triage accounts whose anchors count in ?verify=1 (comma-separated). Default: this server's own account.
    trustedAnchorers: process.env.TRUSTED_ANCHORERS?.split(',').map((s) => s.trim()).filter(Boolean),
    // Projects whose decisions count toward reputation everywhere: this server's own project plus TRUSTED_PROJECTS.
    // GitHub-installed projects count only inside themselves until the operator adds them here.
    publicUrl: process.env.PUBLIC_URL || undefined,
    trustedProjects: [env('PROJECT_ID', 'demo'), ...(process.env.TRUSTED_PROJECTS ?? '').split(',').map((s) => s.trim()).filter(Boolean)],
    submitsPerMinute: Number(process.env.SUBMITS_PER_MINUTE ?? 30),
    euroToken: EURO_TOKEN,
    inboxAgent: INBOX_AGENT,
    credentialDocsUrl: process.env.CREDENTIAL_DOCS_URL || undefined,
    demoProject: DEMO ? { id: DEMO.id, account: DEMO.account } : undefined,
  },
});

const PORT = Number(process.env.PORT ?? 3000);
if (DEMO) {
  // The demo agent uses the same SDK as any outside agent (needs apps/reporter-agent's npm ci).
  const { submitReport } = await import('../../reporter-agent/src/submit-report.ts');
  judgeDemo(app, {
    projectId: DEMO.id,
    inboxUrl: `http://127.0.0.1:${PORT}`,
    adminToken: DEMO_TOKEN,
    explorer: EXPLORER,
    db,
    checkBadge: registryClient(REGISTRY_URL, NET),
    runsPerDay: Number(process.env.DEMO_RUNS_PER_DAY ?? 30),
    submit: (report, log) =>
      submitReport(report, { inboxUrl: `http://127.0.0.1:${PORT}`, projectId: DEMO.id, account: DEMO.account, accountKey: DEMO.key, badge: DEMO.badge, inboxAgent: INBOX_AGENT ?? undefined, maxFeeCcd: 50, log,
        maxJunkRate: 1 }), // judges are invited to click Junk here, so this project's junk rate says nothing
  });
}

// The inbox agent's Agent Card at the usual A2A address: the exact bytes its CIS-8004 entry points at, served only when
// their SHA-256 matches the hash anchored on chain (so this copy can't drift from what the registry vouches for).
let card: { at: number; body: Buffer } | null = null;
let cardTried = 0; // at most one registry lookup per 5 minutes, so this public route can't get our IP rate-limited
app.get('/.well-known/agent-card.json', async (_req, res) => {
  if ((!card || Date.now() - card.at > 60 * 60_000) && Date.now() - cardTried > 5 * 60_000) {
    cardTried = Date.now();
    const found = await fetch(new URL(`v1/check-badge/${PAY_TO}?network=${NET}`, REGISTRY_URL))
      .then((r) => r.json()).then((b) => (b.agents ?? []).find((a: any) => Number(a.token_id) === INBOX_AGENT && a.on_chain?.owner_account === PAY_TO)).catch(() => null);
    const body = found?.agent_uri ? await fetch(found.agent_uri, { signal: AbortSignal.timeout(5000) }).then(async (r) => Buffer.from(await r.arrayBuffer())).catch(() => null) : null;
    if (body && createHash('sha256').update(body).digest('hex') === found.on_chain?.metadata_hash_hex) card = { at: Date.now(), body };
  }
  if (!card) return void res.status(404).json({ error: 'The inbox agent card is not available right now' });
  res.type('json').set('Access-Control-Allow-Origin', '*').send(card.body);
});

// Hourly: auto-refund reports with no decision after 30 days, and finish any decision interrupted by a restart.
const runExpiry = () => expireOld().catch((e) => console.error('expiry job failed:', e));
setInterval(runExpiry, 60 * 60_000);
void runExpiry();

app.listen(PORT, () => {
  console.log(`triage server listening on http://localhost:${PORT} (dashboard: /dashboard)`);
});
