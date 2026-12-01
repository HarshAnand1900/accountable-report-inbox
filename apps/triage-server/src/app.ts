// The triage server's HTTP routes. All outside services come in as `deps`, so tests can swap in fakes.
import express, { type Request, type Response } from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { effectivePolicy, LIMITS as FEE_LIMITS, policyWithFees, tierFor, type FeeSettings, type Tier } from '../../../packages/shared/policy.ts';
import { AGENT_KEY, LIMITS, reportHash, reportProblem, signedMessage, verifyAgentSignature, type Submission } from '../../../packages/shared/submission.ts';
import type { Chain } from './chain.ts';
import type { Db, Decision, ReportRow } from './db.ts';
import type { CheckBadge, OwnerOfKey } from './registry.ts';
import { finishReport, verifyAnchor } from './payouts.ts';
import { MIN_AGE, type Claim, type IdentityProofs } from './identity.ts';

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
    submitsPerMinute?: number; // per IP, on the submit routes; default: no limit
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
}

export type InboxEvent = { type: 'accepted' | 'decided'; report: ReportRow; ownerIdVerified: boolean; links: { payment: string | null; payout: string | null; anchor: string | null } };

const AUTO_REFUND_MS = 30 * 24 * 60 * 60_000;
const ID_PROOF_VALID_MS = 30 * 24 * 60 * 60_000;
export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const TIER_ORDER: Record<Tier, number> = { Proven: 0, Trusted: 1, New: 2, Blocked: 3 };

export function createApp(deps: Deps) {
  const { db, chain, checkBadge, ownerOfKey, facilitator, config } = deps;
  const now = deps.now ?? Date.now;
  const policy = effectivePolicy();
  const trustedAnchorers = config.trustedAnchorers ?? [config.payTo];
  const app = express();
  app.set('trust proxy', 'loopback'); // behind Caddy or a tunnel on this machine, req.ip is the real client address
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
  function finish(id: number): Promise<ReportRow> {
    let run = finishing.get(id);
    if (!run) {
      run = finishReport(db, chain, id, config.payoutWaitMs, now).finally(() => finishing.delete(id));
      finishing.set(id, run);
    }
    return run;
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

  // The project's own fees (set by its maintainer, within the policy limits), else the default policy.
  function policyFor(projectId?: string) {
    const fees = projectId ? db.project(projectId)?.fees : null;
    try {
      return fees ? policyWithFees(JSON.parse(fees)) : policy;
    } catch {
      return policy; // saved fees that break a later, stricter limit fall back to the defaults
    }
  }
  const feesOf = (p: typeof policy): FeeSettings => ({ New: p.tiers.New.feeCcd, Trusted: p.tiers.Trusted.feeCcd, Proven: p.tiers.Proven.feeCcd });

  const trusted = config.trustedProjects ?? [];
  // Decisions that count for this project: the trusted projects' plus its own.
  const counted = (projectId?: string) => (projectId && !trusted.includes(projectId) ? [...trusted, projectId] : trusted);

  function feeFor(account: string, projectId?: string) {
    const p = policyFor(projectId);
    const record = db.ownerRecord(account, counted(projectId)); // the server's own records, never the request's claims
    const earnedTier = tierFor(record, p, db.recentDecisions(account, p.recentWindow, counted(projectId)));
    // The cheaper tiers are for owners who proved a verified human (Concordium ID, renewed every 30 days). Without a
    // current proof, a good record still shows but pays the New fee. Only on inboxes that offer ID proofs.
    const idNeeded = !!deps.identity && (earnedTier === 'Trusted' || earnedTier === 'Proven') && !identityOf(account).verified;
    const tier: Tier = idNeeded ? 'New' : earnedTier;
    return { record, tier, earnedTier, idNeeded, fee: tier === 'Blocked' ? null : p.tiers[tier].feeCcd, maxOpen: tier === 'Blocked' ? 0 : p.tiers[tier].maxOpenReports };
  }

  function requirementsFor(feeCcd: number) {
    return {
      scheme: 'exact',
      network: config.network,
      asset: 'CCD',
      amount: String(Math.round(feeCcd * 1_000_000)), // 1 CCD = 1,000,000 microCCD
      payTo: config.payTo,
      maxTimeoutSeconds: 600,
      extra: { feePayer: config.feePayer },
    };
  }

  // Every check that happens before any money moves. Cheapest checks first; each failure stops here.
  type Admitted = { sub: Submission; agentId: number; fee: number; tier: Tier; idNeeded: boolean; signedVia: 'account' | 'cis8-agent-key' };
  const claimed = new Map<string, number>(); // "owner project" → submissions in flight that will store a report
  // `storing`: this request carries a payment, so it will store a report unless something fails.
  async function admit(req: Request, res: Response, storing: boolean): Promise<Admitted | null> {
    if (tooMany(req)) return stop(res, 429, 'Too many requests from this address; wait a minute');
    const project = db.project(String(req.params.id));
    if (!project) return stop(res, 404, 'Unknown project');

    const b = req.body ?? {};
    const sub: Submission = { projectId: project.id, ownerAccount: b.ownerAccount, badge: b.badge, report: b.report, nonce: b.nonce, expiresAt: b.expiresAt };
    if (typeof sub.ownerAccount !== 'string' || typeof sub.badge !== 'string' || typeof sub.nonce !== 'string' || typeof sub.expiresAt !== 'number')
      return stop(res, 400, 'ownerAccount, badge, nonce (strings), expiresAt (number) and report are required');
    if (sub.nonce.length < 16 || sub.nonce.length > 128) return stop(res, 400, 'nonce must be 16-128 characters');
    const problem = reportProblem(sub.report);
    if (problem) return stop(res, 400, problem);

    // Replay protection: a signed submission works once, and only for a short time.
    const t = now();
    if (sub.expiresAt <= t) return stop(res, 401, 'Submission expired; sign a new one');
    if (sub.expiresAt > t + LIMITS.maxLifetimeMs) return stop(res, 400, 'expiresAt is too far in the future (max 15 minutes)');
    if (db.nonceUsed(sub.nonce)) return stop(res, 409, 'This signed submission was already used');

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
      if (!verifyAgentSignature(signature?.publicKey, signedMessage(sub), signature?.signature))
        return stop(res, 401, 'Agent key signature is invalid');
      linked = await ownerOfKey({ namespace: AGENT_KEY.namespace, keyType: AGENT_KEY.keyType, publicKeyHex: signature.publicKey }).catch(() => undefined);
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

    const { tier, fee, maxOpen, idNeeded } = feeFor(sub.ownerAccount, sub.projectId);
    if (fee === null) return stop(res, 403, 'This owner is blocked');
    // A report is stored only after the seconds-long settle, so requests still in flight hold a slot too; otherwise
    // parallel requests could each pass the limit. The check and the claim run with no await between them.
    const key = `${sub.ownerAccount} ${sub.projectId}`;
    if (db.openReports(sub.ownerAccount, sub.projectId) + (claimed.get(key) ?? 0) >= maxOpen)
      return stop(res, 429, `Too many open reports for tier ${tier} (max ${maxOpen}); wait for a decision`);
    if (storing || fee === 0) {
      claimed.set(key, (claimed.get(key) ?? 0) + 1);
      let held = true;
      // Once the response is sent (or the client is gone), the report is either stored or not coming: free the slot.
      res.on('close', () => {
        if (!held) return;
        held = false;
        const n = claimed.get(key)! - 1;
        if (n > 0) claimed.set(key, n);
        else claimed.delete(key);
      });
    }

    return { sub, agentId: badge.agentId, fee, tier, idNeeded, signedVia: agentHeader ? 'cis8-agent-key' : 'account' };
  }

  function accept(a: Admitted, payment: { payer: string | null; tx: string | null }, paidMicro = Math.round(a.fee * 1_000_000)): ReportRow {
    const r = a.sub.report;
    const id = db.acceptReport(
      {
        project_id: a.sub.projectId, owner_account: a.sub.ownerAccount, badge: a.sub.badge, agent_id: a.agentId,
        kind: r.kind, title: r.title, description: r.description, severity: r.severity ?? null, content_hash: reportHash(r),
        fee_micro: paidMicro, payer: payment.payer, payment_tx: payment.tx, policy_version: policy.version, created_at: now(),
        signed_via: a.signedVia,
        ref: r.ref ?? null,
      },
      a.sub.nonce,
      a.sub.expiresAt,
    );
    return db.report(id)!;
  }

  const emit = (type: InboxEvent['type'], r: ReportRow) =>
    void Promise.resolve()
      .then(() => deps.onEvent?.({ type, report: r, ownerIdVerified: identityOf(r.owner_account).verified, links: { payment: txLink(r.payment_tx), payout: txLink(r.payout_tx), anchor: txLink(r.anchor_tx) } }))
      .catch((e) => console.error(`${type} event handler failed:`, e));
  // Tells an agent (and so its human) whether its owner has proved a verified human with Concordium ID, and where.
  const ownerHint = (req: Request, account: string) =>
    identityOf(account).verified ? { idVerified: true } : { idVerified: false, ...(deps.identity ? { verifyAt: `${req.protocol}://${req.get('host')}/verify-owner` } : {}) };
  const accepted = (res: Response, r: ReportRow, how: string) => {
    emit('accepted', r);
    res.status(201).json({ status: 'report accepted', how, reportId: r.id, fee: r.fee_micro / 1e6, payer: r.payer, transaction: r.payment_tx, explorer: txLink(r.payment_tx), network: config.network, owner: ownerHint(res.req, r.owner_account) });
  };

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Submit a report. Checks identity first; then 402 with the fee; with a payment header, verify + settle + store.
  app.post('/projects/:id/reports', async (req, res) => {
    const a = await admit(req, res, !!req.header('PAYMENT-SIGNATURE'));
    if (!a) return;

    if (a.fee === 0) return void accepted(res, accept(a, { payer: null, tx: null }), 'free for tier Proven');

    const requirements = requirementsFor(a.fee);
    const header = req.header('PAYMENT-SIGNATURE');
    if (!header) {
      return void res.status(402).json({
        x402Version: 2,
        error: 'Payment required to submit a report',
        tier: a.tier,
        ...(a.idNeeded ? { idNeeded: 'This owner earned a cheaper tier: prove a verified human once at /verify-owner to pay it' } : {}),
        resource: { url: req.originalUrl, description: `Refundable review fee (${a.fee} CCD)` },
        owner: ownerHint(req, a.sub.ownerAccount),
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
  });

  // Accept a payment that already went through on-chain, by its transaction hash. Sends nothing new.
  app.post('/projects/:id/reports/confirm', async (req, res) => {
    const transaction = req.body?.transaction;
    if (typeof transaction !== 'string' || !/^[0-9a-f]{64}$/.test(transaction)) return void fail(res, 400, 'transaction (64-char hex hash) is required');
    const a = await admit(req, res, true);
    if (!a) return;
    if (db.paymentUsed(transaction)) return void fail(res, 409, 'This payment was already used for a report');
    // At least the current fee: a payment made before the maintainer lowered the fee still counts, and its full
    // amount is what gets refunded.
    const paid = await chain.findPayment(transaction, requirementsFor(a.fee));
    if (!paid) return void fail(res, 402, `No finalized payment of at least ${a.fee} CCD to the inbox was found on-chain`);
    if (paid.payer !== a.sub.ownerAccount) return void fail(res, 403, 'The payment was sent by a different account than ownerAccount');
    accepted(res, accept(a, { payer: paid.payer, tx: transaction }, paid.microCcd), 'confirmed on-chain');
  });

  // Maintainer queue: open reports first, sorted by the owner's tier (proven owners on top), then oldest first.
  app.get('/projects/:id/reports', (req, res) => {
    if (!db.project(String(req.params.id))) return void fail(res, 404, 'Unknown project');
    if (!isAdmin(req, String(req.params.id))) return void fail(res, 401, "This project's maintainer token is required");
    const rows = db.projectReports(String(req.params.id)).map((r) => {
      const { record, tier } = feeFor(r.owner_account, r.project_id);
      return { ...r, ownerRecord: record, ownerTier: tier, ownerIdentity: identityOf(r.owner_account), links: { payment: txLink(r.payment_tx), payout: txLink(r.payout_tx), anchor: txLink(r.anchor_tx) } };
    });
    rows.sort((x, y) => Number(x.status !== 'IN_QUEUE') - Number(y.status !== 'IN_QUEUE') || TIER_ORDER[x.ownerTier] - TIER_ORDER[y.ownerTier] || x.created_at - y.created_at);
    res.json({ reports: rows });
  });

  // The maintainer's decision. valid/duplicate: refund the payer. junk: fee goes to the public-good account.
  // Then the decision is anchored on-chain. Calling it again finishes any step that didn't complete.
  app.post('/reports/:id/decision', async (req, res) => {
    const r = db.report(Number(req.params.id));
    // Same 401 for unknown reports, so report ids can't be probed without a token.
    if (!r || !isAdmin(req, r.project_id)) return void fail(res, 401, "The report's project maintainer token is required");
    const decision = req.body?.decision as Decision;
    if (r.status === 'IN_QUEUE') {
      if (!['valid', 'junk', 'duplicate'].includes(decision)) return void fail(res, 400, "decision must be 'valid', 'junk' or 'duplicate'");
      const keepTo = db.project(r.project_id)?.keep_account ?? config.keepAccount;
      if (decision === 'junk' && r.fee_micro > 0 && !keepTo) return void fail(res, 500, 'No public-good account configured (KEEP_ACCOUNT)');
      db.decide(r.id, decision, decision === "junk" ? keepTo : r.payer, r.owner_account, now());
    } else if (decision && decision !== r.decision) {
      return void fail(res, 409, `Report already decided as ${r.decision}`);
    }
    try {
      const done = await finish(r.id);
      if (r.status !== 'ANCHORED' && done.status === 'ANCHORED') emit('decided', done);
      res.json({ report: done, links: { payout: txLink(done.payout_tx), anchor: txLink(done.anchor_tx) }, complete: done.status === 'ANCHORED' });
    } catch (e) {
      fail(res, 502, `Decision saved, but a transaction failed: ${(e as Error).message}. Call again to retry.`);
    }
  });

  // Auto-refund: reports with no decision after 30 days get their fee back. Also runs hourly from server.ts.
  async function expireOld() {
    const ids = db.expiredReportIds(now() - AUTO_REFUND_MS);
    for (const id of ids) {
      const r = db.report(id)!;
      db.decide(id, "expired", r.payer, r.owner_account, now());
    }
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
    const what = id?.claim === 'doc' ? 'a valid identity document' : `age ${MIN_AGE}+`;
    return id ? { verified: true, claim: id.claim, proves: `${what}, verified by Concordium identity provider ${id.issuer}`, verifiedAt: id.verified_at, validUntil: id.verified_at + ID_PROOF_VALID_MS } : { verified: false };
  }
  // shortcut: challenges live in memory for 10 minutes (a restart drops pending ones; the owner just tries again).
  const challenges = new Map<string, { account: string; claim: Claim; statements: Awaited<ReturnType<IdentityProofs['statements']>>; until: number }>();

  // Step 1: the owner's page asks what to prove. The challenge ties the proof to this request, once.
  app.post('/owners/:account/identity/challenge', async (req, res) => {
    if (!deps.identity) return void fail(res, 404, 'ID proofs are not enabled on this inbox');
    if (tooMany(req)) return void fail(res, 429, 'Too many requests from this address; wait a minute');
    const t = now();
    for (const [c, v] of challenges) if (v.until < t) challenges.delete(c);
    if (challenges.size > 10_000) return void fail(res, 503, 'Too many pending proofs, try again shortly');
    const challenge = randomBytes(32).toString('hex');
    const claim: Claim = req.query.claim === 'age' ? 'age' : 'doc';
    const statements = await deps.identity.statements(claim);
    challenges.set(challenge, { account: String(req.params.account), claim, statements, until: t + 10 * 60_000 });
    res.json({ challenge, statements });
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

  // A finalized anchor never changes, so its check result is kept (this route is public; don't redo chain calls).
  const anchorChecks = new Map<string, Awaited<ReturnType<typeof verifyAnchor>>>();
  async function checkAnchor(r: ReportRow) {
    const key = `${r.id}:${r.anchor_tx}`;
    const hit = anchorChecks.get(key);
    if (hit) return hit;
    const v = await verifyAnchor(chain, r, trustedAnchorers);
    if (v.verified === true) anchorChecks.set(key, v); // a failure may only mean "not finalized yet": check again
    return v;
  }

  app.get('/owners/:account/record', async (req, res) => {
    const account = String(req.params.account);
    const { record, tier, earnedTier, idNeeded, fee } = feeFor(account); // counts and tier: trusted projects only
    const rows = db.ownerReports(account);
    const decisions: Record<string, unknown>[] = rows.map((r) => ({
      reportId: r.id, project: r.project_id, counts: trusted.includes(r.project_id), agentId: r.agent_id, kind: r.kind,
      status: r.status, decision: r.decision, contentHash: r.content_hash, anchor: txLink(r.anchor_tx), payout: txLink(r.payout_tx),
    }));
    if (req.query.verify !== '1') return void res.json({ ownerAccount: account, identity: identityOf(account), ...record, tier, earnedTier, idNeeded, nextFeeCcd: fee, trustedProjects: trusted, decisions });

    const onChain = { valid: 0, junk: 0, duplicate: 0, expired: 0, unverified: 0 };
    for (const [i, r] of rows.entries()) {
      const { verified, issue } = await checkAnchor(r);
      Object.assign(decisions[i], { verified, verifyIssue: issue });
      if (!trusted.includes(r.project_id)) continue;
      if (verified) onChain[r.decision as keyof typeof onChain]++;
      else if (verified === false) onChain.unverified++;
    }
    res.json({ ownerAccount: account, identity: identityOf(account), ...record, tier, earnedTier, idNeeded, nextFeeCcd: fee, trustedProjects: trusted, trustedAnchorers, onChain, decisions });
  });

  // Public stats for a project, so a maintainer's junk rate is visible too.
  function statsOf(projectId: string) {
    const counts: Record<string, number> = { open: 0, valid: 0, junk: 0, duplicate: 0, expired: 0 };
    for (const r of db.projectReports(projectId)) counts[r.decision ?? 'open']++;
    const decided = counts.valid + counts.junk + counts.duplicate;
    return { project: projectId, ...counts, junkRate: decided ? counts.junk / decided : null, fees: feesOf(policyFor(projectId)) };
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
      return { account: o.account, agents: o.agents, reports: o.reports, lastActivity: o.last, ...record, tier, earnedTier, nextFeeCcd: fee, idVerified: identityOf(o.account).verified };
    });
    const projects = db.allProjects().map((p) => ({ id: p.id, name: p.name, repo: p.github_repo, trusted: trusted.includes(p.id), ...statsOf(p.id) }));
    dirCache = { at: now(), body: { owners, projects, trustedProjects: trusted } };
    res.json(dirCache.body);
  });

  // Fee settings for a project's maintainer. The fund that receives junk fees is shown but can't be changed here, so
  // a maintainer can never route junk fees to themselves.
  app.get('/projects/:id/settings', (req, res) => {
    const id = String(req.params.id);
    if (!db.project(id) || !isAdmin(req, id)) return void fail(res, 401, "This project's maintainer login is required");
    res.json({ fees: feesOf(policyFor(id)), prGate: !!db.project(id)!.pr_gate, defaults: feesOf(policy), limits: { paidFeeMin: FEE_LIMITS.paidFeeMin, feeMaxCcd: FEE_LIMITS.feeMaxCcd },
      junkFeesGoTo: db.project(id)!.keep_account ?? config.keepAccount });
  });
  app.put('/projects/:id/settings', (req, res) => {
    const id = String(req.params.id);
    if (!db.project(id) || !isAdmin(req, id)) return void fail(res, 401, "This project's maintainer login is required");
    const b = req.body ?? {};
    if (!('fees' in b) && !('prGate' in b)) return void fail(res, 400, 'Send fees and/or prGate');
    if ('fees' in b && b.fees !== null) {
      const fees = { New: Number(b.fees?.New), Trusted: Number(b.fees?.Trusted), Proven: Number(b.fees?.Proven) };
      try { policyWithFees(fees); } catch (e) { return void fail(res, 400, (e as Error).message); }
      db.setProjectFees(id, fees);
    } else if ('fees' in b) db.setProjectFees(id, null); // back to the defaults
    if ('prGate' in b) db.setProjectGate(id, b.prGate === true);
    res.json({ fees: feesOf(policyFor(id)), prGate: !!db.project(id)!.pr_gate });
  });

  // The web pages (plain HTML/CSS/JS in ./web): landing, the maintainer app, and the owner's ID proof page.
  const page = (file: string) => async (_req: Request, res: Response) =>
    void res.type('html').send(await readFile(new URL(`./web/${file}`, import.meta.url), 'utf8'));
  app.get('/', page('landing.html'));
  app.get(['/app', '/dashboard'], page('app.html'));
  app.get('/verify-owner', page('owner.html'));
  app.use(express.static(fileURLToPath(new URL('./web/', import.meta.url)), { index: false }));

  return { app, expireOld };
}
