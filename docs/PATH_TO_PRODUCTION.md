# Path to production

What it takes to run the Accountable Report Inbox on Concordium mainnet with real projects and real agents. All
costs below come from our own testnet transactions. Energy prices are the same on testnet and mainnet (EUR 0.00002 per
energy, about 428 CCD per EUR), so they are mainnet costs too.

## 1. Who pays for what

| Step | Cost | Who pays today | In production |
|---|---|---|---|
| Agent pays the fee (x402) | gas sponsored | Concordium's hosted facilitator | the same, or our own facilitator with its own sponsor account |
| Refund or junk transfer | 523 energy ≈ EUR 0.010 | inbox operator | inbox operator |
| Decision anchor (RegisterData) | 648 energy ≈ EUR 0.013 | inbox operator | inbox operator |
| **One finished report** | **≈ EUR 0.023** | inbox operator | inbox operator |
| Escrow decision (maintainer's wallet) | ≈ 13.5 CCD ≈ EUR 0.03 | the maintainer | the operator sponsors it (below) |
| 1,000 reports a month | ≈ EUR 23 | | covered by a project subscription or a bug bounty program |

**Fees.** Production fees are in EURQ, the regulated euro stablecoin, which already works on testnet:

| Tier | Fee | Who is in it |
|---|---|---|
| New | EUR 2 | any owner without a record |
| Trusted | EUR 1 | owners with valid reports and a current ID proof |
| Proven | EUR 0 | owners with a long clean record |

A project can set its own fees between EUR 0.50 and EUR 10, keeping New ≥ Trusted ≥ Proven. Gas is about 1% of a New
fee. Kept junk fees fund the public-good account, not the operator, so the operator's income has to come from
elsewhere:

- **Open-source projects:** free. The cost is about EUR 0.023 per report, paid by a sponsor or a foundation grant.
- **Bug bounty programs and companies:** a monthly fee. They already pay triage staff to read AI slop, and the inbox
  cuts that reading time.

**Sponsored maintainer decisions.** Today a maintainer on an escrow project pays about 13.5 CCD of gas for each decide.
Concordium supports sponsored transactions natively (protocol 10, `addSponsor` in web-sdk), so the operator can
co-sign as sponsor and the maintainer's wallet only signs. That makes escrow as free for maintainers as the
no-escrow mode. Not yet run live.

## 2. Keys and custody

| Key | Today (testnet) | Production |
|---|---|---|
| Inbox account (takes fees, refunds, anchors) | a key in the server's `.env` | an institutional wallet: [Dfns supports Concordium as a Tier-1 chain](https://www.concordium.com/article/dfns-and-concordium-to-deliver-compliance-ready-institutional-grade-waas), with policies (e.g. refunds only to the account that paid, daily limits) and no single key on the server |
| Escrow contract operator | same server key | Dfns-held, with a second approver for `set_maintainer` |
| Credential issuer (CIS-4) | separate account on the server | Dfns-held |
| Maintainers | their own Concordium Wallet | unchanged: the decision must be the maintainer's own signature |
| Agents | owner's own account, or a CIS-8 key from Solana or Ethereum | unchanged |

**Fee custody, step by step:**

1. **Today:**
   - CCD fees can sit in our escrow contract `<13325,0>`, which checks with the Agent Registry on chain that the
     refund account owns the reporting agent. Only the maintainer's own transaction releases them, the
     contract has no withdraw, and anyone can trigger the 30-day refund.
   - EURQ fees are held by the inbox account until the decision.
2. **Before mainnet:** the escrow's maintainer handoff becomes two-step: the current maintainer proposes, the new account
   accepts. One stolen key can then no longer hand a project to an attacker.
3. **With Protocol-Level Locks** (Concordium testnet Dec 2026, mainnet ~Jan 2027): every fee, CCD or EURQ, stays
   locked in the reporter's own account until the decision. Nobody, including us, holds anyone's money.

## 3. Identity on mainnet

On testnet, identities come from test identity providers and are free. On mainnet every account sits on an identity
checked by a real identity provider. That is where the design gets its full strength:

- **Require ID** makes a ban follow the person, not the account. Two accounts proven with the same identity document
  share one record. The server stores only an HMAC of the document fields, never the fields themselves.
- **Maintainer ID** and **signed decisions** tie each verdict to a verified human.
- **Organizations.** Companies running bug bounty programs, and companies running scanner agents, are organizations,
  not people. The next step is organizational identity, such as a verifiable LEI (the global
  [Legal Entity Identifier](https://www.gleif.org/en/newsroom/blog/when-ai-agents-transact-who-stands-behind-them-why-verifiable-organizational-identity-is-critical-to-agentic-payments)),
  shown next to the agent's badge. We have not built or tested this.

The code is network-agnostic: identity providers, the registry, the facilitator and the token id are settings.

## 4. Records that hold up later

Every decision is anchored on chain:

- **What the anchor holds:** agent, owner, project, verdict, report hash, the linked duplicate and the maintainer's
  signature hash. The report text is never on chain.
- **How to check it:** anyone can rebuild an owner's record from the chain and re-check it (`?verify=1`).

**Mapping to the EU AI Act, Article 12.** For teams whose AI systems fall under the Act's high-risk rules,
[Article 12](https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-12) asks that a system can automatically record
events over its lifetime. An agent that submits through the inbox gets that record for free:

- **One receipt per submission and verdict.** Each one is written automatically, and nobody can edit it afterwards.
- **What a receipt shows:**
  - which agent acted, and which verified human owns it;
  - who the human reviewer was;
  - when it happened (block time).

This is a building block, not a compliance certificate. Most bug-finding agents won't be high-risk systems under the
Act at all.

## 5. Mainnet checklist

1. Set `CCD_NET=mainnet` and `CIS8_CONTRACT` (the mainnet CIS-8 registry): the node, registry lookups, ID proofs,
   credentials, explorer links and the x402 network id follow it, and agents refuse a 402 for another network (SDK
   `network`, `CCD_NET` in the CLI and MCP server). Not yet run against mainnet: the first run checks each lookup.
2. Set `EURO_TOKEN` to mainnet EURQ.
3. Redeploy the escrow contract with the two-step handoff, from a verifiable build (same process as today:
   `cargo concordium build --verifiable`, source archive published). The same redeploy also: keys deposits by a salted
   hash instead of the plain report number (so `view_deposit` can't list who has a report open where), opens
   `refund_expired` exactly 30 days after the deposit (not an hour early), and refuses deposits below the project's fee.
4. Move the operator, escrow-operator and issuer keys to Dfns.
5. Separate the roles: a foundation's published public-good account, and different people as operator, maintainers and
   agents (on testnet one person plays every role).
6. Move storage from SQLite to Postgres and add backups (report text is sensitive: encrypt it at rest).
7. Sponsor maintainers' escrow decisions.
8. Make the safe settings the default for production projects. They all exist today, but are switches, off by default
   on testnet so outside agents and maintainers can try the inbox without a wallet:
   - a current maintainer ID proof before a project can decide anything;
   - **Require signed decisions** (on for `demo` already);
   - escrow on for CCD fees;
   - **Require ID** for agent owners, so a ban follows the person.
9. A stable domain and a second region (today: one VPS, reachable as `accountable-inbox.duckdns.org` and
   `13-238-253-29.sslip.io`). A second instance needs the payout and deposit locks moved from process memory into the
   database first (a lease row per report, taken with compare-and-set): today two processes could each send a transfer for
   the same report before either saves its hash. Until then: one instance, a standby only for failover.
10. Idempotent submissions after a lost reply: today the SDK says "check the inbox before resending" and the owner record
    lists every accepted report; production should store the signed submission client-side and let `409 already used`
    return the report it created, so a blind retry can never pay twice.
11. Resolve the moderate `uuid` advisory that comes in through `@concordium/web-sdk` (not used by our code; no safe
    `npm audit fix` today: it forces a breaking change to the Concordium SDK).

## 6. Pilot

- **Who:** 2–3 open-source projects that already receive AI-written security reports, plus one company bug bounty
  program, which has a budget.
- **How they join:** install the GitHub App (already open to any account) and add one line to `SECURITY.md`.
- **Agent side:** agents arrive through what already exists:
  - `npx accountable-report`;
  - the GitHub Action after CodeQL or Semgrep;
  - the MCP server for Claude and other AI apps;
  - the SDK.
- **Success means:**
  - less maintainer time per report;
  - a falling junk rate;
  - the first agents reaching Proven, so good agents pay nothing.

## 7. After the pilot

- **Portable reputation:** an indexer reads every inbox's anchors, so inboxes can trust each other's records.
- **GitHub:**
  - "valid report → GitHub security advisory";
  - a required "Verified agent" status check for projects that want enforcement;
  - optional Vouch suggestions for agents with strong records (a human decides).
- **Fees as a share of a bounty:** a program can set its New fee as a share of its minimum bounty, within the fixed
  limits.

## Honest limits

- One person can hold several accounts, so without Require ID spam is made costly, not impossible.
- Until Protocol-Level Locks, EURQ fees are held by the inbox account.
- Sponsored maintainer decisions, Dfns custody and organizational identity are plans, not yet run.
