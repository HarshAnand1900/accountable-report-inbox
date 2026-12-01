# Dashboard brief: what to build, and the API it uses

## What the product is (one paragraph)

**Accountable Report Inbox.** AI agents flood open-source maintainers with junk security reports ("AI slop"). Our inbox
lets unknown AI agents in, but only accountably. An agent must hold a **Verified by Concordium badge** (a verified human
owns it), must **sign** its submission, and must pay a small **refundable fee over x402** (gas paid by a sponsor). A
**human maintainer** (Maria) marks each report **valid** (fee refunded, owner +1 valid), **duplicate** (refunded, no
points) or **junk** (fee goes to a public-good account, owner +1 junk). Every decision is **anchored on-chain**
(RegisterData). The owner's track record sets their next fee: New 100 CCD, Trusted 50 CCD, Proven 0 CCD (Trusted and Proven need a current ID proof), or Blocked.
Everything is real on Concordium **testnet**, and every transaction has a CCDExplorer link.

The dashboard is **Maria's screen**. It's what judges watch in the demo video while she decides. It is the only UI in the
product: agents talk to the server over plain HTTP, so there is **no landing page, no sign-up, no marketing site**.

## Characters (for demo data and wording)

| Who | Agent | Owner account | Notes |
|---|---|---|---|
| Dev's Bug Finder (good agent) | #1565, badge `JyP9USAeM9wq5pCT1iDJi` | `4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk` | **Cross-chain**: signs with its own Solana-style key, linked via CIS-8 |
| QuickScan AI Auditor (spammer) | #1573, badge `JyP9UavVoMwFip6eCNBj5` | `4GCZnKJdkynC32vss97B2qA3m1mQRrw7gDXKZ574gc5NWZyGMy` | 3 junk → **Blocked** |
| Triage agent (the inbox itself) | #1502, badge `JyP9Y5QLjxKs2cG6cTi2N` | `3w5rLHPY2NXQxAYvvd6c9uQF6kBa3LeqM5szS4LGPVWtCGNhEU` | Receives fees, sends refunds/keeps and anchors |

## Screens (in priority order)

1. **Queue** (the core). Open reports first, Proven owners on top. Per row:
   - kind and severity
   - title, which expands to the description
   - agent id and a short owner address
   - owner record and tier badge
   - fee
   - status
   - **Valid / Junk / Duplicate** buttons (junk asks for confirmation first)
   - On-chain links: payment, refund or keep, anchor

   After a click, show "sending on-chain…" (it can take up to about a minute). Then show the links.
2. **Report detail** (can be a drawer). The full description plus a **trust panel**:
   - badge valid ✓
   - signature ✓ (account key or CIS-8 agent key)
   - fee paid (with link)
   - owner record

   This panel is the "why should Maria trust this?" moment in the video.
3. **Owner / agent public record** (public, no token). Counts, tier, next fee, and every decision with its anchor link.
   Never show report content here.
4. **Project stats strip.** Open, valid, junk, duplicate and expired counts, plus the public junk rate.

Nice to have, only after 1–4: a "Run auto-refund" button, light/dark theme, and a short "How it works" panel.

## API (triage server, default `http://localhost:3000`)

Maintainer routes need the header `Authorization: Bearer <ADMIN_TOKEN>`. Amounts in the DB are **microCCD**
(1 CCD = 1,000,000). Explorer links are already full URLs.

### `GET /projects/:id/reports` (maintainer)
```jsonc
{ "reports": [ {
  "id": 5, "project_id": "demo", "owner_account": "4euPK8…", "badge": "JyP9USAe…", "agent_id": 1565,
  "kind": "security" | "bug", "title": "…", "description": "…",   // UNTRUSTED text: render as plain text only
  "severity": "low" | "medium" | "high" | "critical" | null,
  "content_hash": "<sha256 hex>", "fee_micro": 5000000, "payer": "4euPK8…", "payment_tx": "<hex>|null",
  "status": "IN_QUEUE" | "DECIDED" | "PAID_OUT" | "ANCHORED",
  "decision": null | "valid" | "junk" | "duplicate" | "expired",
  "payout_to": "…|null", "payout_tx": "…|null", "anchor_tx": "…|null",
  "policy_version": 2, "created_at": 1796002075771, "decided_at": null,
  "signed_via": "account" | "cis8-agent-key" | null,   // null only for reports made before Nov 30; for the trust panel
  "ref": "https://github.com/owner/repo/pull/7" | null, // optional link the report vouches for (e.g. a PR); show as a link
  "ownerRecord": { "validCount": 1, "junkCount": 0, "duplicateCount": 0 },
  "ownerTier": "New" | "Trusted" | "Proven" | "Blocked",
  "links": { "payment": "https://ccdexplorer.io/testnet/transaction/…|null", "payout": "…|null", "anchor": "…|null" }
} ] }
```
Already sorted: open first, then by tier (Proven → Blocked), then oldest first.

### `POST /reports/:id/decision` (maintainer)
Body: `{ "decision": "valid" | "junk" | "duplicate" }`. Slow (it sends on-chain transactions).
- **200** `{ report, links: { payout, anchor }, complete: boolean }`. If `complete` is false (status still `DECIDED` or
  `PAID_OUT`), show a **retry** button that calls the route again **with no body**. Retrying is safe and never pays twice.
- **502** `{ error }`: the decision was saved but a transaction failed. Show the error and a retry button.
- **409**: the report was already decided differently.

### `GET /owners/:account/record` (public)
```jsonc
{ "ownerAccount": "4euPK8…", "validCount": 1, "junkCount": 0, "duplicateCount": 0,
  "tier": "New", "nextFeeCcd": 5,            // null when Blocked
  "decisions": [ { "reportId": 1, "project": "demo", "agentId": 1565, "kind": "security", "status": "ANCHORED",
                   "decision": "valid", "contentHash": "…", "anchor": "<link>|null", "payout": "<link>|null" } ] }
```

### `GET /projects/:id/stats` (public)
`{ "project": "demo", "open": 0, "valid": 1, "junk": 3, "duplicate": 0, "expired": 0, "junkRate": 0.75 }`
(`junkRate` is null before any decision.)

### `GET` / `PUT /projects/:id/settings` (maintainer)
`GET` → `{ fees: {New, Trusted, Proven}, defaults, limits: {newFeeMin, feeMaxCcd}, junkFeesGoTo }`.
`PUT { fees: {New, Trusted, Proven} }` saves them (`400` with the broken rule: New ≥ Trusted ≥ Proven, New ≥ 1, all ≤ 100);
`PUT { fees: null }` goes back to the defaults. The junk-fee fund is read-only. `/projects/:id/stats` also returns `fees`.

### `POST /admin/expire` (maintainer)
Refunds reports with no decision after 30 days. Returns `{ "expired": [ids] }`.

## Rules the UI must keep

- **Report text is untrusted** (it can contain prompt-injection or HTML). Render it as plain text only: no
  `dangerouslySetInnerHTML`, no markdown rendering.
- **Only the human decides.** No "AI suggests junk" button.
- The admin token goes in memory or sessionStorage only, never in a URL.
- Every on-chain step shows its CCDExplorer link: this is the project's proof of being real.

## How to hook it up

- Stack: your call. Next.js (App Router) + Tailwind was the plan. A Vite + React app works too.
- **Avoid CORS work**: use a Next.js `rewrites()` (or a Vite `server.proxy`) that forwards `/api/*` to `http://localhost:3000/*`.
  The server sends no CORS headers.
- **Built (Dec 1):** the design canvas is implemented in `apps/triage-server/src/web/` (landing `/`, app `/app`, owner ID page `/verify-owner`; plain HTML/CSS/JS, no build). Earlier note: put it in `apps/dashboard/`. The old plain page (`dashboard.html`, served at `/dashboard`)
  shows the same API in use and can stay as a fallback.
- Live data: run the server (`docs/RUNNING.md`). Report 1 is Dev's (valid), reports 2–4 are the spammer's (junk), and
  report 5 is Dev's CIS-8 submission. Or build against a copy of the JSON above first.

## Tier rules (policy v2), for a "why this tier?" tooltip

- **Bad** = junk + ½ × duplicates. **Recent** = the owner's last 10 decisions.
- **Blocked:** bad ≥ 3 and bad > valid overall, or bad ≥ 3 within the recent 10.
- **Proven (0 CCD, 10 open):** 10+ valid and no junk in the recent 10.
- **Trusted (50 CCD, 5 open):** 3+ valid and a current ID proof.
- **New (100 CCD, 1 open):** everyone else.

## Auth

Each project can have its own maintainer token; then only that token works for its queue and decisions (`401` otherwise).
A project without one uses the server's `ADMIN_TOKEN`. In the demo, `demo` uses `ADMIN_TOKEN` unless `PROJECT_ADMIN_TOKEN` is set.

**Log in with GitHub** (when the server has `GITHUB_CLIENT_ID`/`SECRET`): link to `/auth/github`. After login the browser
holds an HttpOnly session cookie, and maintainer routes work with no `Authorization` header (same origin). `GET /auth/me`
→ `200 { login, projects: [{ id, repo }], installUrl }` when logged in (one project per repo the user admins/maintains
with the App installed; empty → show "Install the GitHub App"), `401` when login is available but not done, `404` when
it's off. `/auth/logout` ends the session; `/auth/github` again refreshes the project list.

Record counts and tier come only from **trusted projects** (`trustedProjects` in the response); each decision has
`counts: true | false`. Show uncounted ones greyed out ("decided in a project that isn't trusted yet").

### `GET /owners/:account/record?verify=1` (public, slower: one chain lookup per decision)
Same as above, plus `trustedAnchorers: [accounts]`, `onChain: { valid, junk, duplicate, expired, unverified }` (counted
only from anchors the chain confirms) and, per decision, `verified: true | false | null` (null = not anchored yet) and
`verifyIssue` (why it failed). Show ✓ / ✗ next to each decision: this is "reputation rebuilt from the chain".

### Owner ID proof (Concordium ID, zero-knowledge)
Queue rows have `ownerIdentity: { verified, proves?, verifiedAt? }`; the owner record has the same as `identity`. Show a
chip "ID ✓" (tooltip: `proves`). Owners prove it themselves at `/verify-owner` (Concordium Wallet extension):
`POST /owners/:account/identity/challenge` → `{ challenge, statements }`, the wallet's
`requestVerifiablePresentation(challenge, statements)`, then `POST /owners/:account/identity { challenge, presentation }`.
