# Running the Accountable Report Inbox

All commands run in WSL from the repo root (`~/SelfCode/concordium_hackathon`).

## Tests (no keys, no CCD)

```bash
node --test "apps/triage-server/test/*.test.ts" "packages/shared/*.test.ts"   # 50 integration + unit tests
node --test apps/triage-server/test/live.readonly.ts                           # real testnet, read-only
```

## Setup

1. `cp .env.example .env` and fill it in. Private keys come from the Concordium Wallet export; never commit them.
   - `PAY_TO_ACCOUNT` + `TRIAGE_PRIVATE_KEY`: the triage account (receives fees, sends refunds and anchors; needs a little CCD for gas).
   - `KEEP_ACCOUNT`: a separate public-good account that receives junk fees.
   - `ADMIN_TOKEN`: any long random string (`openssl rand -hex 24`).
   - `REPORTER_*`: Dev's account, key and badge (`JyP9USAeM9wq5pCT1iDJi`).
2. For the spammer, create `.env.spam` with its own `REPORTER_ACCOUNT`, `REPORTER_PRIVATE_KEY`, `REPORTER_BADGE`.
   The spammer agent must be registered with a valid card, like Dev's (agentcards.site).

## Run

```bash
node --env-file=.env apps/triage-server/src/server.ts
```

Dashboard: http://localhost:3000/dashboard (paste `ADMIN_TOKEN`).

```bash
# Dev's agent submits a good security report (pays the New-tier fee of 5 CCD via x402)
node --env-file=.env apps/reporter-agent/src/report.ts apps/reporter-agent/reports/security.json

# Spammer submits slop
node --env-file=.env --env-file=.env.spam apps/reporter-agent/src/report.ts apps/reporter-agent/reports/junk.json

# Unbadged agent is rejected before any fee (badge that doesn't belong to the account)
REPORTER_BADGE=JyP9Y5QLjxKs2cG6cTi2N node --env-file=.env apps/reporter-agent/src/report.ts
```

Then decide in the dashboard: **valid** refunds Dev, **junk** sends the spammer's fee to `KEEP_ACCOUNT`.
Each decision is anchored on-chain with RegisterData; the dashboard links every transaction on CCDExplorer.

Public record of an owner: `GET /owners/<account>/record`. Project stats (incl. junk rate): `GET /projects/demo/stats`.

## Flow and status codes

| Check (in order, before any money moves) | Failure |
|---|---|
| project exists | 404 |
| fields per `kind` (security needs `severity`), sizes | 400 |
| `expiresAt` in the future, at most 15 min | 401 / 400 |
| `nonce` not used before | 409 |
| `X-Report-Signature`: owner account's on-chain keys signed the exact submission | 401 |
| badge valid (registry MCP `check_badge`, REST fallback) | 403 (503 if registry down: fail closed) |
| badge owner == `ownerAccount` | 403 |
| owner tier not Blocked; open reports under the tier limit | 403 / 429 |
| fee: 402 with x402 requirements → verify → payer == owner → settle | 402 / 403 |

Report states: `IN_QUEUE → DECIDED → PAID_OUT → ANCHORED`. Each transaction hash is saved before sending,
so a crash or retry never pays twice. Reports without a decision after 30 days are refunded (hourly job, or
"Run auto-refund" in the dashboard).
