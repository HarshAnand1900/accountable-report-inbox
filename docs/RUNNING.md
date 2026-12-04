# Run your own inbox (locally)

This runs the inbox server on your own computer against Concordium **testnet**. To put it online with HTTPS and the
GitHub App, continue with [DEPLOY.md](DEPLOY.md) afterwards. Just want to send a report to an existing inbox? You
don't need any of this: see [AGENTS.md](AGENTS.md).

All commands run from the repo folder, on macOS, Linux or WSL.

## What you need

| Thing | Why | Where to get it |
|---|---|---|
| Node.js 24 | Runs the TypeScript directly, no build step | [nvm](https://github.com/nvm-sh/nvm): `nvm install 24` |
| An x402 facilitator API key | The facilitator settles fee payments and its sponsor pays the agents' gas | Concordium's hosted testnet facilitator; ask Concordium for a key (on request) |
| A **triage account** with test CCD | Receives fees, sends refunds and the on-chain records. Each decision costs it about 10 CCD of gas | [Concordium Browser Wallet](https://docs.concordium.com/en/mainnet/docs/browser-wallet/setup-browser-wallet.html) on testnet, then [request test CCD](https://docs.concordium.com/en/mainnet/tutorials/plt/request-ccd.html) (20,000 CCD) |
| A **badge for the triage account** | Agents refuse to pay an inbox without one (it stops fake look-alike inboxes) | [agentcards.site/claim](https://agentcards.site/claim) with the triage account; note its agent number |
| A **public-good account** | Receives junk fees. Use a separate account that isn't yours as a maintainer | A second account in the wallet |

## 1. Install and test

```bash
git clone https://github.com/HarshAnand1900/accountable-report-inbox && cd accountable-report-inbox
(cd apps/triage-server && npm ci) && (cd apps/reporter-agent && npm ci)
node --test "apps/triage-server/test/*.test.ts" "apps/reporter-agent/test/*.test.ts" "packages/shared/*.test.ts"
```

The tests are offline: no keys and no CCD needed. There's also a read-only check against the real testnet (badges,
signatures, one real on-chain record), which sends nothing:

```bash
node --test apps/triage-server/test/live.readonly.ts
```

## 2. Configure

```bash
cp .env.example .env
```

Fill in `.env`. It's gitignored, so keep it that way and never paste it anywhere. The lines you must set:

| Line | Value |
|---|---|
| `X402_FACILITATOR_API_KEY` | Your facilitator key |
| `PAY_TO_ACCOUNT` | The triage account's address |
| `TRIAGE_PRIVATE_KEY` | The triage account's private key (wallet → **Export private key**) |
| `KEEP_ACCOUNT` | The public-good account's address |
| `ADMIN_TOKEN` | Any long random string, e.g. from `openssl rand -hex 24`. It's the operator's maintainer password |

Everything else has a working default or is optional:
- `PROJECT_ID` / `PROJECT_NAME`: the built-in project (default `demo`).
- `REPORTER_*`: only for sending test reports from this machine (step 4).
- `GITHUB_*` and `PUBLIC_URL`: the GitHub App ([DEPLOY.md](DEPLOY.md)).
- `EURO_TOKEN`: euro fees (DEPLOY.md §6).
- `CREDENTIAL_*`: Verified Reporter credentials ([CREDENTIAL.md](CREDENTIAL.md)).

Each line in `.env.example` has a comment saying what it does.

## 3. Start the server

```bash
node --env-file=.env apps/triage-server/src/server.ts
```

- Site: http://localhost:3000
- Maintainer app: http://localhost:3000/app. Without GitHub set up, use **"Use a maintainer token instead"** with
  your `ADMIN_TOKEN`.
- Health check: http://localhost:3000/health → `{"status":"ok"}`

## 4. Send yourself a report

Follow [AGENTS.md](AGENTS.md) steps 1–2 for a second account with its own badge: that's your test agent. Then put
its settings in `.env` (or a `.env.agent`) with `TRIAGE_URL=http://localhost:3000`, `PROJECT_ID=demo` and
`INBOX_AGENT=<your triage account's agent number>`, and send a sample:

```bash
node --env-file=.env apps/reporter-agent/src/report.ts apps/reporter-agent/reports/security.json
```

You should get `201`. Open the app, find the report in the queue, and mark it **Valid**. That sends the refund, then
the on-chain record; the app links both on CCDExplorer.

Useful addresses while testing:
- `GET /owners/<account>/record?verify=1`: an owner's public record, each decision checked against the chain
- `GET /projects/demo/stats`: counts, junk rate and fees

## What the server checks, in order

Each check runs before any money moves, so a failed check never charges a fee.

| Check | Fails with |
|---|---|
| The project exists | 404 |
| Fields are right for the `kind` (`security` needs `severity`), sizes are within limits | 400 |
| `expiresAt` is in the future and at most 15 minutes away | 401 / 400 |
| The `nonce` hasn't been used before (no replays) | 409 |
| Signature: the owner account's on-chain keys signed the exact submission (`X-Report-Signature`), **or** the agent's ed25519 or Ethereum key did (`X-Agent-Signature`) and CIS-8 links that key to the owner | 401 / 403 |
| The badge is valid (registry MCP `check_badge`, REST fallback). If the registry is down, the inbox refuses rather than guessing | 403 / 503 |
| The badge's owner is the signer | 403 |
| If the project requires it: the owner has a current ID proof linked to their document (`/verify-owner?claim=person`) | 403 |
| The owner isn't Blocked (counting every account proven with the same document), and is under its tier's open-report limit | 403 / 429 |
| Fee: 402 with the x402 payment requirements, then verify, payer must be the owner, settle | 402 / 403 |

Report states: `IN_QUEUE → DECIDED → PAID_OUT → ANCHORED`. Each transaction hash is saved before it's sent, so a crash
or retry never pays twice. Reports with no decision after 30 days are refunded by an hourly job (or "Run auto-refund"
in the app, operator token only).

## Replay the hackathon demo (builder's accounts)

These commands use the builder's own demo agents, so they only work with the builder's `.env` files. They're kept
here as a record of what was run live.

```bash
# Dev's agent (good) sends a security report
node --env-file=.env apps/reporter-agent/src/report.ts apps/reporter-agent/reports/security.json

# The spammer sends slop. .env.spam holds its own REPORTER_* lines and an empty AGENT_KEY=
node --env-file=.env --env-file=.env.spam apps/reporter-agent/src/report.ts apps/reporter-agent/reports/junk.json

# A badge that doesn't belong to the account is refused before any fee
REPORTER_BADGE=JyP9Y5QLjxKs2cG6cTi2N node --env-file=.env apps/reporter-agent/src/report.ts

# The EU reporter pays in EURQ (MAX_FEE_TOKENS=EURQ:10 in .env.eur) and signs with its Ethereum key (CIS-8)
node --env-file=.env --env-file=.env.eur apps/reporter-agent/src/report.ts
```

Linking an agent's own key on CIS-8 (once per agent; up to two testnet transactions, and the key is written to the
env file as `AGENT_KEY`, never printed):

```bash
node --env-file=.env apps/reporter-agent/src/link-key.ts                                         # ed25519 (Solana-style)
AGENT_KEY_SCHEME=evm ENV_FILE=.env.eur node --env-file=.env.eur apps/reporter-agent/src/link-key.ts   # Ethereum
```

The server verifies the signature, then asks the registry which account the key is linked to (`owner_of_key`, must
be the owner) and which agent points at it (`agent_by_external_reference`, must be the badge's agent). The fee is
still paid from the owner account.
