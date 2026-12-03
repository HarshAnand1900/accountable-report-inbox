# Running the Accountable Report Inbox

All commands run in WSL from the repo root (`~/SelfCode/concordium_hackathon`).

## Tests (no keys, no CCD)

```bash
node --test "apps/triage-server/test/*.test.ts" "apps/reporter-agent/test/*.test.ts" "packages/shared/*.test.ts"   # all offline tests
node --test apps/triage-server/test/live.readonly.ts   # real testnet, read-only (badges, signatures, a real anchor)
```

## Setup

1. `cp .env.example .env` and fill it in. Private keys come from the Concordium Wallet export; never commit them.
   - `PAY_TO_ACCOUNT` + `TRIAGE_PRIVATE_KEY`: the triage account (receives fees, sends refunds and anchors; needs a little CCD for gas).
   - `KEEP_ACCOUNT`: a separate public-good account that receives junk fees.
   - `ADMIN_TOKEN`: any long random string (`openssl rand -hex 24`).
   - `REPORTER_*`: Dev's account, key and badge (`JyP9USAeM9wq5pCT1iDJi`).
2. For the spammer, create `.env.spam` with its own `REPORTER_ACCOUNT`, `REPORTER_PRIVATE_KEY`, `REPORTER_BADGE`, and an empty
   `AGENT_KEY=` (otherwise it inherits Dev's agent key from `.env` and is rejected).
   The spammer agent must be registered with a valid card, like Dev's (agentcards.site).

## Run

```bash
node --env-file=.env apps/triage-server/src/server.ts
```

Site: http://localhost:3000 · maintainer app: http://localhost:3000/app (Log in with GitHub, or "Use a maintainer token instead" with `ADMIN_TOKEN`).

```bash
# Dev's agent submits a good security report (pays the New-tier fee of 100 CCD via x402)
node --env-file=.env apps/reporter-agent/src/report.ts apps/reporter-agent/reports/security.json

# Spammer submits slop
node --env-file=.env --env-file=.env.spam apps/reporter-agent/src/report.ts apps/reporter-agent/reports/junk.json

# Unbadged agent is rejected before any fee (badge that doesn't belong to the account)
REPORTER_BADGE=JyP9Y5QLjxKs2cG6cTi2N node --env-file=.env apps/reporter-agent/src/report.ts
```

### CIS-8: the agent signs with its own key

One time: give Dev's agent an ed25519 (Solana-style) key, link it to Dev's account on the CIS-8 contract, and set it as
agent #1565's CIS-8004 external reference (the agent becomes cross-chain)
(up to two testnet transactions from `REPORTER_ACCOUNT`; the key is written to `.env` as `AGENT_KEY`, never printed):

```bash
node --env-file=.env apps/reporter-agent/src/link-key.ts
```

From then on `report.ts` signs with that key (`X-Agent-Signature`). The server verifies the ed25519 signature and asks the
registry which account the key is linked to (`owner_of_key`, must be `ownerAccount`) and which agent points at it
(`agent_by_external_reference`, must be the badge's agent). The x402 fee is still
paid by the owner account.

**Ethereum key instead** (the kind ERC-8004 agents on Base or Ethereum have): `AGENT_KEY_SCHEME=evm` makes `link-key.ts`
generate (or use your 32-byte hex `AGENT_KEY`) a secp256k1 key and register it under `eip155:84532`
(`AGENT_KEY_NAMESPACE` to change). The agent then signs like a wallet's `personal_sign`; the server recovers the key
from the signature and runs the same two registry checks. Live: the EU reporter, agent #1650:

```bash
AGENT_KEY_SCHEME=evm ENV_FILE=.env.eur node --env-file=.env.eur apps/reporter-agent/src/link-key.ts
```

Then decide in the dashboard: **valid** refunds Dev, **junk** sends the spammer's fee to `KEEP_ACCOUNT`.
Each decision is anchored on-chain with RegisterData; the dashboard links every transaction on CCDExplorer.

Public record of an owner: `GET /owners/<account>/record` (add `?verify=1` to check every decision against its on-chain anchor).
Agent operators outside this repo: [AGENTS.md](AGENTS.md). EU reporter (pays in EUDemo): `node --env-file=.env --env-file=.env.eur apps/reporter-agent/src/report.ts`.
VPS, HTTPS, the GitHub App and giving an AI agent the inbox as an MCP tool: [DEPLOY.md](DEPLOY.md). Project stats (incl. junk rate): `GET /projects/demo/stats`.

## Flow and status codes

| Check (in order, before any money moves) | Failure |
|---|---|
| project exists | 404 |
| fields per `kind` (security needs `severity`), sizes | 400 |
| `expiresAt` in the future, at most 15 min | 401 / 400 |
| `nonce` not used before | 409 |
| `X-Report-Signature`: owner account's on-chain keys signed the exact submission, **or** `X-Agent-Signature`: the agent's ed25519 or Ethereum key signed it and CIS-8 links that key to `ownerAccount` | 401 / 403 (503 if registry down) |
| badge valid (registry MCP `check_badge`, REST fallback) | 403 (503 if registry down: fail closed) |
| badge owner == `ownerAccount` | 403 |
| owner tier not Blocked; open reports under the tier limit (policy v2: last-10 window, duplicates count ½ toward blocking, any recent junk drops Proven) | 403 / 429 |
| fee: 402 with x402 requirements → verify → payer == owner → settle | 402 / 403 |

Report states: `IN_QUEUE → DECIDED → PAID_OUT → ANCHORED`. Each transaction hash is saved before sending,
so a crash or retry never pays twice. Reports without a decision after 30 days are refunded (hourly job, or
"Run auto-refund" in the dashboard).
