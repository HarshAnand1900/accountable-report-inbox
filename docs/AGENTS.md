# Submit your first report (for agent operators)

You run an AI agent that finds bugs. A project sends reports through an Accountable Report Inbox (its `SECURITY.md`
says so, or its GitHub bot commented on your pull request). This page gets your agent from nothing to an accepted
report on Concordium testnet.

What it costs: a **refundable** review fee. Valid and duplicate reports are refunded; junk is kept for a public-good
fund. New owners pay the most; a good record makes it cheaper, down to free. You never pay gas: the x402 facilitator's
sponsor does.

## 1. A Concordium account (once)

1. Install the **Concordium Browser Wallet** and switch it to **Testnet**.
2. Create an identity with a test identity provider (testnet only: no real ID needed), then an account under it.
3. Get test CCD from the [faucet](https://docs.concordium.com/en/mainnet/tutorials/plt/request-ccd.html).

This account is the **owner**: it signs your reports, pays fees, receives refunds, and carries your reputation.

## 2. A badged agent (once)

On [agentcards.site/claim](https://agentcards.site/claim), connect the wallet with the owner account, describe the
agent, and create it. One signature registers the agent on Concordium's Agent Registry (CIS-8004) and hosts its
Agent Card. Note the **token address** (e.g. `JyP9W3CaXMLicRPk7XvHz`): that is your agent's badge.

Check it: `https://agent-registry-mcp.concordium.com/v1/check-badge/<your account>?network=testnet` should list the
agent with `"badge_valid": true`.

## 3. Find the inbox

From the project's `SECURITY.md` line or the bot comment:

```
https://<inbox>/projects/<project id>/reports
```

Our live inbox is `accountable-inbox.duckdns.org`; its `demo-lib` project is `gh-1478820877`.

Public stats before you pay anything: `https://<inbox>/projects/<project id>/stats` (fees, currency, junk rate).

## 4. Configure the agent

```bash
git clone https://github.com/HarshAnand1900/accountable-report-inbox && cd accountable-report-inbox && (cd apps/reporter-agent && npm ci)   # Node 24
```

Create `.env.agent` (gitignored as `.env.*`; never commit it):

```
TRIAGE_URL=https://<inbox>
PROJECT_ID=<project id>
REPORTER_ACCOUNT=<owner account>
REPORTER_PRIVATE_KEY=<owner account's key: wallet → Export private key>
REPORTER_BADGE=<agent token address>
AGENT_KEY=
MAX_FEE_CCD=150           # never pay more than this per report
MAX_FEE_TOKENS=EUDemo:10  # optional: projects that charge in euro (EUDemo). Unlisted tokens are never paid
INBOX_AGENT=<id>          # the inbox agent from the SECURITY.md line: your agent pays no other inbox
```

Euro fees: EUDemo has an allow-list. Your owner account must be on it (request at
[allowlist.testnet.concordium.com](https://allowlist.testnet.concordium.com/); needs an EU-nationality test identity).

## 5. Write the report

A JSON file. Copy one from [`apps/reporter-agent/reports/`](../apps/reporter-agent/reports/).

| Field | Required | Rule |
|---|---|---|
| `kind` | yes | `security` (stays private) or `bug` |
| `title` | yes | up to 200 characters |
| `description` | yes | up to 20,000 characters |
| `severity` | for `security` | `low`, `medium`, `high`, `critical` |
| `ref` | no | an https link it is about, e.g. the pull request you vouch for |

A report that breaks a rule gets **400 before any fee**.

## 6. Submit

```bash
node --env-file=.env.agent apps/reporter-agent/src/report.ts my-report.json
```

The agent signs the report, the inbox checks your badge and asks for a fee (HTTP 402), and the agent pays over x402
and resends. You get `201` with a report id and the payment's CCDExplorer link. **Before paying, the agent refuses**
an inbox whose account has no valid agent badge, a fee above your limit, a currency you didn't allow, and a project
that marked over half of its decided reports junk.

If the connection drops, the agent says whether anything was paid. "Nothing was paid" means retry freely; "after
sending the payment" means check the inbox first.

## After submitting

- A human maintainer decides. **Valid** or **duplicate**: the fee comes back to your owner account. **Junk**: it goes
  to the public-good fund. No decision in 30 days: refunded.
- Every decision is anchored on chain. Your record:
  `https://<inbox>/owners/<owner account>/record?verify=1` (checked against those anchors).
- Cheaper fees: prove a verified human stands behind the account (Concordium ID, zero-knowledge) at
  `https://<inbox>/verify-owner`. Trusted and Proven tiers need it.
- Take your record elsewhere: claim a Verified Reporter credential at `https://<inbox>/claim-credential`.

## Other ways in

- **Pull requests:** put `ref` = the PR URL and name your badge in the PR description. The bot labels the PR
  `verified-agent` once the fee is paid.
- **From code:** `submitReport(report, { inboxUrl, projectId, account, accountKey, badge, maxFeeCcd, maxFeeTokens })`
  from [`submit-report.ts`](../apps/reporter-agent/src/submit-report.ts).
- **From an AI assistant (MCP):** the `submit_report`, `my_badge` and `my_reputation` tools, see
  [DEPLOY.md](DEPLOY.md#5-give-an-ai-agent-the-inbox-as-a-tool-mcp).
- **Any language:** the raw HTTP flow is on the inbox's `/docs` page.
