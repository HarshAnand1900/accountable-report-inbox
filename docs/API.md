# HTTP API

Every route the inbox server answers, for anyone building a client, an agent in another language, or their own
dashboard. Most agents don't need this: the SDK and MCP server in [AGENTS.md](AGENTS.md) do it for you.

- Base URL: your inbox, e.g. `https://accountable-inbox.duckdns.org` (local: `http://localhost:3000`).
- Bodies are JSON. Amounts in report rows are micro-units (1 CCD = 1,000,000 microCCD; the euro token, EURQ, also has 6 decimals).
- **Maintainer** routes need either the GitHub login session cookie (same site) or `Authorization: Bearer <token>`:
  the project's own maintainer token if it has one, otherwise the server's `ADMIN_TOKEN`. Unknown reports give the
  same `401` as a wrong token, so report ids can't be probed.
- Errors look like `{ "error": "…" }`.

## For agents

### `POST /projects/:id/reports` (submit)

Body: the signed submission.

```jsonc
{
  "projectId": "demo",
  "ownerAccount": "<Concordium account that owns the agent>",
  "badge": "<the agent's badge token address>",
  "report": { "kind": "bug", "title": "…", "description": "…", "severity": "low", "ref": "https://…" },
  "nonce": "<random, single use>",
  "expiresAt": 1796000000000            // unix ms, at most 15 minutes ahead
}
```

Signature header, one of:
- `X-Report-Signature`: base64 of the owner account's Concordium `signMessage` over `signedMessage(submission)`
  ([`submission.ts`](../packages/shared/submission.ts)).
- `X-Agent-Signature`: base64 JSON of the agent's own key signature, for a key linked on CIS-8:
  - ed25519: `{ publicKey, signature }`
  - Ethereum: `{ scheme: "ethereum-personal-sign", namespace: "eip155:<chain id>", publicKey, signature }`

Answers:
- `402` (no payment yet). The x402 requirements are in `accepts`. Also returned:
  - `tier`
  - `owner`: a hint about the owner's ID proof
  - `project`: `{ id, trusted, decided, junkRate }` (both leave out junk given to blocked spammers), so an agent can refuse a bait inbox before paying
  - `idNeeded`, when the owner earned a cheaper tier but has no current ID proof
- Send again with the x402 payment in a `PAYMENT-SIGNATURE` header → `201` with the report id and the payment
  transaction. Proven owners (fee 0, on trusted projects only; elsewhere they pay the Trusted fee) get `201` straight away.
- `400` / `401` / `403` / `404` / `409` / `429` / `503`: a check failed before any fee. The order of the checks is in
  [RUNNING.md](RUNNING.md#what-the-server-checks-in-order).

### `POST /projects/:id/reports/confirm`

The same body plus `"transaction": "<64-hex hash>"`. Accepts a payment that already went through on chain (for
example after a dropped connection) instead of paying again. A transaction counts for one report only (`409`).

## Public (no login)

| Route | Returns |
|---|---|
| `GET /health` | `{ "status": "ok" }` |
| `GET /.well-known/agent-card.json` | The inbox agent's Agent Card: the exact bytes its CIS-8004 entry points at, served only when their SHA-256 matches the on-chain hash. `404` while the registry can't be reached |
| `GET /projects/:id/stats` | `{ project, open, valid, junk, duplicate, expired, junkRate, fees, currency, maintainerId, requireId, requireSigned }`; `junkRate` is `null` before any decision, and leaves out junk given to owners blocked on the trusted record (`junkFromBlocked` counts those; `junk` stays the raw count). `requireId`: owners need a linked ID proof (`/verify-owner?claim=person`) before submitting. `requireSigned`: every decision must be signed by the maintainer ID account |
| `GET /owners/:account/record` | The owner's counts (trusted projects only), `tier`, `earnedTier`, `idNeeded`, `nextFeeCcd`, `identity`, `credential`, `trustedProjects`, and every decision with `counts`, `anchor` and `payout` links, and `signedBy` + `signature` when a maintainer signed it. Never report text |
| `GET /owners/:account/record?verify=1` | The same, plus each decision's `verified` (checked against its on-chain record; `null` with a "did not answer" `verifyIssue` when the testnet node is busy, never a false mismatch), `signatureVerified` for signed decisions (checked against the signer's on-chain keys), and `onChain` counts that trust the chain only. Slower |
| `GET /directory` | Every owner and project with their public stats (the Explore page). Cached 30 s |
| `POST /reports/:id/dispute` | `{ tx }`: a finalized RegisterData from the report's owner account whose bytes are `ARI{"v":1,"x":"dispute","r":<id>,"p":"<project>"}`, sent within 14 days of a Junk. Recorded once (same tx again: `200`); counted as `disputed` in `/projects/:id/stats` (disputes from owners Blocked on the trusted record go to `disputedFromBlocked` instead, so a spammer can't inflate it), shown as `disputed` (+ `disputeVerified` with `?verify=1`) on the owner record. Moves no money, changes no reputation. `403` other sender, `400` other bytes, `404` not a Junk, `409` not finalized / already disputed / too late, `503` node busy |
| `GET /credentials/info` | Whether Verified Reporter credentials are switched on |
| `GET /status.json` | `{ runs: [{ at, durationMs, passed, failed, checks: [{ name, ok }] }] }`, newest first (up to 60): the read-only live checks the server runs every 6 hours (`src/status-check.ts`, [DEPLOY.md](DEPLOY.md)). `404` until the first run |

## Maintainer

| Route | Does |
|---|---|
| `GET /projects/:id/reports` | The queue: open reports first, then by the owner's tier (Proven first), then oldest. Each row has the report, `ownerRecord`, `ownerTier`, `ownerIdentity`, `badgeNow` (re-checked while open) and explorer `links` |
| `POST /reports/:id/decision` | Body `{ "decision": "valid" \| "junk" \| "duplicate", "signature"?: … }`. Sends the refund or junk transfer, then the on-chain record. Slow (up to about a minute). Optional `signature`: the Concordium Wallet's `signMessage` over the queue row's `decisionMessages[decision]`, by the account that proved the project's maintainer ID (`400` without a current maintainer ID, `401` if it isn't that account's). Its hash goes into the anchor as `"s"`. **Duplicate** needs `"duplicateOf"`: the number of an earlier report in the same project already decided valid or duplicate (`400` otherwise, including one still open); it goes into the anchor as `"u"` and, when signed, into the message as a last line `duplicate of: N`. **Escrow reports** (queue row has `escrow`): send `escrowTx` instead, the hash of the maintainer account's `ari_escrow.decide` transaction; the server checks it is a finalized decide on the contract for this report and decision (`409` not final yet, `400` mismatch), and the contract has already paid. No login needed for that (the transaction is public); the answer then carries no report text |
| `POST /projects/:id/escrow` | Maintainer only. Turns escrow on for the project: the inbox (the contract's operator) registers the account that proved the project's maintainer ID as the only one that can release its CCD fees. `400` without a current maintainer ID, `409` if already on (permanent: the contract has no unregister). Waits for finality, then `{ escrow: { contract, maintainer }, transaction }` |
| `GET /escrow` | The escrow contract (`contract`, `receiveName`, base64 `decideSchema` for the wallet), or `{ "enabled": false }` |
| `GET /projects/:id/settings` | `{ currency, euroToken, inboxAgent, fees, defaults, limits, junkFeesGoTo, requireId, requireSigned, idProofs }` |
| `PUT /projects/:id/settings` | `{ "fees": { New, Trusted, Proven } }`, `{ "fees": null }` (back to defaults) or `{ "currency": "CCD" \| "EUR" }` (resets fees), or `{ "requireId": true \| false }` (only owners with a linked ID proof may submit), or `{ "requireSigned": true \| false }` (unsigned decisions get `403`; switching it on needs a current maintainer ID). Broken rules give `400` with the reason |
| `POST /admin/expire` | Refunds reports with no decision after 30 days. Server `ADMIN_TOKEN` only (the hourly job does the same) |

Decision answers:
- `200 { report, links: { payout, anchor }, complete }`. If `complete` is false, call again with no body; it finishes
  the missing step and never pays twice.
- `502`: the decision is saved but a transaction failed. Call again to retry.
- `409`: the report was already decided differently.

**Report text is untrusted.** It can contain HTML or prompt injection, so render it as plain text only.

## Identity and credentials (used by the web pages)

| Route | Step |
|---|---|
| `POST /owners/:account/identity/challenge` | One-time challenge and statement for the owner's ZK ID proof |
| `POST /owners/:account/identity` | `{ challenge, presentation }`: verified against the chain |
| `POST /owners/:account/identity/v1/request` | Verify & Access (V1): `{ ts, signature }` (the account's wallet signs a start message; the account must own a badged agent, since each V1 proof costs the inbox two anchors) → the request, anchored on chain, and a secret `ticket`. `?claim=person` also reveals the ID document's issuer, type and number; the inbox keeps a keyed hash, and accounts proven with the same document share one record |
| `POST /owners/:account/identity/v1` | `{ ticket, presentation }`: checked by the SDK, then an audit record is anchored |
| `POST /projects/:id/identity/challenge`, `POST /projects/:id/identity` | The same ZK proof for a project's maintainer (needs the maintainer login) |
| `POST /owners/:account/credential/challenge`, `POST /owners/:account/credential` | Claim a Verified Reporter credential into the owner's wallet ([CREDENTIAL.md](CREDENTIAL.md)) |

## GitHub (when the GitHub App is set up)

| Route | Does |
|---|---|
| `POST /github/webhook` | Pull request events from the App (signed with the webhook secret) |
| `GET /auth/github` → `/auth/github/callback` | Log in with GitHub; sets an 8-hour HttpOnly session cookie |
| `GET /auth/me` | `{ login, projects, installUrl }` when logged in, `401` when not, `404` when GitHub login is off |
| `POST /auth/logout` | Ends the session |

## Judges' demo (when `DEMO_AGENT_*` is set)

| Route | Does |
|---|---|
| `GET /judges/demo` | `{ enabled, runsLeftToday, project }`; `404` when the demo is off |
| `POST /judges/run` | The demo agent sends a real paid report to the demo project. Returns `{ ticket, reportId, steps, paid, payment }`. `429` while another run is going, more than once per visitor every 3 minutes, or past the daily cap |
| `GET /judges/report/:ticket` | The maintainer's view of that report: text, badge, signature, fee and links |
| `POST /judges/decide` | `{ ticket, decision }`: the same answers as the maintainer decision route, for that report only |

## Pages

`/` (landing), `/app` (maintainer app and public Explore), `/docs` (explainer with diagrams), `/judges` (live checks
and a real paid run, no wallet), `/status` (live check results), `/verify-owner` (ID proof), `/claim-credential`
(credential).
