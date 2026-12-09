// The triage server's HTTP routes. All outside services come in as `deps`, so tests can swap in fakes.
import express, { type Request, type Response } from 'express';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { effectivePolicy, FEE_RULES, policyWithFees, tierFor, type Currency, type FeeSettings, type Tier } from '../../../packages/shared/policy.ts';
import { verifyEvmSignature } from './evm.ts';
import { AGENT_KEY, DISPUTE_WINDOW_MS, EVM_AGENT_KEY, LIMITS, disputeBytes, reportHash, reportProblem, signedMessage, verifyAgentSignature, type Submission } from '../../../packages/shared/submission.ts';
import { escrowKey, escrowOf, escrowParams, type Chain } from './chain.ts';
import type { Db, Decision, ReportRow } from './db.ts';
import type { CheckBadge, OwnerOfKey } from './registry.ts';
import { anchorBytes, decisionMessage, depositReport, finishReport, verifyAnchor, waitFinal } from './payouts.ts';
import { MIN_AGE, PERSON_ATTRIBUTES, type Claim, type IdentityProofs } from './identity.ts';
import { CREDENTIAL_TYPE, credentialDocs, type CredentialIssuer, type ReporterAttributes } from './credential.ts';

export interface Facilitator {
  verify(paymentPayload: unknown, requirements: unknown): Promise<any>;
  settle(paymentPayload: unknown, requirements: unknown): Promise<any>;
}

export interface Deps {
  db: Db;
  chain: Chain;
  checkBadge: CheckBadge;
  ownerOfKey: OwnerOfKey;
  facilitator: Facilitator;
  config: {
    payTo: string;          // triage account: receives fees, sends refunds and anchors
    network: string;        // CAIP-2 id
    feePayer: string;       // facilitator's sponsor account, pays gas for reporters
    adminToken: string;     // maintainer token for the MVP dashboard
    keepAccount: string | null; // default public-good account for junk fees
    explorer: string;       // e.g. https://ccdexplorer.io/testnet
    payoutWaitMs?: number;
    trustedAnchorers?: string[]; // triage accounts whose anchors count; default: our own (payTo)
    // Projects whose decisions count toward reputation everywhere. Any other project's decisions count only inside
    // that project, so nobody can farm a reputation by marking their own agent valid in their own repo. Default: none.
    trustedProjects?: string[];
    publicUrl?: string; // this inbox's public address (credential documents point here); default: the request's host
    submitsPerMinute?: number; // per IP, on the submit routes; default: no limit
    // A euro token (Protocol-Level Token, e.g. EUDemo, 6 decimals) projects may charge in instead of CCD. Unset: CCD only.
    // payTo and the junk-fee account must be allowed to hold it (EUDemo has an allow-list).
    euroToken?: string;
    inboxAgent?: number | null; // this inbox's own badged agent id, published so agents can pin it
    credentialDocsUrl?: string; // base URL of the credential documents as registered on chain (default: publicUrl)
    // The judges' "Try both sides" project: only this one demo agent account may submit there, always at the New fee and
    // with no open-report limit, so many judges' runs (and their Junk clicks) never block the demo. Not a trusted project.
    demoProject?: { id: string; account: string };
  };
  now?: () => number;
  // Adapters (e.g. GitHub) hear about accepted reports and finished decisions. Errors there never affect the inbox.
  onEvent?: (e: InboxEvent) => void | Promise<void>;
  // Routes that need the raw request body (e.g. signed webhooks), mounted before JSON parsing.
  mountRaw?: (app: express.Express) => void;
  // "Log in with GitHub": the projects this request's session may manage (empty = not logged in).
  sessionProjects?: (req: Request) => string[];
  // Concordium ID proofs for owners (zero-knowledge "18+ from a real identity provider"). Off when not given.
  identity?: IdentityProofs;
  // Verified Reporter credentials (Concordium Web3 ID, CIS-4) through Concordium's web3id-issuer. Off when not given.
  credentials?: CredentialIssuer;
  // Does this account own a badged agent (Agent Registry)? Gates the gas-costly V1 ID proofs. Off when not given.
  ownsAgent?: (account: string) => Promise<boolean>;
}

export type InboxEvent = { type: 'accepted' | 'decided'; report: ReportRow; ownerIdVerified: boolean; links: { payment: string | null; payout: string | null; anchor: string | null } };

const AUTO_REFUND_MS = 30 * 24 * 60 * 60_000;
const ID_PROOF_VALID_MS = 30 * 24 * 60 * 60_000;
const CREDENTIAL_VALID_MS = 7 * 24 * 60 * 60_000;
export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const TIER_ORDER: Record<Tier, number> = { Proven: 0, Trusted: 1, New: 2, Blocked: 3 };

// The deployed commit, so anyone can match /health and /status to the code on GitHub. Undefined outside a git checkout.
export const COMMIT = (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: fileURLToPath(new URL('.', import.meta.url)), encoding: 'utf8' }).trim(); } catch { return undefined; } })();

export function createApp(deps: Deps) {
  const { db, chain, checkBadge, ownerOfKey, facilitator, config } = deps;
  const now = deps.now ?? Date.now;
  const policy = effectivePolicy();
  const trustedAnchorers = config.trustedAnchorers ?? [config.payTo];
  const app = express();
  app.set('trust proxy', 'loopback'); // behind Caddy or a tunnel on this machine, req.ip is the real client address
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=15552000'); // only over HTTPS (Caddy in front)
    next();
  });
  deps.mountRaw?.(app);
  app.use(express.json({ limit: '256kb' })); // an ID presentation (ZK proofs) is the largest body

  const fail = (res: Response, status: number, error: string, extra: object = {}) => res.status(status).json({ error, ...extra });
  const stop = (res: Response, status: number, error: string, extra: object = {}): null => (fail(res, status, error, extra), null);
  const txLink = (hash: string | null) => (hash ? `${config.explorer}/transaction/${hash}` : null);

  // Each submission costs a chain lookup and a registry call before any fee, so a flood could get our IP rate-limited
  // by the registry, and then every honest agent gets 503. Cap requests per IP.
  // shortcut: in memory, one process; use a shared store if the inbox ever runs on several servers.
  const hits = new Map<string, { n: number; since: number }>();
  function tooMany(req: Request): boolean {
    if (!config.submitsPerMinute) return false;
    const t = now();
    if (hits.size > 10_000) hits.clear(); // bound memory under a spray of addresses
    const h = hits.get(req.ip ?? '');
    if (!h || t - h.since >= 60_000) {
      hits.set(req.ip ?? '', { n: 1, since: t });
      return false;
    }
    return ++h.n > config.submitsPerMinute;
  }

  // One payout run per report at a time: two overlapping runs (double-click, retry, the hourly job) could both send a
  // refund before either saved its transaction hash.
  const finishing = new Map<number, Promise<ReportRow>>();
  function finish(id: number, retryFailed = false): Promise<ReportRow> {
    let run = finishing.get(id);
    if (!run) {
      run = finishReport(db, chain, id, config.payoutWaitMs, now, retryFailed).finally(() => finishing.delete(id));
      finishing.set(id, run);
    }
    return run;
  }

  // Moving a fee into the escrow contract: one run per report at a time, like payouts.
  const depositing = new Map<number, Promise<boolean>>();
  function deposit(id: number): Promise<boolean> {
    let run = depositing.get(id);
    if (!run) {
      run = depositReport(db, chain, id, config.payoutWaitMs, now).finally(() => depositing.delete(id));
      depositing.set(id, run);
    }
    return run;
  }
  // Who the escrow contract lets decide a project's reports (null: not registered, or no escrow). Answers are cached
  // 60 s; a node error is not cached and rejects, so a blip can't quietly send an escrow project's fees down the normal path.
  const maintainers = new Map<string, { at: number; account: Promise<string | null> }>();
  function escrowMaintainer(projectId: string): Promise<string | null> {
    if (!chain.escrow) return Promise.resolve(null);
    const hit = maintainers.get(projectId);
    if (hit && now() - hit.at < 60_000) return hit.account;
    const v1 = chain.escrowV1;
    const account = chain.escrow.maintainer(projectId).then(async (m) => {
      // Escrow is one-way: a project on in v1 but not yet registered in v2 must not quietly fall back to the normal path.
      if (!m && v1 && (await v1.maintainer(projectId))) throw new Error('escrow maintainer not yet registered in the current contract');
      return m;
    });
    account.catch(() => maintainers.delete(projectId));
    maintainers.set(projectId, { at: now(), account });
    return account;
  }

  // A project with its own maintainer token accepts only that token (one project's maintainer can't decide another's
  // reports). Without one, and for server-wide routes, the operator token from config is used.
  // A GitHub login counts only for its own project, never for server-wide routes.
  function isAdmin(req: Request, projectId?: string): boolean {
    if (projectId && deps.sessionProjects?.(req).includes(projectId)) return true;
    const given = req.header('Authorization')?.replace(/^Bearer /, '') ?? '';
    const projectHash = projectId ? db.project(projectId)?.admin_token_sha256 : null;
    const want = Buffer.from(projectHash ?? sha256(config.adminToken), 'hex');
    return given.length > 0 && (projectHash != null || config.adminToken.length > 0) && timingSafeEqual(Buffer.from(sha256(given), 'hex'), want);
  }

  // A project charges in CCD or, when the server has a euro token, in that token. The asset is what x402 and the chain
  // use: 'CCD' or the token id.
  const currencyOf = (projectId?: string): Currency => (projectId && db.project(projectId)?.currency === 'EUR' && config.euroToken ? 'EUR' : 'CCD');
  const assetOf = (projectId?: string) => (currencyOf(projectId) === 'EUR' ? config.euroToken! : 'CCD');
  // The project's own fees (set by its maintainer, within the policy limits), else its currency's defaults.
  function policyFor(projectId?: string) {
    const currency = currencyOf(projectId);
    const fees = projectId ? db.project(projectId)?.fees : null;
    try {
      return policyWithFees(fees ? JSON.parse(fees) : null, currency);
    } catch {
      return policyWithFees(null, currency); // saved fees that break a later, stricter limit fall back to the defaults
    }
  }
  const feesOf = (p: typeof policy): FeeSettings => ({ New: p.tiers.New.feeCcd, Trusted: p.tiers.Trusted.feeCcd, Proven: p.tiers.Proven.feeCcd });

  const trusted = config.trustedProjects ?? [];
  // Decisions that count for this project: the trusted projects' plus its own.
  const counted = (projectId?: string) => (projectId && !trusted.includes(projectId) ? [...trusted, projectId] : trusted);

  function feeFor(account: string, projectId?: string) {
    const p = policyFor(projectId);
    if (projectId && projectId === config.demoProject?.id)
      return { record: db.ownerRecord(account, [projectId]), tier: 'New' as Tier, earnedTier: 'New' as Tier, idNeeded: false, fee: p.tiers.New.feeCcd, maxOpen: Infinity };
    const record = db.ownerRecord(account, counted(projectId)); // the server's own records, never the request's claims
    const earnedTier = tierFor(record, p, db.recentDecisions(account, p.recentWindow, counted(projectId)));
    // The cheaper tiers are for owners who proved a verified human (Concordium ID, renewed every 30 days). Without a
    // current proof, a good record still shows but pays the New fee. Only on inboxes that offer ID proofs.
    const idNeeded = !!deps.identity && (earnedTier === 'Trusted' || earnedTier === 'Proven') && !identityOf(account).verified;
    const tier: Tier = idNeeded ? 'New' : earnedTier;
    // Free (Proven) only on trusted projects: junk on any other project never reaches the trusted record, so a free
    // pass there would let a good name spam every installed repo at no cost (and at our anchor gas).
    const proFree = tier !== 'Proven' || !projectId || trusted.includes(projectId);
    const fee = tier === 'Blocked' ? null : proFree ? p.tiers[tier].feeCcd : Math.max(p.tiers.Proven.feeCcd, p.tiers.Trusted.feeCcd);
    return { record, tier, earnedTier, idNeeded, fee, maxOpen: tier === 'Blocked' ? 0 : p.tiers[tier].maxOpenReports };
  }

  function requirementsFor(fee: number, asset: string) {
    return {
      scheme: 'exact',
      network: config.network,
      asset,
      amount: String(Math.round(fee * 1_000_000)), // 6 decimals: 1 CCD = 1,000,000 microCCD, same for the euro token
      payTo: config.payTo,
      maxTimeoutSeconds: 600,
      extra: { feePayer: config.feePayer },
    };
  }

  // Every check that happens before any money moves. Cheapest checks first; each failure stops here.
  type Admitted = { sub: Submission; agentId: number; fee: number; asset: string; tier: Tier; idNeeded: boolean; signedVia: 'account' | 'cis8-agent-key'; escrow: boolean };
  // Locks taken in admit() are freed when the route's handler has finished (report stored or not), never on the client
  // hanging up: a client that disconnects mid-settle could otherwise retry and pay twice, or open reports past its limit.
  const onDone = (res: Response, f: () => void) => (res.locals.done ??= []).push(f);
  const held = (h: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
    try { await h(req, res); } finally { for (const f of res.locals.done ?? []) f(); }
  };
  const claimed = new Map<string, number>(); // "owner project" → submissions in flight that will store a report
  const paying = new Set<string>(); // nonces of paying requests still in flight
  // `storing`: this request carries a payment, so it will store a report unless something fails.
  // `paid`: the fee is already on chain (/confirm), so even a closed project stores it, and the 30-day refund returns it.
  async function admit(req: Request, res: Response, storing: boolean, paid = false): Promise<Admitted | null> {
    if (tooMany(req)) return stop(res, 429, 'Too many requests from this address; wait a minute');
    const project = db.project(String(req.params.id));
    if (!project) return stop(res, 404, 'Unknown project');
    // Its maintainers removed the GitHub App and can no longer decide here: a fee would only wait out the 30-day refund.
    if (project.closed && !paid) return stop(res, 410, 'This project no longer takes reports (the GitHub App was removed from the repo)');

    const b = req.body ?? {};
    if (project.id === config.demoProject?.id && b.ownerAccount !== config.demoProject.account) return stop(res, 403, 'This project is only for the judges\' demo agent');
    const sub: Submission ={ projectId: project.id, ownerAccount: b.ownerAccount, badge: b.badge, report: b.report, nonce: b.nonce, expiresAt: b.expiresAt };
    if (typeof sub.ownerAccount !== 'string' || typeof sub.badge !== 'string' || typeof sub.nonce !== 'string' || typeof sub.expiresAt !== 'number')
      return stop(res, 400, 'ownerAccount, badge, nonce (strings), expiresAt (number) and report are required');
    if (sub.nonce.length < 16 || sub.nonce.length > 128) return stop(res, 400, 'nonce must be 16-128 characters');
    const problem = reportProblem(sub.report);
    if (problem) return stop(res, 400, problem);

    // Replay protection: a signed submission works once, and only for a short time.
    const t = now();
    if (sub.expiresAt <= t) return stop(res, 401, 'Submission expired; sign a new one');
    if (sub.expiresAt > t + LIMITS.maxLifetimeMs) return stop(res, 400, 'expiresAt is too far in the future (max 15 minutes)');
    // Every request holds its nonce until it answers: the same signed submission sent twice at once (a client retry)
    // would otherwise pay twice and store once, or (free Proven tier, no payment header) hit the nonce's unique key: 500.
    if (db.nonceUsed(sub.nonce) || paying.has(sub.nonce)) return stop(res, 409, 'This signed submission was already used');
    paying.add(sub.nonce);
    onDone(res, () => paying.delete(sub.nonce));

    // Proof the owner sent this, over the exact submission. Either the agent's own CIS-8-linked key signed it,
    // or the owner account's on-chain keys did.
    const agentHeader = req.header('X-Agent-Signature');
    const header = agentHeader ?? req.header('X-Report-Signature');
    let linked: Awaited<ReturnType<typeof ownerOfKey>> | undefined;
    let signature: any;
    try {
      signature = JSON.parse(Buffer.from(header ?? '', 'base64').toString('utf8'));
    } catch {
      return stop(res, 401, 'X-Agent-Signature or X-Report-Signature header is missing or not base64 JSON');
    }
    if (agentHeader) {
      // Solana-style ed25519 key (default) or an Ethereum key (`scheme: 'ethereum-personal-sign'`).
      const evm = signature?.scheme === EVM_AGENT_KEY.scheme;
      const namespace = evm ? (signature.namespace ?? EVM_AGENT_KEY.namespace) : AGENT_KEY.namespace;
      if (evm && (typeof namespace !== 'string' || !/^eip155:\d{1,12}$/.test(namespace))) return stop(res, 400, 'namespace must be eip155:<chain id>');
      if (!(evm ? verifyEvmSignature : verifyAgentSignature)(signature?.publicKey, signedMessage(sub), signature?.signature))
        return stop(res, 401, 'Agent key signature is invalid');
      const keyType = evm ? EVM_AGENT_KEY.keyType : AGENT_KEY.keyType;
      linked = await ownerOfKey({ namespace, keyType, publicKeyHex: signature.publicKey.toLowerCase() }).catch(() => undefined);
      if (linked === undefined) return stop(res, 503, 'Key registry unavailable, try again shortly');
      if (linked?.owner !== sub.ownerAccount) return stop(res, 403, 'Agent key is not linked to ownerAccount on CIS-8');
    } else if (!(await chain.verifySignature(sub.ownerAccount, signedMessage(sub), signature))) {
      return stop(res, 401, 'Signature does not match ownerAccount');
    }

    // Badge: a verified, active agent owned by this account. If the registry can't answer, refuse (fail closed).
    const badge = await checkBadge(sub.badge);
    if (!badge) return stop(res, 503, 'Badge check unavailable, try again shortly');
    if (!badge.valid) return stop(res, 403, 'Agent badge is not valid', { issues: badge.issues });
    if (badge.ownerAccount !== sub.ownerAccount) return stop(res, 403, 'Badge does not belong to ownerAccount');
    if (badge.agentId === null) return stop(res, 503, 'Registry did not return the agent id, try again shortly');
    // An agent key must belong to this exact agent (cross-chain agent: its CIS-8004 external_reference is the key).
    if (agentHeader && linked?.agentId !== badge.agentId) return stop(res, 403, "Agent key is not this agent's external reference");

    // Projects that require it: the owner must hold a current ID proof linked to their document, so a ban on one
    // account also holds on every other account of the same person.
    if (project.require_id && !(identityOf(sub.ownerAccount).verified && db.ownerIdentity(sub.ownerAccount)?.person))
      return stop(res, 403, `This project requires an ID proof that links your accounts. Prove it once at ${config.publicUrl ?? `${req.protocol}://${req.get('host')}`}/verify-owner?claim=person`);
    const { tier, fee, maxOpen, idNeeded } = feeFor(sub.ownerAccount, sub.projectId);
    if (fee === null) return stop(res, 403, 'This owner is blocked');
    // A report is stored only after the seconds-long settle, so requests still in flight hold a slot too; otherwise
    // parallel requests could each pass the limit. The check and the claim run with no await between them.
    const key = `${db.samePerson(sub.ownerAccount).sort()[0]} ${sub.projectId}`; // per person, like the limit itself
    if (db.openReports(sub.ownerAccount, sub.projectId) + (claimed.get(key) ?? 0) >= maxOpen)
      return stop(res, 429, `Too many open reports for tier ${tier} (max ${maxOpen}); wait for a decision`);
    if (storing || fee === 0) {
      claimed.set(key, (claimed.get(key) ?? 0) + 1);
      onDone(res, () => {
        const n = claimed.get(key)! - 1;
        if (n > 0) claimed.set(key, n);
        else claimed.delete(key);
      });
    }

    const asset = assetOf(sub.projectId);
    // CCD fees of projects whose maintainer is registered in the escrow contract go into it (EURQ: the contract holds CCD only).
    let escrow = false;
    try { escrow = fee > 0 && asset === 'CCD' && (await escrowMaintainer(sub.projectId)) !== null; }
    catch { return stop(res, 503, 'The chain did not answer (escrow check); nothing was charged, try again in a minute'); }
    return { sub, agentId: badge.agentId, fee, asset, tier, idNeeded, signedVia: agentHeader ? 'cis8-agent-key' : 'account', escrow };
  }

  // null: the payment was used by a parallel request between our check and this write (the DB's unique key caught it).
  function accept(a: Admitted, payment: { payer: string | null; tx: string | null }, paidMicro = Math.round(a.fee * 1_000_000)): ReportRow | null {
    const r = a.sub.report;
    let id: number;
    try { id = db.acceptReport(
      {
        project_id: a.sub.projectId, owner_account: a.sub.ownerAccount, badge: a.sub.badge, agent_id: a.agentId,
        kind: r.kind, title: r.title, description: r.description, severity: r.severity ?? null, content_hash: reportHash(r),
        fee_micro: paidMicro, currency: a.asset, payer: payment.payer, payment_tx: payment.tx, policy_version: policy.version, created_at: now(),
        signed_via: a.signedVia,
        ref: r.ref ?? null,
      },
      a.sub.nonce,
      a.sub.expiresAt,
    ); } catch (e) {
      if (payment.tx && db.paymentUsed(payment.tx)) return null;
      throw e;
    }
    if (a.escrow) db.setEscrow(id, escrowKey(chain.escrow!.address));
    return db.report(id)!;
  }

  const emit = (type: InboxEvent['type'], r: ReportRow) =>
    void Promise.resolve()
      .then(() => deps.onEvent?.({ type, report: r, ownerIdVerified: identityOf(r.owner_account).verified, links: { payment: txLink(r.payment_tx), payout: txLink(r.payout_tx), anchor: txLink(r.anchor_tx) } }))
      .catch((e) => console.error(`${type} event handler failed:`, e));
  // Tells an agent (and so its human) whether its owner has proved a verified human with Concordium ID, and where.
  const ownerHint = (req: Request, account: string) =>
    identityOf(account).verified ? { idVerified: true } : { idVerified: false, ...(deps.identity ? { verifyAt: `${config.publicUrl ?? `${req.protocol}://${req.get('host')}`}/verify-owner` } : {}) };
  // Where an escrowed fee is held and how an agent reads it back itself (outside tester's report 27: escrow:true alone
  // gave no way to verify the contract it pays into).
  const escrowPointer = () => chain.escrow && {
    contract: `<${chain.escrow.address.index},${chain.escrow.address.subindex}>`,
    view: 'ari_escrow.view_deposit',
    parameter: 'report id as u64 (8 bytes, little-endian)',
    explorer: `${config.explorer}/instance/${chain.escrow.address.index}/${chain.escrow.address.subindex}`,
  };
  const accepted = (res: Response, r: ReportRow | null, how: string) => {
    if (!r) return void fail(res, 409, 'This payment was already used for a report');
    if (r.escrow) void deposit(r.id).catch((e) => console.error(`escrow deposit for report ${r.id} failed (retried hourly):`, e));
    emit('accepted', r);
    res.status(201).json({
      status: 'report accepted', how, reportId: r.id, fee: r.fee_micro / 1e6, currency: r.currency, payer: r.payer, transaction: r.payment_tx, explorer: txLink(r.payment_tx), network: config.network, owner: ownerHint(res.req, r.owner_account),
      // The deposit is sent right after this reply (the payment must finalize first), so its hash can't be here yet.
      ...(r.escrow ? { escrow: { ...escrowPointer(), deposit: `sent next; its transaction shows as escrowDeposit on /owners/${r.owner_account}/record` } } : {}),
    });
  };

  // The escrow contract, for the dashboard's wallet call and for anyone checking where fees are held.
  app.get('/escrow', async (_req, res) => {
    if (!chain.escrow) return void res.json({ enabled: false });
    const decideSchema = await chain.escrow.decideSchema().catch(() => null);
    if (!decideSchema) return void fail(res, 503, 'Could not read the escrow contract; try again shortly');
    res.json({ enabled: true, contract: chain.escrow.address, receiveName: 'ari_escrow.decide', decideSchema, explorer: `${config.explorer}/instance/${chain.escrow.address.index}/${chain.escrow.address.subindex}` });
  });

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', commit: COMMIT });
  });

  // Submit a report. Checks identity first; then 402 with the fee; with a payment header, verify + settle + store.
  app.post('/projects/:id/reports', held(async (req, res) => {
    const a = await admit(req, res, !!req.header('PAYMENT-SIGNATURE'));
    if (!a) return;

    if (a.fee === 0) return void accepted(res, accept(a, { payer: null, tx: null }), 'free for tier Proven');

    const requirements = requirementsFor(a.fee, a.asset);
    const header = req.header('PAYMENT-SIGNATURE');
    if (!header) {
      return void res.status(402).json({
        x402Version: 2,
        error: 'Payment required to submit a report',
        tier: a.tier,
        ...(a.idNeeded ? { idNeeded: 'This owner earned a cheaper tier: prove a verified human once at /verify-owner to pay it' } : {}),
        resource: { url: req.originalUrl, description: `Refundable review fee (${a.fee} ${a.asset})${a.escrow ? `, held in escrow contract ${escrowPointer()?.contract} until the maintainer decides` : ''}` },
        owner: ownerHint(req, a.sub.ownerAccount),
        project: projectHint(a.sub.projectId), // so an agent can refuse an inbox that marks most reports junk, before paying
        escrow: a.escrow, // true: the fee goes into the escrow contract and only the project's maintainer can release it
        ...(a.escrow ? { escrowContract: escrowPointer() } : {}),
        accepts: [requirements],
      });
    }

    let paymentPayload: unknown;
    try {
      paymentPayload = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    } catch {
      return void fail(res, 400, 'PAYMENT-SIGNATURE header is not valid base64 JSON');
    }

    const verdict = await facilitator.verify(paymentPayload, requirements);
    if (!verdict?.isValid) return void fail(res, 402, 'Payment not valid', { reason: verdict?.invalidReason ?? null });
    // Refunds go back to the payer, so the payer must be the owner who signed the submission.
    if (verdict.payer !== a.sub.ownerAccount) return void fail(res, 403, 'Payment must come from ownerAccount');

    const settlement = await facilitator.settle(paymentPayload, requirements);
    if (settlement?.success) {
      if (db.paymentUsed(settlement.transaction)) return void fail(res, 409, 'This payment was already used for a report');
      return void accepted(res, accept(a, { payer: settlement.payer, tx: settlement.transaction }), 'x402');
    }

    // Known facilitator bug (x402-foundation/x402#4492): settle can report failure after the transfer was sent.
    if (String(settlement?.errorReason).startsWith('finalization_failed') && settlement?.transaction) {
      const paid = await chain.findPayment(settlement.transaction, requirements);
      if (paid?.payer === a.sub.ownerAccount && !db.paymentUsed(settlement.transaction))
        return void accepted(res, accept(a, { payer: paid.payer, tx: settlement.transaction }, paid.microCcd), 'x402 (confirmed on-chain)');
    }
    fail(res, 402, 'Payment could not be settled', { reason: settlement?.errorReason ?? null, transaction: settlement?.transaction ?? null });
  }));

  // Accept a payment that already went through on-chain, by its transaction hash. Sends nothing new.
  app.post('/projects/:id/reports/confirm', held(async (req, res) => {
    const transaction = req.body?.transaction;
    if (typeof transaction !== 'string' || !/^[0-9a-f]{64}$/.test(transaction)) return void fail(res, 400, 'transaction (64-char hex hash) is required');
    const a = await admit(req, res, true, true);
    if (!a) return;
    if (db.paymentUsed(transaction)) return void fail(res, 409, 'This payment was already used for a report');
    // At least the current fee: a payment made before the maintainer lowered the fee still counts, and its full
    // amount is what gets refunded.
    const paid = await chain.findPayment(transaction, requirementsFor(a.fee, a.asset));
    if (!paid) return void fail(res, 402, `No finalized payment of at least ${a.fee} ${a.asset} to the inbox was found on-chain`);
    if (paid.payer !== a.sub.ownerAccount) return void fail(res, 403, 'The payment was sent by a different account than ownerAccount');
    accepted(res, accept(a, { payer: paid.payer, tx: transaction }, paid.microCcd), 'confirmed on-chain');
  }));

  // Maintainer queue: open reports first, sorted by the owner's tier (proven owners on top), then oldest first.
  app.get('/projects/:id/reports', async (req, res) => {
    if (!db.project(String(req.params.id))) return void fail(res, 404, 'Unknown project');
    if (!isAdmin(req, String(req.params.id))) return void fail(res, 401, "This project's maintainer token is required");
    const rows = await Promise.all(db.projectReports(String(req.params.id)).map(async (r) => {
      const { record, tier } = feeFor(r.owner_account, r.project_id);
      // Badges can be revoked after a report arrives: re-check open reports so the maintainer sees it before deciding.
      // It never changes the refund: the owner paid while the badge was valid.
      const b = r.status === 'IN_QUEUE' ? await checkBadge(r.badge).catch(() => null) : undefined;
      const badgeNow = b === undefined ? undefined : b === null ? { checked: false } : { checked: true, valid: b.valid && b.ownerAccount === r.owner_account, issues: b.issues };
      const decisionMessages = r.status === 'IN_QUEUE' ? Object.fromEntries((['valid', 'junk', 'duplicate'] as const).map((d) => [d, decisionMessage(r, d)])) : undefined;
      const held = r.escrow ? escrowOf(chain, r) : undefined;
      // settled: the contract already decided this open report (a decide tx that never reached us): the dashboard asks for
      // that tx instead of sending a second decide, which would only fail and burn gas.
      const settled = r.status === 'IN_QUEUE' && held && r.escrow_tx ? (await held.deposit(r.id).catch(() => undefined))?.settled ?? null : null;
      const escrow = r.escrow ? { contract: held?.address ?? null, deposit: txLink(r.escrow_tx), settled, maintainer: r.status !== 'IN_QUEUE' ? null : held && held !== chain.escrow ? await held.maintainer(r.project_id).catch(() => null) : await escrowMaintainer(r.project_id).catch(() => null) } : undefined;
      return { ...r, decisionMessages, escrow, ownerRecord: record, ownerTier: tier, ownerIdentity: identityOf(r.owner_account), ownerCredential: credentialOf(r.owner_account), badgeNow, links: { payment: txLink(r.payment_tx), payout: txLink(r.payout_tx), anchor: txLink(r.anchor_tx), dispute: txLink(r.dispute_tx ?? null) } };
    }));
    rows.sort((x, y) => Number(x.status !== 'IN_QUEUE') - Number(y.status !== 'IN_QUEUE') || TIER_ORDER[x.ownerTier] - TIER_ORDER[y.ownerTier] || x.created_at - y.created_at);
    res.json({ reports: rows });
  });

  // The maintainer's decision. valid/duplicate: refund the payer. junk: fee goes to the public-good account.
  // Then the decision is anchored on-chain. Calling it again finishes any step that didn't complete.
  app.post('/reports/:id/decision', async (req, res) => {
    const r = db.report(Number(req.params.id));
    // An escrow fee is released only by the maintainer's own decide transaction on the contract. That transaction is
    // final and public, so anyone may hand it in here (no login needed): a decision made straight on the contract,
    // without our dashboard, still reaches the inbox.
    const escrowTx = req.body?.escrowTx;
    const onChain = !!r?.escrow && typeof escrowTx === 'string' && /^[0-9a-f]{64}$/.test(escrowTx);
    // Same 401 for unknown reports, so report ids can't be probed without a token.
    const admin = !!r && isAdmin(req, r.project_id);
    if (!r || (!onChain && !admin)) return void fail(res, 401, "The report's project maintainer token is required");
    if (!admin && tooMany(req)) return void fail(res, 429, 'Too many requests from this address; wait a minute'); // each hand-in may wait on the chain
    const decision = req.body?.decision as Decision;
    if (r.status === 'IN_QUEUE') {
      if (!['valid', 'junk', 'duplicate'].includes(decision)) return void fail(res, 400, "decision must be 'valid', 'junk' or 'duplicate'");
      const keepTo = db.project(r.project_id)?.keep_account ?? config.keepAccount;
      if (decision === 'junk' && r.fee_micro > 0 && !keepTo) return void fail(res, 500, 'No public-good account configured (KEEP_ACCOUNT)');
      // A duplicate must name the earlier report it repeats, in the same project, already decided valid or duplicate (an
      // open one could still turn out junk, leaving this record pointing at junk); the anchor carries it.
      let duplicateOf: number | null = null;
      if (decision === 'duplicate') {
        const n = req.body?.duplicateOf;
        const earlier = Number.isSafeInteger(n) ? db.report(n) : undefined;
        if (!earlier || earlier.project_id !== r.project_id || earlier.id >= r.id || (earlier.decision !== 'valid' && earlier.decision !== 'duplicate')) {
          return void fail(res, 400, 'A duplicate must name an earlier report in this project that was already decided valid or duplicate (duplicateOf: its report number); decide that one first');
        }
        duplicateOf = earlier.id;
      }
      if (r.escrow) {
        const held = escrowOf(chain, r);
        if (!onChain || !held) return void fail(res, 400, "This report's fee is held by the escrow contract: decide it from the project's maintainer account in the Concordium Wallet, then send the transaction hash as escrowTx");
        // Anyone may call refund_expired from 30 days after the deposit, less an hour, a little before the inbox's own 30
        // days. If that happened, every decide now fails on chain (AlreadySettled): record the expiry instead of answering
        // "try again" forever.
        const dep = await Promise.resolve().then(() => held.deposit(r.id)).catch(() => undefined);
        if (dep?.settled === 'expired') {
          db.decide(r.id, 'expired', r.payer, now());
          void finish(r.id).catch(() => {}); // the contract already refunded: this only anchors
          return void fail(res, 409, 'The escrow contract already refunded this report on expiry (refund_expired, open to anyone 30 days after the deposit, less an hour); it is recorded as expired and can no longer be decided');
        }
        const d = await held.readDecision(escrowTx);
        if (!d) {
          const state = await Promise.resolve().then(() => chain.txState(escrowTx)).catch(() => null);
          // A second decide fails on chain once an earlier one settled the report: point at the earlier one, or the
          // report sits in the queue forever (the hourly job waits for that decide tx).
          if (state === 'failed') return void fail(res, 400, dep?.settled ? `That transaction failed: the contract already settled this report as ${dep.settled} with an earlier decide. Hand in that earlier transaction (in your wallet's history) as escrowTx` : 'That transaction failed on chain; nothing was decided');
          if (state === 'finalized') return void fail(res, 400, "That transaction is not a decide call for this report on its escrow contract");
          return void fail(res, 409, 'That transaction is not a finalized decide call on the escrow contract (yet); try again in a minute');
        }
        if (d.report !== r.id || d.decision !== decision) return void fail(res, 400, `That transaction decided report ${d.report} as ${d.decision}, not report ${r.id} as ${decision}`);
        // The contract already paid (and checked the sender is the project's maintainer): saving its hash as the payout
        // makes the payout step only confirm it. The sender is recorded as the one who decided.
        const to = decision === 'junk' ? await held.fund() : r.payer; // where the contract actually sent it
        if (db.decide(r.id, decision, to, now(), { signer: d.sender, sig: null }, duplicateOf)) db.setPayoutTx(r.id, escrowTx);
      } else {
        // Optional: the maintainer signs the decision with the account that proved their Concordium ID for this project.
        let signed: { signer: string; sig: string } | undefined;
        if (req.body?.signature === undefined && db.project(r.project_id)?.require_signed) {
          return void fail(res, 403, 'This project requires decisions signed with its maintainer ID account (Concordium Wallet)');
        }
        if (req.body?.signature !== undefined) {
          const m = maintainerIdOf(r.project_id);
          if (!m.verified) return void fail(res, 400, 'Prove your maintainer ID for this project first; decisions are signed with that account');
          if (!(await chain.verifySignature(m.account, decisionMessage(r, decision, duplicateOf), req.body.signature))) return void fail(res, 401, `The signature is not from the maintainer's ID account ${m.account}`);
          signed = { signer: m.account, sig: JSON.stringify(req.body.signature) };
          try { anchorBytes({ ...r, decision, decision_signer: signed.signer, decision_sig: signed.sig, duplicate_of: duplicateOf }); } catch { return void fail(res, 400, 'This decision is too long to anchor with a signature; decide it unsigned'); }
        }
        db.decide(r.id, decision, decision === "junk" ? keepTo : r.payer, now(), signed, duplicateOf);
      }
    } else if (decision && decision !== r.decision) {
      return void fail(res, 409, `Report already decided as ${r.decision}`);
    } else if (onChain && escrowTx !== r.payout_tx) {
      // Handing in the decide tx again is a safe retry; any other hash for a decided report is not.
      return void fail(res, 409, `Report already decided by transaction ${r.payout_tx ?? '(none)'}`);
    }
    try {
      const done = await finish(r.id, admin); // a maintainer's click may resend a transfer that failed on-chain
      if (r.status !== 'ANCHORED' && done.status === 'ANCHORED') emit('decided', done);
      // Without a login (an escrow transaction handed in), only the outcome: report text stays private.
      res.json({ report: admin ? done : { id: done.id, status: done.status, decision: done.decision }, links: { payout: txLink(done.payout_tx), anchor: txLink(done.anchor_tx) }, complete: done.status === 'ANCHORED' });
    } catch (e) {
      fail(res, 502, `Decision saved, but a transaction failed: ${(e as Error).message}. Call again to retry.`);
    }
  });

  // Dispute: the owner disagrees with a Junk. They send RegisterData `disputeBytes(report, project)` from the report's
  // owner account, then hand in the tx here. Nothing changes hands; the project's dispute count is public (/stats).
  // Anyone may hand it in (the chain says who sent it); no login.
  app.post('/reports/:id/dispute', async (req, res) => {
    if (tooMany(req)) return void fail(res, 429, 'Too many requests from this address; wait a minute');
    const r = db.report(Number(req.params.id));
    const tx = req.body?.tx;
    if (typeof tx !== 'string' || !/^[0-9a-f]{64}$/.test(tx)) return void fail(res, 400, 'tx (64-char hex hash) is required');
    if (!r || r.decision !== 'junk') return void fail(res, 404, 'No report decided Junk with that id');
    if (r.dispute_tx === tx) return void res.json({ report: r.id, dispute: txLink(tx) }); // safe retry
    if (r.dispute_tx) return void fail(res, 409, 'This report is already disputed', { dispute: txLink(r.dispute_tx) });
    let onChain;
    try { onChain = await chain.readAnchor(tx); } catch { return void fail(res, 503, 'The chain did not answer; try again in a minute'); }
    if (!onChain) return void fail(res, 409, 'That transaction is not a finalized RegisterData (yet); try again in a minute');
    if (onChain.sender !== r.owner_account) return void fail(res, 403, "Only the report's owner account can dispute it");
    if (!onChain.data.equals(disputeBytes(r.id, r.project_id))) return void fail(res, 400, `The data must be the dispute record for report ${r.id}`);
    if (now() - (r.decided_at ?? 0) > DISPUTE_WINDOW_MS) return void fail(res, 409, 'Disputes are open for 14 days after the Junk decision');
    db.setDispute(r.id, tx, now());
    res.json({ report: r.id, dispute: txLink(tx) });
  });

  // Auto-refund: reports with no decision after 30 days get their fee back. Also runs hourly from server.ts.
  async function expireOld() {
    const ids = db.expiredReportIds(now() - AUTO_REFUND_MS);
    for (const id of ids) {
      const r = db.report(id)!;
      // Escrow: ask the contract first. A maintainer's decide that never reached the inbox must not become "expired"
      // (outside tester, report 34): leave it open until that decide tx is handed in. Node down: try next hour.
      const held = r.escrow && r.escrow_tx ? escrowOf(chain, r) : undefined;
      if (held) {
        const d = await held.deposit(id).catch(() => null);
        if (d === null || (d?.settled && d.settled !== 'expired')) continue;
      }
      // Never deposited (its hash is saved before broadcast, so none was sent): the inbox still holds the fee and refunds it.
      if (r.escrow && !r.escrow_tx) db.setEscrowOff(id);
      db.decide(id, "expired", r.payer, now());
    }
    for (const id of db.openEscrowIds()) await deposit(id).catch(() => {});
    for (const id of db.unfinishedReportIds()) await finish(id).catch(() => {});
    return ids;
  }
  app.post('/admin/expire', async (req, res) => {
    if (!isAdmin(req)) return void fail(res, 401, 'Maintainer token required');
    res.json({ expired: await expireOld() });
  });

  // Public reputation of an owner account: counts, tier, and every decision with its on-chain anchor.
  // Report content is never shown here (security reports are private).
  // With ?verify=1, each decision is checked against its on-chain anchor (sender must be a trusted triage account,
  // bytes must match), and `onChain` counts only the decisions the chain confirms: the record without trusting our DB.
  // ---- Concordium ID proof for owners ----------------------------------------------------------------------------
  // What the record shows: proven by a zero-knowledge presentation from the owner's own account credential.
  function identityOf(account: string) {
    const id = db.ownerIdentity(account);
    // A proof is a snapshot (documents expire, credentials get revoked): it counts for 30 days, then the owner proves again.
    if (id && now() - id.verified_at > ID_PROOF_VALID_MS) return { verified: false, expiredAt: id.verified_at + ID_PROOF_VALID_MS };
    const what = id?.claim === 'age' ? `age ${MIN_AGE}+` : 'a valid identity document';
    if (!id) return { verified: false };
    // personLinked: accounts proven with the same document share one record, so a ban follows the person.
    // Verify & Access proofs leave two public receipts: the anchored request and the anchored audit record (hashes only).
    const onChain = id.request_tx && id.audit_tx ? { via: 'Verify & Access (V1)', request: txLink(id.request_tx), audit: txLink(id.audit_tx) } : undefined;
    return { verified: true, claim: id.claim, personLinked: !!id.person, proves: `${what}, verified by Concordium identity provider ${id.issuer}`, verifiedAt: id.verified_at, validUntil: id.verified_at + ID_PROOF_VALID_MS, ...(onChain ? { onChain } : {}) };
  }
  // shortcut: challenges live in memory for 10 minutes (a restart drops pending ones; the owner just tries again).
  // `project` is set when a maintainer proves for a project instead of an owner for an account.
  const challenges = new Map<string, { account: string; project?: string; claim: Claim; statements: Awaited<ReturnType<IdentityProofs['statements']>>; until: number }>();
  const freshChallenge = async (account: string, claim: Claim, project?: string) => {
    const t = now();
    for (const [c, v] of challenges) if (v.until < t) challenges.delete(c);
    if (challenges.size > 10_000) return null;
    const challenge = randomBytes(32).toString('hex');
    const statements = await deps.identity!.statements(claim);
    challenges.set(challenge, { account, project, claim, statements, until: t + 10 * 60_000 });
    return { challenge, statements };
  };

  // Maintainers prove a verified human too, per project, so both sides of a decision are accountable.
  function maintainerIdOf(projectId: string) {
    const id = db.projectIdentity(projectId);
    if (!id || now() - id.verified_at > ID_PROOF_VALID_MS) return { verified: false };
    return { verified: true, account: id.account, proves:`${id.claim === 'doc' ? 'a valid identity document' : `age ${MIN_AGE}+`}, verified by Concordium identity provider ${id.issuer}`, verifiedAt: id.verified_at, validUntil: id.verified_at + ID_PROOF_VALID_MS };
  }
  app.post('/projects/:id/identity/challenge', async (req, res) => {
    const id = String(req.params.id);
    if (!deps.identity) return void fail(res, 404, 'ID proofs are not enabled on this inbox');
    if (!db.project(id) || !isAdmin(req, id)) return void fail(res, 401, "This project's maintainer login is required");
    const c = await freshChallenge('', req.query.claim === 'age' ? 'age' : 'doc', id);
    if (!c) return void fail(res, 503, 'Too many pending proofs, try again shortly');
    res.json(c);
  });
  app.post('/projects/:id/identity', async (req, res) => {
    const id = String(req.params.id);
    if (!deps.identity) return void fail(res, 404, 'ID proofs are not enabled on this inbox');
    if (!db.project(id) || !isAdmin(req, id)) return void fail(res, 401, "This project's maintainer login is required");
    const { challenge, presentation, account } = req.body ?? {};
    const issued = typeof challenge === 'string' ? challenges.get(challenge) : undefined;
    if (!issued || issued.until < now() || issued.project !== id) return void fail(res, 400, 'Unknown or expired challenge; start again');
    challenges.delete(challenge);
    if (typeof account !== 'string' || typeof presentation !== 'string' || presentation.length > 200_000) return void fail(res, 400, 'account and presentation are required');
    const r = await deps.identity.verify(account, challenge, issued.statements, presentation);
    if ('error' in r) return void fail(res, 403, r.error);
    db.setProjectIdentity(id, account, null, r.issuer, issued.claim, now());
    res.json({ project: id, maintainerId: maintainerIdOf(id) });
  });

  // ---- Verified Reporter credential (Concordium Web3 ID, CIS-4) --------------------------------------------------
  // Shown on the record: the newest credential issued into the owner's wallet, while it is still valid.
  function credentialOf(account: string) {
    const c = db.ownerCredential(account);
    if (!c || c.valid_until < now()) return { issued: false };
    return { issued: true, validReports: c.valid_reports, tier: c.tier, issuedAt: c.issued_at, validUntil: c.valid_until, transaction: txLink(c.tx) };
  }
  const siteOf = (req: Request) => config.publicUrl ?? `${req.protocol}://${req.get('host')}`;
  // Credential documents stay at the address written into the CIS-4 registry on chain, even after the site moves.
  const docsSite = (req: Request) => config.credentialDocsUrl ?? siteOf(req);
  const claimChallenges = new Map<string, { account: string; attributes: ReporterAttributes; until: number }>();
  const claiming = new Set<string>();
  // The documents wallets and verifiers read; the same URLs go into the CIS-4 contract at setup.
  app.get('/credential/:doc', (req, res) => {
    const d = credentialDocs(docsSite(req));
    const body = { 'JsonSchema2023-verified-reporter.json': d.schema, 'credential-metadata.json': d.metadata, 'issuer-metadata.json': d.issuerMetadata }[String(req.params.doc)];
    if (!body) return void fail(res, 404, 'Unknown credential document');
    res.json(body);
  });
  app.get('/credentials/info', (req, res) => {
    const c = deps.credentials;
    const d = credentialDocs(docsSite(req));
    res.json(c ? { enabled: true, credentialType: CREDENTIAL_TYPE, issuer: `did:ccd:${c.network}:sci:${c.registry.index}:${c.registry.subindex}/issuer`, schemaUrl: d.schemaUrl, metadataUrl: d.metadataUrl } : { enabled: false });
  });
  // Step 1: a message the owner signs with their account in the wallet. Only the account's owner can claim its record.
  app.post('/owners/:account/credential/challenge', (req, res) => {
    if (!deps.credentials) return void fail(res, 404, 'Credentials are not enabled on this inbox');
    if (tooMany(req)) return void fail(res, 429, 'Too many requests from this address; wait a minute');
    const t = now();
    for (const [c, v] of claimChallenges) if (v.until < t) claimChallenges.delete(c);
    if (claimChallenges.size > 10_000) return void fail(res, 503, 'Too many pending claims, try again shortly');
    const account = String(req.params.account);
    const { record, tier } = feeFor(account);
    if (tier === 'Blocked' || record.validCount < 1) return void fail(res, 403, 'A Verified Reporter credential needs at least one valid report and an owner who is not blocked');
    // The values are fixed now: the wallet shows exactly these, and the issuer signs exactly these.
    const attributes = { validReports: record.validCount, junkReports: record.junkCount, tier };
    const message = `Claim my Verified Reporter credential from ${siteOf(req)} for ${account}. Nonce ${randomBytes(16).toString('hex')}.`;
    claimChallenges.set(message, { account, attributes, until: t + 10 * 60_000 });
    res.json({ message, attributes });
  });
  // Step 2: the wallet's holder key + the signed message. The issuer signs the credential and registers it on chain.
  app.post('/owners/:account/credential', async (req, res) => {
    const issuer = deps.credentials;
    if (!issuer) return void fail(res, 404, 'Credentials are not enabled on this inbox');
    const account = String(req.params.account);
    const { message, signature, holderId } = req.body ?? {};
    const c = typeof message === 'string' ? claimChallenges.get(message) : undefined;
    if (!c || c.until < now() || c.account !== account) return void fail(res, 400, 'Unknown or expired claim; start again');
    claimChallenges.delete(message);
    if (typeof holderId !== 'string' || !/^[0-9a-f]{64}$/.test(holderId)) return void fail(res, 400, 'holderId (the wallet key, 64 hex) is required');
    if (!(await chain.verifySignature(account, message, signature))) return void fail(res, 403, 'The signature does not match this account');
    // Each claim costs the inbox gas: one at a time per owner (checks and issuing in parallel would pass the limits together),
    // and a new one only when the record changed or the current credential is about to expire.
    if (claiming.has(account)) return void fail(res, 409, 'A claim for this owner is already running');
    if (db.credentialsSince(account, now() - 24 * 60 * 60_000) >= 3) return void fail(res, 429, 'At most 3 credentials a day per owner');
    const last = db.ownerCredential(account);
    if (last && last.valid_until - now() > 2 * 24 * 60 * 60_000 && last.valid_reports === c.attributes.validReports && last.tier === c.attributes.tier)
      return void fail(res, 409, 'Your current credential already shows this record; claim again when the record changes or it nears expiry');
    claiming.add(account);
    const validUntil = now() + CREDENTIAL_VALID_MS; // a snapshot of the record: short, so a record that turns bad stops showing soon
    try {
      const out = await issuer.issue(holderId, c.attributes, new Date(validUntil), credentialDocs(docsSite(req)).metadataUrl);
      // Shown only once the registration is on chain; a failed one is never recorded.
      if ((await settled(out.txHash)) === 'failed') return void fail(res, 502, 'The credential registration failed on chain; try again');
      db.addCredential({ account, holderId, tx: out.txHash, issuedAt: now(), validUntil, validReports: c.attributes.validReports, tier: c.attributes.tier });
      res.json({ txHash: out.txHash, explorer: txLink(out.txHash), credential: out.credential });
    } catch (e) {
      fail(res, 502, (e as Error).message);
    } finally {
      claiming.delete(account);
    }
  });
  // shortcut: still pending after 60 s counts as issued (rare on Concordium's ~2 s finality); upgrade to a background check if it shows up.
  async function settled(txHash: string) {
    for (let i = 0; i < 30; i++) {
      const s = await chain.txState(txHash).catch(() => 'unknown' as const);
      if (s === 'finalized' || s === 'failed') return s;
      await new Promise((r) => setTimeout(r, 2000));
    }
    return 'pending';
  }

  // Step 1: the owner's page asks what to prove. The challenge ties the proof to this request, once.
  app.post('/owners/:account/identity/challenge', async (req, res) => {
    if (!deps.identity) return void fail(res, 404, 'ID proofs are not enabled on this inbox');
    if (tooMany(req)) return void fail(res, 429, 'Too many requests from this address; wait a minute');
    const c = await freshChallenge(String(req.params.account), req.query.claim === 'age' ? 'age' : 'doc');
    if (!c) return void fail(res, 503, 'Too many pending proofs, try again shortly');
    res.json(c);
  });

  // Step 2: the wallet's presentation. Verified against the chain; recorded on the owner's public record.
  app.post('/owners/:account/identity', async (req, res) => {
    if (!deps.identity) return void fail(res, 404, 'ID proofs are not enabled on this inbox');
    const account = String(req.params.account);
    const { challenge, presentation } = req.body ?? {};
    const issued = typeof challenge === 'string' ? challenges.get(challenge) : undefined;
    if (!issued || issued.until < now() || issued.account !== account) return void fail(res, 400, 'Unknown or expired challenge; start again');
    challenges.delete(challenge); // one use, whatever the outcome
    if (typeof presentation !== 'string' || presentation.length > 200_000) return void fail(res, 400, 'presentation (JSON string) is required');
    const r = await deps.identity.verify(account, challenge, issued.statements, presentation);
    if ('error' in r) return void fail(res, 403, r.error);
    db.setOwnerIdentity(account, r.issuer, now(), issued.claim);
    res.json({ ownerAccount: account, identity: identityOf(account) });
  });

  // ---- Verify & Access (V1): same proof, but the request and an audit record are both anchored on chain ----------
  // shortcut: each V1 proof costs two RegisterData transactions of gas, so at most 20 requests per hour server-wide;
  // pending requests live in memory for 10 minutes. Upgrade with sponsored/batched anchors if real traffic comes.
  // Keyed by a secret ticket only the requester gets: the request's transaction hash is public on chain, so keying by
  // it would let anyone watching the chain post garbage and cancel an owner's pending proof.
  const v1Requests = new Map<string, { account: string; claim: Claim; request: any; requestTx: string; until: number }>();
  let v1Window = { since: 0, n: 0 };
  const v1PerAccount = new Map<string, number[]>(); // request times per account, last hour
  const v1UsedSignatures = new Set<string>();
  // What the owner's wallet signs before we pay gas to anchor anything: proof the caller controls the account.
  const v1StartMessage = (account: string, ts: number) => `Accountable Report Inbox: start a Verify & Access ID proof for ${account} at ${ts}`;
  const anchorNow = async (data: Uint8Array) => {
    const tx = await chain.prepareAnchor(data);
    const hash = (await tx.submit()) || tx.hash;
    if ((await settled(hash)) !== 'finalized') throw new Error('the on-chain anchor did not finalize');
    return hash;
  };
  app.post('/owners/:account/identity/v1/request', async (req, res) => {
    if (!deps.identity) return void fail(res, 404, 'ID proofs are not enabled on this inbox');
    if (tooMany(req)) return void fail(res, 429, 'Too many requests from this address; wait a minute');
    const account = String(req.params.account);
    const t = now();
    // Anchoring costs us gas, so only the account's own wallet may start one: a fresh, single-use signed message.
    const { ts, signature } = req.body ?? {};
    if (typeof ts !== 'number' || Math.abs(t - ts) > 5 * 60_000) return void fail(res, 400, 'ts (ms, within 5 minutes) and signature are required');
    const sigKey = JSON.stringify([account, ts, signature]);
    if (v1UsedSignatures.has(sigKey)) return void fail(res, 409, 'This signed start was already used; sign a new one');
    if (!(await chain.verifySignature(account, v1StartMessage(account, ts), signature))) return void fail(res, 401, 'The signature is not from this account');
    // Each V1 proof costs us two anchors: only owners of a badged agent may start one (free accounts can't drain gas).
    if (deps.ownsAgent && !(await deps.ownsAgent(account).catch(() => false)))
      return void fail(res, 403, 'Anchored ID proofs are for accounts that own a badged agent; register your agent first, or use the standard proof');
    const recent = (v1PerAccount.get(account) ?? []).filter((x) => t - x < 3_600_000);
    if (recent.length >= 3) return void fail(res, 429, 'Three anchored ID requests this hour for this account; try later or use the standard proof');
    if (t - v1Window.since > 3_600_000) v1Window = { since: t, n: 0 };
    if (v1Window.n >= 20) return void fail(res, 429, 'Too many anchored ID requests this hour; use the standard proof or try later');
    if (v1UsedSignatures.size > 10_000) v1UsedSignatures.clear(); // entries older than 5 minutes are useless anyway
    v1UsedSignatures.add(sigKey);
    v1PerAccount.set(account, [...recent, t]);
    v1Window.n++;
    for (const [k, v] of v1Requests) if (v.until < t) v1Requests.delete(k);
    const claim: Claim = req.query.claim === 'age' ? 'age' : req.query.claim === 'person' ? 'person' : 'doc';
    try {
      let tx = '';
      const request = await deps.identity.requestV1(claim, siteOf(req), async (d) => (tx = await anchorNow(d)));
      const ticket = randomBytes(32).toString('hex');
      v1Requests.set(ticket, { account, claim, request, requestTx: tx, until: t + 10 * 60_000 });
      res.json({ request, ticket, requestTx: tx, explorer: txLink(tx) });
    } catch (e) {
      fail(res, 502, `Could not anchor the request: ${(e as Error).message}`);
    }
  });
  app.post('/owners/:account/identity/v1', async (req, res) => {
    if (!deps.identity) return void fail(res, 404, 'ID proofs are not enabled on this inbox');
    const account = String(req.params.account);
    const { ticket, presentation } = req.body ?? {};
    const issued = typeof ticket === 'string' ? v1Requests.get(ticket) : undefined;
    if (!issued || issued.until < now() || issued.account !== account) return void fail(res, 400, 'Unknown or expired request; start again');
    v1Requests.delete(ticket); // one use, whatever the outcome
    if (typeof presentation !== 'string' || presentation.length > 200_000) return void fail(res, 400, 'presentation (JSON string) is required');
    const r = await deps.identity.verifyV1(account, issued.request, presentation, anchorNow);
    if ('error' in r) return void fail(res, 403, r.error);
    // Only a keyed hash of the document is kept, never the number itself.
    const doc = PERSON_ATTRIBUTES.map((a) => r.revealed[a]);
    if (issued.claim === 'person' && doc.some((v) => !v)) return void fail(res, 403, 'The proof did not reveal the document fields that were asked for');
    const person = issued.claim === 'person' ? createHmac('sha256', db.personKey()).update(JSON.stringify(doc)).digest('hex') : null;
    db.setOwnerIdentity(account, r.issuer, now(), issued.claim, issued.requestTx, r.auditTx, person);
    res.json({ ownerAccount: account, identity: identityOf(account) });
  });

  // A finalized anchor never changes, so its check result is kept (this route is public; don't redo chain calls).
  const anchorChecks = new Map<string, Awaited<ReturnType<typeof verifyAnchor>>>();
  async function checkAnchor(r: ReportRow) {
    const key = `${r.id}:${r.anchor_tx}`;
    const hit = anchorChecks.get(key);
    if (hit) return hit;
    const v = await verifyAnchor(chain, r, trustedAnchorers);
    if (v.verified === true && v.signatureVerified !== false) anchorChecks.set(key, v); // a failure may only mean "not finalized yet": check again
    return v;
  }

  // An escrow report, read back from the contract itself: the deposit names the account that paid over x402 (the inbox
  // already requires that payer to be the signing owner), holds the fee that was paid, and was settled the way the inbox
  // recorded; the decide transaction came from the account recorded as deciding. Null fields: the node didn't answer (or,
  // for settled, the report is still open). Kept once everything is true for a finished report: none of it can change.
  type EscrowCheck = { refundsPayer: boolean | null; amountMatches: boolean | null; settledMatches: boolean | null; deciderMatches: boolean | null };
  const escrowChecks = new Map<number, EscrowCheck>();
  async function escrowCheck(r: ReportRow): Promise<EscrowCheck> {
    const hit = escrowChecks.get(r.id);
    if (hit) return hit;
    const escrow = escrowOf(chain, r)!;
    const d = await escrow.deposit(r.id).catch(() => null);
    const decided = r.status !== 'IN_QUEUE' && !!r.decision;
    const out: EscrowCheck = {
      refundsPayer: d === null ? null : !!d && d.owner === r.payer && r.payer === r.owner_account,
      amountMatches: d === null ? null : !!d && d.amount === r.fee_micro,
      settledMatches: d === null || !decided ? null : !!d && d.settled === r.decision,
      // A maintainer's decide: the chain checked that transaction's signature; the payout link is that transaction.
      deciderMatches: decided && r.decision !== 'expired' && r.payout_tx
        ? await escrow.readDecision(r.payout_tx, 0).then((x) => (x ? x.sender === r.decision_signer && x.report === r.id && x.decision === r.decision : null), () => null)
        : null,
    };
    // Cache only a full pass: a null (node didn't answer) must be asked again next time (outside tester, report 33).
    if (r.status === 'ANCHORED' && out.refundsPayer && out.amountMatches && out.settledMatches && (out.deciderMatches === true || r.decision === 'expired')) escrowChecks.set(r.id, out);
    return out;
  }

  app.get('/owners/:account/record', async (req, res) => {
    const account = String(req.params.account);
    // A made-up string would otherwise read as a clean "New" owner.
    if (chain.isAccount && !chain.isAccount(account)) return void fail(res, 400, 'Not a Concordium account address');
    const { record, tier, earnedTier, idNeeded, fee } = feeFor(account); // counts and tier: trusted projects only
    const rows = db.ownerReports(account);
    const decisions: Record<string, unknown>[] = rows.map((r) => ({
      reportId: r.id, project: r.project_id, counts: trusted.includes(r.project_id), agentId: r.agent_id, kind: r.kind,
      status: r.status, decision: r.decision, contentHash: r.content_hash, anchor: txLink(r.anchor_tx), payout: txLink(r.payout_tx),
      // A signed decision: anyone can check the signature against the signer's on-chain keys, and its hash is in the anchor.
      // On escrow reports the maintainer signs the decide transaction itself (the payout link), so there is no separate
      // message signature and no "s" in the anchor.
      signedBy: r.decision_signer, signature: r.decision_sig ? JSON.parse(r.decision_sig) : null,
      signedVia: !r.decision_signer ? null : r.decision_sig ? 'wallet message signature' : 'escrow decide transaction',
      // Escrow: the fee sat in the contract; the payout link is then the maintainer's own decide transaction. A deposit
      // the contract refused leaves the fee with the inbox (the normal path): said here, not hidden.
      escrowDeposit: r.escrow ? txLink(r.escrow_tx) : null,
      escrowStatus: r.escrow ? (r.escrow_tx ? 'deposited' : 'pending') : r.escrow_tx ? 'failed: the contract refused the deposit, so the inbox holds this fee' : null,
      ...(!r.escrow && r.escrow_tx ? { escrowDepositFailed: txLink(r.escrow_tx) } : {}),
      ...(r.dispute_tx ? { disputed: txLink(r.dispute_tx) } : {}), // the owner disputed this Junk on chain
    }));
    if (req.query.verify !== '1') return void res.json({ ownerAccount: account, identity: identityOf(account), credential: credentialOf(account), ...record, tier, earnedTier, idNeeded, nextFeeCcd: fee, trustedProjects: trusted, decisions });

    const onChain = { valid: 0, junk: 0, duplicate: 0, expired: 0, unverified: 0 };
    for (const [i, r] of rows.entries()) {
      let { verified, issue, signatureVerified } = await checkAnchor(r);
      // Escrow: the anchor alone says nothing about the money, so read the contract too (outside tester, report 32).
      if (r.escrow && r.escrow_tx && escrowOf(chain, r)) {
        const e = await escrowCheck(r);
        // One answer for "the contract paid out as recorded", apart from the anchor-based verified flag.
        const parts = [e.refundsPayer, e.amountMatches, e.settledMatches, r.decision === 'expired' ? true : e.deciderMatches];
        const escrowPayoutVerified = r.status !== 'ANCHORED' ? null : parts.includes(false) ? false : parts.includes(null) ? null : true;
        Object.assign(decisions[i], { escrowRefundsPayer: e.refundsPayer, escrowAmountMatches: e.amountMatches, escrowSettledMatches: e.settledMatches, escrowPayoutVerified });
        if (e.deciderMatches !== null) signatureVerified = e.deciderMatches;
        const wrong = [e.refundsPayer === false && 'the deposit refunds another account', e.amountMatches === false && 'the deposit holds a different amount than was paid',
          e.settledMatches === false && 'the contract settled it differently than recorded', e.deciderMatches === false && 'the decide transaction came from another account'].filter(Boolean);
        if (verified === true && wrong.length) { verified = false; issue = `Escrow: ${wrong.join('; ')}`; }
        else if (verified === true && parts.includes(null) && r.status === 'ANCHORED') { verified = null; issue = 'Escrow: the node did not answer for the contract (not a mismatch)'; }
      }
      Object.assign(decisions[i], { verified, verifyIssue: issue, signatureVerified });
      // A dispute: the owner's own RegisterData, re-read (sender and bytes). Null: the node didn't answer.
      if (r.dispute_tx) {
        const d = await chain.readAnchor(r.dispute_tx).catch(() => undefined);
        decisions[i].disputeVerified = d === undefined ? null : !!d && d.sender === r.owner_account && d.data.equals(disputeBytes(r.id, r.project_id));
      }
      if (!trusted.includes(r.project_id)) continue;
      if (verified) onChain[r.decision as keyof typeof onChain]++;
      else if (verified === false) onChain.unverified++;
    }
    res.json({ ownerAccount: account, identity: identityOf(account), credential: credentialOf(account), ...record, tier, earnedTier, idNeeded, nextFeeCcd: fee, trustedProjects: trusted, trustedAnchorers, onChain, decisions });
  });

  // Public stats for a project, so a maintainer's junk rate is visible too.
  function statsOf(projectId: string) {
    const counts: Record<string, number> = { open: 0, valid: 0, junk: 0, duplicate: 0, expired: 0, junkFromBlocked: 0, disputed: 0, disputedFromBlocked: 0 };
    // Junk given to an owner the trusted record blocks is spam handled, not a greedy maintainer, so the junk rate agents
    // judge inboxes by leaves it out (else a spam wave makes a good inbox look like a bait inbox). Only trusted
    // projects' decisions can block someone there, so an untrusted bait inbox can't use this to clean its own rate.
    const blocked = new Map<string, boolean>();
    const isBlocked = (a: string) => {
      if (!blocked.has(a)) blocked.set(a, tierFor(db.ownerRecord(a, trusted), policy, db.recentDecisions(a, policy.recentWindow, trusted)) === 'Blocked');
      return blocked.get(a)!;
    };
    for (const r of db.projectReports(projectId)) {
      counts[r.decision ?? 'open']++;
      if (r.decision === 'junk' && isBlocked(r.owner_account)) counts.junkFromBlocked++;
      // Owners who said this project's Junk was wrong, on chain. A blocked spammer disputing all their junk is not a
      // signal against the maintainer (same reason as junkFromBlocked), so those are counted apart.
      if (r.dispute_tx) counts[isBlocked(r.owner_account) ? 'disputedFromBlocked' : 'disputed']++;
    }
    const decided = counts.valid + counts.junk + counts.duplicate - counts.junkFromBlocked;
    return { project: projectId, ...counts, junkRate: decided ? (counts.junk - counts.junkFromBlocked) / decided : null, fees: feesOf(policyFor(projectId)), currency: assetOf(projectId), maintainerId: maintainerIdOf(projectId), requireId: !!db.project(projectId)?.require_id, requireSigned: !!db.project(projectId)?.require_signed, closed: !!db.project(projectId)?.closed };
  }
  function projectHint(projectId: string) {
    const s = statsOf(projectId);
    return { id: projectId, trusted: trusted.includes(projectId), decided: s.valid + s.junk - s.junkFromBlocked + s.duplicate, junkRate: s.junkRate };
  }
  app.get('/projects/:id/stats', (req, res) => {
    if (!db.project(String(req.params.id))) return void fail(res, 404, 'Unknown project');
    res.json(statsOf(String(req.params.id)));
  });

  // Public directory: every owner whose agents have used this inbox, and every project, with what is already public
  // per record (tiers and counts from trusted projects, stats, fees). No report content, no maintainer details.
  // shortcut: rebuilt at most every 30 s (it reads every owner); an indexer replaces it at scale.
  let dirCache: { at: number; body: unknown } | null = null;
  app.get('/directory', (_req, res) => {
    if (dirCache && now() - dirCache.at < 30_000) return void res.json(dirCache.body);
    const owners = db.allOwners().map((o) => {
      const { record, tier, earnedTier, fee } = feeFor(o.account);
      return { account: o.account, agents: o.agents, reports: o.reports, lastActivity: o.last, ...record, tier, earnedTier, nextFeeCcd: fee, idVerified: identityOf(o.account).verified, credential: credentialOf(o.account).issued };
    });
    const projects = db.allProjects().filter((p) => !p.closed).map((p) => ({ id: p.id, name: p.name, repo: p.github_repo, trusted: trusted.includes(p.id), ...statsOf(p.id) }));
    dirCache = { at: now(), body: { owners, projects, trustedProjects: trusted } };
    res.json(dirCache.body);
  });

  // Fee settings for a project's maintainer. The fund that receives junk fees is shown but can't be changed here, so
  // a maintainer can never route junk fees to themselves.
  app.get('/projects/:id/settings', async (req, res) => {
    const id = String(req.params.id);
    if (!db.project(id) || !isAdmin(req, id)) return void fail(res, 401, "This project's maintainer login is required");
    const p = db.project(id)!;
    const rules = FEE_RULES[currencyOf(id)];
    res.json({ currency: assetOf(id), euroToken: config.euroToken ?? null, inboxAgent: config.inboxAgent ?? null, fees: feesOf(policyFor(id)), defaults: rules.defaults,
      limits: { paidFeeMin: rules.paidFeeMin, feeMax: rules.feeMax }, junkFeesGoTo: p.keep_account ?? config.keepAccount, requireId: !!p.require_id, requireSigned: !!p.require_signed, idProofs: !!deps.identity,
      escrow: chain.escrow ? { contract: chain.escrow.address, maintainer: await escrowMaintainer(id).catch(() => null) } : null });
  });
  app.put('/projects/:id/settings', (req, res) => {
    const id = String(req.params.id);
    if (!db.project(id) || !isAdmin(req, id)) return void fail(res, 401, "This project's maintainer login is required");
    const b = req.body ?? {};
    if (!('fees' in b) && !('currency' in b) && !('requireId' in b) && !('requireSigned' in b)) return void fail(res, 400, 'Send fees, currency, requireId or requireSigned');
    // Check every field first, then save: a request that answers 400 must change nothing.
    if ('requireSigned' in b) {
      if (typeof b.requireSigned !== 'boolean') return void fail(res, 400, 'requireSigned must be true or false');
      // Switching it on without a signer would lock every decision until someone proves an ID.
      if (b.requireSigned && !maintainerIdOf(id).verified) return void fail(res, 400, 'Prove your maintainer ID first: decisions are signed with that account');
    }
    if ('requireId' in b) {
      if (typeof b.requireId !== 'boolean') return void fail(res, 400, 'requireId must be true or false');
      if (b.requireId && !deps.identity) return void fail(res, 400, 'This inbox has no ID proofs set up');
    }
    if ('currency' in b) {
      if (b.currency !== 'CCD' && b.currency !== 'EUR') return void fail(res, 400, "currency must be 'CCD' or 'EUR'");
      if (b.currency === 'EUR' && !config.euroToken) return void fail(res, 400, 'This inbox has no euro token set up');
    }
    const fees = 'fees' in b && b.fees !== null ? { New: Number(b.fees?.New), Trusted: Number(b.fees?.Trusted), Proven: Number(b.fees?.Proven) } : null;
    if (fees) {
      const currency: Currency = 'currency' in b ? (b.currency === 'EUR' && config.euroToken ? 'EUR' : 'CCD') : currencyOf(id);
      try { policyWithFees(fees, currency); } catch (e) { return void fail(res, 400, (e as Error).message); }
    }
    if ('requireSigned' in b) db.setProjectRequireSigned(id, b.requireSigned);
    if ('requireId' in b) db.setProjectRequireId(id, b.requireId);
    // Open reports keep the currency they were paid in; only new submissions use the new one.
    if ('currency' in b) db.setProjectCurrency(id, b.currency); // also resets the fees to that currency's defaults
    if ('fees' in b) db.setProjectFees(id, fees); // null: back to the defaults
    res.json({ currency: assetOf(id), fees: feesOf(policyFor(id)), requireId: !!db.project(id)!.require_id, requireSigned: !!db.project(id)!.require_signed });
  });

  // Turn on escrow for a project: the inbox (the contract's operator, the only account allowed to register a project's
  // first maintainer) registers the account that proved the project's maintainer ID. One way: the contract has no
  // "unregister", and from then on only that account can release the project's CCD fees or hand the role on.
  const registering = new Set<string>();
  app.post('/projects/:id/escrow', async (req, res) => {
    const id = String(req.params.id);
    if (!db.project(id) || !isAdmin(req, id)) return void fail(res, 401, "This project's maintainer login is required");
    if (!chain.escrow) return void fail(res, 404, 'This inbox has no escrow contract');
    const m = maintainerIdOf(id);
    if (!m.verified) return void fail(res, 400, 'Prove your maintainer ID first: its account becomes the only one that can release fees');
    if (registering.has(id)) return void fail(res, 409, 'Escrow is already being turned on for this project');
    registering.add(id);
    try {
      const current = await chain.escrow.maintainer(id).catch(() => undefined);
      if (current === undefined) return void fail(res, 503, 'The chain did not answer; try again in a minute');
      if (current) return void fail(res, 409, `Escrow is already on for this project (maintainer ${current})`);
      const tx = await chain.escrow.prepare('set_maintainer', escrowParams.setMaintainer(id, m.account!));
      const hash = (await tx.submit()) || tx.hash;
      const state = await waitFinal(chain, hash, config.payoutWaitMs ?? 60_000);
      maintainers.delete(id);
      if (state !== 'finalized') return void fail(res, 502, `The registration did not finalize (${state}); check ${txLink(hash)} before trying again`);
      res.json({ escrow: { contract: chain.escrow.address, maintainer: m.account }, transaction: txLink(hash) });
    } finally {
      registering.delete(id);
    }
  });

  // The web pages (plain HTML/CSS/JS in ./web): landing, the maintainer app, and the owner's ID proof page.
  const page = (file: string) => async (_req: Request, res: Response) =>
    void res.type('html').send(await readFile(new URL(`./web/${file}`, import.meta.url), 'utf8'));
  app.get('/', page('landing.html'));
  app.get(['/app', '/dashboard'], page('app.html'));
  app.get('/verify-owner', page('owner.html'));
  app.get('/docs', page('docs.html'));
  app.get('/judges', page('judges.html'));
  app.get('/claim-credential', page('credential.html'));
  app.get('/status', page('status.html'));
  // Written by src/status-check.ts (the read-only live checks, run on a timer); public, nothing secret in it.
  app.get('/status.json', async (_req, res) => {
    const s = await readFile(new URL('../data/status.json', import.meta.url), 'utf8').catch(() => null);
    if (!s) return void fail(res, 404, 'No live check has run on this server yet');
    res.type('json').set('Cache-Control', 'no-store').send(s);
  });
  app.use(express.static(fileURLToPath(new URL('./web/', import.meta.url)), { index: false }));
  // Express's default error page prints a stack trace with server paths (e.g. for a body that isn't JSON).
  app.use((err: { status?: number }, _req: Request, res: Response, _next: unknown) => {
    const status = err.status && err.status < 500 ? err.status : 500;
    if (status === 500) console.error(err);
    res.status(status).json({ error: status === 500 ? 'Internal error' : 'Bad request body (must be JSON, at most 256 kB)' });
  });

  return { app, expireOld };
}
