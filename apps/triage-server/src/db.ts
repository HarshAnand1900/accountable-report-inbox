// SQLite storage (Node's built-in node:sqlite, no extra dependency).
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';

export type Decision = 'valid' | 'junk' | 'duplicate' | 'expired';
// IN_QUEUE: waiting for the maintainer. DECIDED: decision saved, money not moved yet.
// PAID_OUT: refund or keep sent. ANCHORED: decision recorded on-chain (final).
export type Status = 'IN_QUEUE' | 'DECIDED' | 'PAID_OUT' | 'ANCHORED';

export interface ReportRow {
  id: number;
  project_id: string;
  owner_account: string;
  badge: string;
  agent_id: number;
  kind: string;
  title: string;
  description: string;
  severity: string | null;
  content_hash: string;
  fee_micro: number;    // 6-decimal units of `currency`
  currency: string;     // what the fee was paid in: 'CCD' or a token id (e.g. EUDemo); refunds go out in the same
  payer: string | null;
  payment_tx: string | null;
  status: Status;
  decision: Decision | null;
  payout_to: string | null;
  payout_tx: string | null;
  anchor_tx: string | null;
  policy_version: number;
  signed_via: 'account' | 'cis8-agent-key' | null; // null for reports from before this column existed
  ref: string | null;
  created_at: number;
  decided_at: number | null;
  decision_signer: string | null; // the maintainer account that signed the decision (null: unsigned)
  decision_sig: string | null;    // its Concordium signMessage signature, as JSON
  duplicate_of: number | null;    // duplicate decisions: the earlier report in the same project it repeats
  escrow: number;                 // 1: the fee goes into the escrow contract; only the maintainer's on-chain decide releases it
  escrow_tx: string | null;       // the deposit transaction into the escrow contract
  escrow_at: string | null;       // which escrow contract, "<index,subindex>" (null: from before v2, so the v1 contract)
  dispute_tx?: string | null;     // the owner's on-chain dispute of a Junk decision
  dispute_at?: number | null;
}

export interface OwnerRecord {
  validCount: number;
  junkCount: number;
  duplicateCount: number;
}

export function openDb(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL,
      keep_account TEXT            -- null: junk fees go to the default public-good account
    );
    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL, owner_account TEXT NOT NULL, badge TEXT NOT NULL, agent_id INTEGER NOT NULL,
      kind TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, severity TEXT,
      content_hash TEXT NOT NULL, fee_micro INTEGER NOT NULL, payer TEXT, payment_tx TEXT UNIQUE,
      status TEXT NOT NULL, decision TEXT, payout_to TEXT, payout_tx TEXT, anchor_tx TEXT,
      policy_version INTEGER NOT NULL, created_at INTEGER NOT NULL, decided_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS owners (
      account TEXT PRIMARY KEY,
      valid_count INTEGER NOT NULL DEFAULT 0, junk_count INTEGER NOT NULL DEFAULT 0, duplicate_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS used_payments (tx TEXT PRIMARY KEY);
    -- Owners who proved "18+, identity from a real identity provider" with a Concordium ID presentation (ZK).
    CREATE TABLE IF NOT EXISTS owner_identity (account TEXT PRIMARY KEY, issuer INTEGER NOT NULL, verified_at INTEGER NOT NULL);
    -- Verified Reporter credentials issued into owners' wallets (CIS-4). The newest per owner is the one shown.
    CREATE TABLE IF NOT EXISTS owner_credentials (account TEXT NOT NULL, holder_id TEXT NOT NULL, tx TEXT NOT NULL,
      issued_at INTEGER NOT NULL, valid_until INTEGER NOT NULL, valid_reports INTEGER NOT NULL, tier TEXT NOT NULL);
    -- Maintainers who proved a verified human (Concordium ID) for a project.
    CREATE TABLE IF NOT EXISTS project_identity (project_id TEXT PRIMARY KEY, account TEXT NOT NULL, login TEXT,
      issuer INTEGER NOT NULL, claim TEXT NOT NULL, verified_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS used_nonces (nonce TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  `);

  // Columns added after the first release: add them to existing databases, keeping the data.
  const addColumn = (table: string, column: string, type: string) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  addColumn('projects', 'admin_token_sha256', 'TEXT'); // each project's maintainer token (hashed)
  addColumn('reports', 'signed_via', 'TEXT');          // 'account' or 'cis8-agent-key'
  addColumn('reports', 'ref', 'TEXT');                 // optional link (e.g. a GitHub PR)
  addColumn('projects', 'github_repo', 'TEXT');        // "owner/repo" for projects created by the GitHub App
  addColumn('projects', 'fees', 'TEXT');
  addColumn('projects', 'currency', "TEXT NOT NULL DEFAULT 'CCD'"); // 'CCD' or 'EUR' (the server's euro token)
  addColumn('reports', 'currency', "TEXT NOT NULL DEFAULT 'CCD'");  // 'CCD' or the token id the fee was paid in
  addColumn('owner_identity', 'request_tx', 'TEXT'); // Verify & Access (V1): anchored request
  addColumn('owner_identity', 'audit_tx', 'TEXT');   // Verify & Access (V1): anchored audit record
  addColumn('owner_identity', 'person', 'TEXT'); // keyed hash of the ID document (issuer, type, number): one per person
  addColumn('projects', 'require_signed', 'INTEGER NOT NULL DEFAULT 0'); // 1: decisions must be signed by the maintainer ID account
  addColumn('reports', 'decision_signer', 'TEXT'); // maintainer account that signed the decision
  addColumn('reports', 'decision_sig', 'TEXT');    // its signature (JSON)
  addColumn('reports', 'duplicate_of', 'INTEGER'); // duplicate decisions: the earlier report it repeats
  addColumn('reports', 'escrow', 'INTEGER NOT NULL DEFAULT 0'); // 1: fee held by the escrow contract
  addColumn('reports', 'escrow_tx', 'TEXT');        // deposit into the escrow contract
  addColumn('reports', 'escrow_at', 'TEXT');        // which escrow contract (null: v1)
  addColumn('reports', 'dispute_tx', 'TEXT');       // the owner's RegisterData disputing a Junk decision
  addColumn('reports', 'dispute_at', 'INTEGER');
  addColumn('projects', 'require_id','INTEGER NOT NULL DEFAULT 0'); // 1: only owners with a person-linked ID proof may submit
  addColumn('owner_identity', 'claim', "TEXT NOT NULL DEFAULT 'age'"); // what the ID proof showed: 'age' | 'doc'               // JSON {New, Trusted, Proven} in CCD; null = default policy

  // A record follows the person: every account proven with the same ID document shares one record (and one ban).
  const samePerson = (account: string) => {
    const linked = (s.samePerson.all(account) as { account: string }[]).map((r) => r.account);
    return linked.includes(account) ? linked : [account];
  };
  const s = {
    project: db.prepare('SELECT * FROM projects WHERE id = ?'),
    addProject: db.prepare('INSERT OR IGNORE INTO projects (id, name, keep_account) VALUES (?, ?, ?)'),
    setProjectToken: db.prepare('UPDATE projects SET admin_token_sha256 = ? WHERE id = ?'),
    setProjectKeep: db.prepare('UPDATE projects SET keep_account = ? WHERE id = ?'),
    setProjectRepo: db.prepare('UPDATE projects SET github_repo = ? WHERE id = ?'),
    setProjectName: db.prepare('UPDATE projects SET name = ? WHERE id = ?'),
    allProjects: db.prepare('SELECT id, name, github_repo FROM projects ORDER BY id'),
    allOwners: db.prepare(`SELECT owner_account AS account, json_group_array(DISTINCT agent_id) AS agents, MAX(created_at) AS last,
      COUNT(*) AS reports FROM reports GROUP BY owner_account ORDER BY last DESC`),
    // Once an account is linked to a person, it stays linked to that person: a later proof without the document, or
    // with a second document, can't move a banned account to a clean record.
    setIdentity: db.prepare(`INSERT INTO owner_identity (account, issuer, verified_at, claim, request_tx, audit_tx, person) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account) DO UPDATE SET issuer = excluded.issuer, verified_at = excluded.verified_at, claim = excluded.claim,
      request_tx = excluded.request_tx, audit_tx = excluded.audit_tx, person = COALESCE(person, excluded.person)`),
    samePerson: db.prepare(`SELECT account FROM owner_identity WHERE person = (SELECT person FROM owner_identity WHERE account = ?)`),
    setProjectRequireId: db.prepare('UPDATE projects SET require_id = ? WHERE id = ?'),
    setProjectRequireSigned: db.prepare('UPDATE projects SET require_signed = ? WHERE id = ?'),
    getMeta: db.prepare('SELECT v FROM meta WHERE k = ?'),
    setMeta: db.prepare('INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)'),
    identity: db.prepare('SELECT issuer, verified_at, claim, request_tx, audit_tx, person FROM owner_identity WHERE account = ?'),
    addCredential: db.prepare('INSERT INTO owner_credentials (account, holder_id, tx, issued_at, valid_until, valid_reports, tier) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    credential: db.prepare('SELECT holder_id, tx, issued_at, valid_until, valid_reports, tier FROM owner_credentials WHERE account = ? ORDER BY issued_at DESC LIMIT 1'),
    credentialsToday: db.prepare('SELECT COUNT(*) AS n FROM owner_credentials WHERE account = ? AND issued_at > ?'),
    setProjectIdentity: db.prepare(`INSERT INTO project_identity (project_id, account, login, issuer, claim, verified_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id) DO UPDATE SET account = excluded.account, login = excluded.login, issuer = excluded.issuer,
        claim = excluded.claim, verified_at = excluded.verified_at`),
    projectIdentity: db.prepare('SELECT account, login, issuer, claim, verified_at FROM project_identity WHERE project_id = ?'),
    setProjectFees: db.prepare('UPDATE projects SET fees = ? WHERE id = ?'),
    setProjectCurrency: db.prepare('UPDATE projects SET currency = ?, fees = NULL WHERE id = ?'),
    // ?1 = JSON list of the project ids whose decisions count (null = all projects).
    recentDecisions: db.prepare(`SELECT decision FROM reports WHERE owner_account IN (SELECT value FROM json_each(?2)) AND decision IN ('valid', 'junk', 'duplicate')
      AND (?1 IS NULL OR project_id IN (SELECT value FROM json_each(?1))) ORDER BY decided_at DESC, id DESC LIMIT ?3`),
    owner: db.prepare(`SELECT COUNT(*) FILTER (WHERE decision = 'valid') AS v, COUNT(*) FILTER (WHERE decision = 'junk') AS j,
      COUNT(*) FILTER (WHERE decision = 'duplicate') AS d FROM reports
      WHERE owner_account IN (SELECT value FROM json_each(?2)) AND (?1 IS NULL OR project_id IN (SELECT value FROM json_each(?1)))`),
    bumpOwner: db.prepare(`INSERT INTO owners (account, valid_count, junk_count, duplicate_count) VALUES (?, ?, ?, ?)
      ON CONFLICT(account) DO UPDATE SET valid_count = valid_count + excluded.valid_count,
        junk_count = junk_count + excluded.junk_count, duplicate_count = duplicate_count + excluded.duplicate_count`),
    paymentUsed: db.prepare('SELECT 1 FROM used_payments WHERE tx = ?'),
    usePayment: db.prepare('INSERT INTO used_payments (tx) VALUES (?)'),
    nonceUsed: db.prepare('SELECT 1 FROM used_nonces WHERE nonce = ?'),
    useNonce: db.prepare('INSERT INTO used_nonces (nonce, expires_at) VALUES (?, ?)'),
    forgetNonces: db.prepare('DELETE FROM used_nonces WHERE expires_at < ?'),
    openCount: db.prepare("SELECT COUNT(*) AS n FROM reports WHERE owner_account IN (SELECT value FROM json_each(?)) AND project_id = ? AND status = 'IN_QUEUE'"),
    insertReport: db.prepare(`INSERT INTO reports (project_id, owner_account, badge, agent_id, kind, title, description, severity,
      content_hash, fee_micro, currency, payer, payment_tx, status, policy_version, created_at, signed_via, ref)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'IN_QUEUE', ?, ?, ?, ?)`),
    report: db.prepare('SELECT * FROM reports WHERE id = ?'),
    projectReports: db.prepare('SELECT * FROM reports WHERE project_id = ? ORDER BY created_at'),
    ownerReports: db.prepare('SELECT * FROM reports WHERE owner_account = ? ORDER BY created_at'),
    expired: db.prepare("SELECT id FROM reports WHERE status = 'IN_QUEUE' AND created_at < ?"),
    unfinished: db.prepare("SELECT id FROM reports WHERE status IN ('DECIDED', 'PAID_OUT')"),
    decide: db.prepare("UPDATE reports SET status = 'DECIDED', decision = ?, payout_to = ?, decided_at = ?, decision_signer = ?, decision_sig = ?, duplicate_of = ? WHERE id = ? AND status = 'IN_QUEUE'"),
    setPayoutTx: db.prepare('UPDATE reports SET payout_tx = ? WHERE id = ?'),
    setEscrow: db.prepare('UPDATE reports SET escrow = 1, escrow_at = ? WHERE id = ?'),
    setEscrowOff: db.prepare('UPDATE reports SET escrow = 0 WHERE id = ?'),
    setEscrowTx: db.prepare('UPDATE reports SET escrow_tx = ? WHERE id = ?'),
    openEscrow: db.prepare("SELECT id FROM reports WHERE escrow = 1 AND status = 'IN_QUEUE'"),
    setStatus: db.prepare('UPDATE reports SET status = ? WHERE id = ?'),
    setAnchorTx: db.prepare('UPDATE reports SET anchor_tx = ? WHERE id = ?'),
    setDispute: db.prepare('UPDATE reports SET dispute_tx = ?, dispute_at = ? WHERE id = ? AND dispute_tx IS NULL'),
  };

  const tx = <T>(fn: () => T): T => {
    db.exec('BEGIN');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };

  return {
    close: () => db.close(),
    addProject: (id: string, name: string, keepAccount: string | null = null) => s.addProject.run(id, name, keepAccount),
    setProjectToken: (id: string, tokenSha256: string) => s.setProjectToken.run(tokenSha256, id),
    // Only server setup calls this (the judges' demo); no route can change where a project's junk fees go.
    setProjectKeep: (id: string, account: string) => s.setProjectKeep.run(account, id),
    // One project per GitHub repo, made on first sight, keyed by GitHub's permanent repo id (names can be renamed and
    // then claimed by someone else). The name is kept up to date for display.
    repoProject(repoId: number, fullName: string): string {
      const id = `gh-${Number(repoId)}`;
      s.addProject.run(id, fullName, null);
      s.setProjectRepo.run(fullName, id);
      s.setProjectName.run(fullName, id);
      return id;
    },
    // shortcut: whole lists, no paging; page them once an inbox has thousands of owners or projects.
    allProjects: () => s.allProjects.all() as { id: string; name: string; github_repo: string | null }[],
    allOwners: () => (s.allOwners.all() as { account: string; agents: string; last: number; reports: number }[])
      .map((o) => ({ ...o, agents: JSON.parse(o.agents) as number[] })),
    addCredential: (c: { account: string; holderId: string; tx: string; issuedAt: number; validUntil: number; validReports: number; tier: string }) =>
      void s.addCredential.run(c.account, c.holderId, c.tx, c.issuedAt, c.validUntil, c.validReports, c.tier),
    ownerCredential: (account: string) =>
      (s.credential.get(account) as { holder_id: string; tx: string; issued_at: number; valid_until: number; valid_reports: number; tier: string } | undefined) ?? null,
    credentialsSince: (account: string, since: number) => (s.credentialsToday.get(account, since) as { n: number }).n,
    setProjectIdentity: (projectId: string, account: string, login: string | null, issuer: number, claim: string, at: number) =>
      void s.setProjectIdentity.run(projectId, account, login, issuer, claim, at),
    projectIdentity: (projectId: string) =>
      (s.projectIdentity.get(projectId) as { account: string; login: string | null; issuer: number; claim: string; verified_at: number } | undefined) ?? null,
    setOwnerIdentity: (account: string, issuer: number, at: number, claim: string, requestTx: string | null = null, auditTx: string | null = null, person: string | null = null) =>
      void s.setIdentity.run(account, issuer, at, claim, requestTx, auditTx, person),
    ownerIdentity: (account: string) =>
      (s.identity.get(account) as { issuer: number; verified_at: number; claim: string; request_tx: string | null; audit_tx: string | null; person: string | null } | undefined) ?? null,
    // Every account proven with the same ID document as this one (the account itself when none).
    samePerson,
    setProjectRequireId: (id: string, on: boolean) => void s.setProjectRequireId.run(on ? 1 : 0, id),
    setProjectRequireSigned: (id: string, on: boolean) => void s.setProjectRequireSigned.run(on ? 1 : 0, id),
    // The secret that keys document hashes, made once per database: without it, a leaked hash can't be matched to a document.
    personKey: () => {
      s.setMeta.run('person_key', randomBytes(32).toString('hex'));
      return (s.getMeta.get('person_key') as { v: string }).v;
    },
    setProjectFees: (id: string, fees: object | null) => s.setProjectFees.run(fees ? JSON.stringify(fees) : null, id),
    // Switching currency resets the fees to that currency's defaults (100 CCD is not 100 EUR).
    setProjectCurrency: (id: string, currency: 'CCD' | 'EUR') => s.setProjectCurrency.run(currency, id),
    project: (id: string) =>
      s.project.get(id) as { id: string; name: string; keep_account: string | null; admin_token_sha256: string | null; github_repo: string | null; fees: string | null; currency: 'CCD' | 'EUR'; require_id: number; require_signed: number } | undefined,
    // Reputation counts only decisions from `projects` (omitted = all). The inbox passes its trusted projects plus the
    // one being submitted to, so a self-run project can't farm a reputation that counts anywhere else.
    recentDecisions: (account: string, limit: number, projects?: string[]) =>
      (s.recentDecisions.all(projects ? JSON.stringify(projects) : null, JSON.stringify(samePerson(account)), limit) as { decision: string }[]).map((r) => r.decision),

    ownerRecord(account: string, projects?: string[]): OwnerRecord {
      const r = s.owner.get(projects ? JSON.stringify(projects) : null, JSON.stringify(samePerson(account))) as { v: number; j: number; d: number };
      return { validCount: r.v, junkCount: r.j, duplicateCount: r.d };
    },
    // Per project, so one slow maintainer can't lock an agent out of every other project. Per person, like the record.
    openReports: (account: string, projectId: string) => (s.openCount.get(JSON.stringify(samePerson(account)), projectId) as { n: number }).n,
    paymentUsed: (txHash: string) => !!s.paymentUsed.get(txHash),
    markPaymentUsed: (txHash: string) => void (s.paymentUsed.get(txHash) || s.usePayment.run(txHash)),
    nonceUsed: (nonce: string) => !!s.nonceUsed.get(nonce),

    // Store an accepted report. Marks the nonce and payment as used in the same database transaction,
    // so a crash can't leave one used without the other.
    acceptReport(r: Omit<ReportRow, 'id' | 'status' | 'decision' | 'payout_to' | 'payout_tx' | 'anchor_tx' | 'decided_at'>, nonce: string, nonceExpiresAt: number): number {
      return tx(() => {
        s.forgetNonces.run(Date.now());
        s.useNonce.run(nonce, nonceExpiresAt);
        if (r.payment_tx) s.usePayment.run(r.payment_tx);
        const res = s.insertReport.run(r.project_id, r.owner_account, r.badge, r.agent_id, r.kind, r.title, r.description,
          r.severity, r.content_hash, r.fee_micro, r.currency, r.payer, r.payment_tx, r.policy_version, r.created_at, r.signed_via, r.ref);
        return Number(res.lastInsertRowid);
      });
    },

    report: (id: number) => s.report.get(id) as ReportRow | undefined,
    projectReports: (projectId: string) => s.projectReports.all(projectId) as unknown as ReportRow[],
    ownerReports: (account: string) => s.ownerReports.all(account) as unknown as ReportRow[],
    expiredReportIds: (before: number) => (s.expired.all(before) as { id: number }[]).map((r) => r.id),
    unfinishedReportIds: () => (s.unfinished.all() as { id: number }[]).map((r) => r.id),

    // Save the maintainer's decision and update the owner's record, once. Returns false if it was already decided.
    decide(id: number, decision: Decision, payoutTo: string | null, ownerAccount: string, at = Date.now(), signed?: { signer: string; sig: string | null }, duplicateOf: number | null = null): boolean {
      return tx(() => {
        const changed = s.decide.run(decision, payoutTo, at, signed?.signer ?? null, signed?.sig ?? null, duplicateOf, id).changes > 0;
        if (changed && decision !== 'expired') {
          s.bumpOwner.run(ownerAccount, decision === 'valid' ? 1 : 0, decision === 'junk' ? 1 : 0, decision === 'duplicate' ? 1 : 0);
        }
        return changed;
      });
    },
    setPayoutTx: (id: number, txHash: string) => s.setPayoutTx.run(txHash, id),
    setEscrow: (id: number, at: string) => s.setEscrow.run(at, id),
    setEscrowOff: (id: number) => s.setEscrowOff.run(id),
    setEscrowTx: (id: number, txHash: string) => s.setEscrowTx.run(txHash, id),
    openEscrowIds: () => (s.openEscrow.all() as { id: number }[]).map((r) => r.id),
    setAnchorTx: (id: number, txHash: string) => s.setAnchorTx.run(txHash, id),
    setStatus: (id: number, status: Status) => s.setStatus.run(status, id),
    setDispute: (id: number, txHash: string, at: number) => s.setDispute.run(txHash, at, id).changes > 0, // once per report
  };
}

export type Db = ReturnType<typeof openDb>;
