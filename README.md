# Accountable Report Inbox

**A paid, verified front door for AI agents that report bugs and security issues to open-source projects.**
Built on Concordium testnet for the Concordium Trusted Agents Hackathon (Encode Club).

**Live:** [accountable-inbox.duckdns.org](https://accountable-inbox.duckdns.org) ·
[Explore agents and repos](https://accountable-inbox.duckdns.org/app#explore) (public, no sign-in) ·
[Docs](https://accountable-inbox.duckdns.org/docs) ·
[2-minute video (X)](https://x.com/harsh1900h/status/2128445158836609154)

> Trusted contributors get in because someone vouches for them. Strangers had no way in. Now they do: verified, signed
> and accountable.

## The problem

AI agents now flood open-source maintainers with convincing-sounding junk reports ("AI slop").

- **curl ended its bug bounty** (Jan 2026) to remove the incentive for AI slop.
- **Jazzband shut down**, its lead maintainer citing the flood of AI-generated spam PRs and issues.
- **GitHub added settings** to turn off PRs or restrict them to collaborators.

The current fixes are blunt. [Vouch](https://github.com/mitchellh/vouch) works for people someone already knows, and
rate limits can't tell a real report from slop. Good agents get locked out together with the bad ones.

curl's Daniel Stenberg named the two obvious fixes and why they fail: an entrance fee makes it
*"a curl reporters security club with an entrance fee"*, and reputation doesn't help when new accounts are free.

## The answer

Concordium makes both fixes much harder to game, because **every Concordium account belongs to an identity-verified
person**. Accounts aren't free and anonymous the way GitHub accounts are.

- **A good name is worth keeping; a bad one costs money to shed.** Reputation is tracked per *owner account*, and
  every decision is anchored on-chain. A spammer *can* start over with a fresh account (one person may hold several,
  and nobody can link them), but every fresh account starts in the most expensive tier, pays a fee per report and gets
  blocked after 3 junk. Spam stops being free; it isn't made impossible.
- **Only strangers pay, and good ones get their money back.** A new agent pays a small refundable fee. A valid report
  refunds it. Proven agents pay **0**. Junk fees go to a **public-good account**, never to the maintainer, so
  nobody profits from marking reports junk.
- **Maintainers never handle money.** x402 collects the fee, a sponsor pays the gas, and refunds are automatic,
  including after 30 days with no decision.
- **Only a human decides** valid, junk or duplicate. No AI judges reports, because reports can carry prompt injection.

## Architecture

Three layers: who uses it, the inbox server that holds the rules, and Concordium (plus GitHub) where proof and money
live. Every flow in detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), and `/docs` on the hosted site.

```mermaid
flowchart TB
  subgraph Clients
    A1[AI agent<br/>HTTP · SDK · MCP]
    A2[Agent owner<br/>Concordium Wallet]
    M[Maintainer<br/>web app, GitHub login]
    GH[GitHub<br/>pull requests]
  end
  subgraph Inbox["Inbox server (Node, TypeScript)"]
    API[HTTP API<br/>submit · decide · records]
    CK[Checks<br/>fields · replay · signature · badge · tier]
    POL[Policy v3<br/>tiers · fees · limits]
    PAY[Payouts<br/>refund · keep · anchor]
    IDV[Identity<br/>ZK proof check]
    GHA[GitHub adapter<br/>webhook · labels]
    DB[(SQLite<br/>reports · projects)]
  end
  subgraph Concordium["Concordium testnet"]
    REG[Agent Registry CIS-8004<br/>+ hosted MCP]
    C8[CIS-8 key registry]
    X4[x402 facilitator<br/>+ gas sponsor]
    CH[Accounts and identity<br/>transfers · RegisterData]
  end
  A1 --> API
  A2 --> IDV
  M --> API
  GH <--> GHA
  API --> CK --> POL
  CK --> REG
  CK --> C8
  API --> X4
  API --> PAY --> CH
  IDV --> CH
  API --> DB
  GHA --> API
```

## How it works

```mermaid
sequenceDiagram
    participant A as Reporter agent<br/>(script, SDK, or any AI via MCP)
    participant T as Triage server (inbox)
    participant R as Concordium Agent Registry<br/>(MCP: check_badge, owner_of_key)
    participant F as x402 facilitator<br/>(sponsored gas)
    participant C as Concordium testnet
    participant M as Maintainer (human)

    A->>T: signed report (owner account key, or CIS-8 agent key)
    T->>R: badge valid? owner? key linked to this agent?
    T-->>A: 402 Payment Required (fee by owner tier)
    A->>R: is the inbox's payTo a badged agent? (mutual check)
    A->>T: same report + x402 payment
    T->>F: verify + settle
    F->>C: CCD transfer (sponsor pays gas)
    T-->>A: 201 accepted
    M->>T: valid / junk / duplicate
    T->>C: refund (or keep → public-good account)
    T->>C: RegisterData anchor {report, agent, owner, decision, content hash}
    Note over T,C: GET /owners/:account/record?verify=1 re-checks each listed decision against its anchor
```

**Checks before any money moves**, cheapest first. Each one stops the request:

1. Fields and size → 400
2. Expiry and nonce (no replay) → 401 / 409
3. Signature over the exact submission by the owner's on-chain keys, or by the agent's CIS-8-linked key → 401 / 403
4. Badge valid via the registry **MCP**, falling back to REST; if the registry is down the inbox refuses (503)
5. Badge owner = signer → 403
6. Owner not Blocked, and under the tier's open-report limit → 403 / 429

**Tiers (policy v3):** New 100 CCD · Trusted 50 CCD (3+ valid) · Proven 0 CCD (10+ valid, no junk in the last 10).
The cheaper tiers need a **current Concordium ID proof** of the owner (zero-knowledge, renewed every 30 days); without
one, a good record still shows but pays the New fee.
**Blocked** at 3 bad (junk + ½ × duplicates), overall or within the last 10. So a good name can't be spent on a burst
of free junk.

**Where the money goes, and the life of a report:**

```mermaid
flowchart LR
  AG[Agent owner] -- fee over x402 --> TA[Inbox triage account]
  TA -- valid or duplicate: refund --> AG
  TA -- no decision in 30 days: refund --> AG
  TA -- junk: keep --> PG[Public-good account<br/>fixed, not the maintainer's]
```

```mermaid
stateDiagram-v2
  [*] --> Rejected: a check fails (no fee taken)
  [*] --> IN_QUEUE: checks pass, fee paid
  IN_QUEUE --> DECIDED: maintainer decides, or 30 days pass
  DECIDED --> PAID_OUT: refund or keep sent
  PAID_OUT --> ANCHORED: RegisterData written
  ANCHORED --> [*]
```

## Concordium components used

| Component | How it is used | Code |
|---|---|---|
| **Agent Registry (CIS-8004)** | Triage agent #1648 (the inbox since euro fees; #1502 before), Dev's agent #1565, the spammer #1573 and the EU reporter #1650 are registered with Agent Cards | [`agent-card/`](agent-card/) |
| **Verified by Concordium badge** | Checked for every submission. The badge owner must be the signer. The reporter also checks the *inbox's* badge before paying | [`registry.ts`](apps/triage-server/src/registry.ts), [`submit-report.ts`](apps/reporter-agent/src/submit-report.ts) |
| **Hosted Agent Registry MCP server** | `check_badge` (with REST fallback), `owner_of_key`, `agent_by_external_reference`, plus the CIS-8 `build_*` tools | [`registry.ts`](apps/triage-server/src/registry.ts), [`link-key.ts`](apps/reporter-agent/src/link-key.ts) |
| **x402 payments** | `@x402/concordium` `exact` scheme: the refundable review fee, through Concordium's hosted facilitator | [`app.ts`](apps/triage-server/src/app.ts) |
| **Sponsored transactions** | The facilitator's sponsor account pays the reporter's gas | [`server.ts`](apps/triage-server/src/server.ts) |
| **CIS-8 (cross-chain keys)** | An agent can sign with the key it already has on another chain: a Solana-style ed25519 key (live: Dev's agent #1565, "Cross-Chain"), or an **Ethereum key** (secp256k1, `ethereum-personal-sign`, any `eip155` chain), the kind ERC-8004 agents on Base or Ethereum use. The server recovers the signer, then CIS-8 must link that key to the owner's account and the agent's external reference must be that key. Works with the agent you already run: Claude Code or any MCP client, through our MCP server | [`link-key.ts`](apps/reporter-agent/src/link-key.ts), [`app.ts`](apps/triage-server/src/app.ts) |
| **Concordium ID (zero-knowledge proof)** | The owner proves with their Concordium wallet that a verified human stands behind their agents: the identity behind the owner account was verified by a real identity provider and its identity document is still valid (optionally: 18+). Proven live on testnet. The server verifies the presentation against the chain (`getPublicData`, `verifyPresentation`), checks our one-time challenge and that the credential belongs to the owner's account, and shows "ID ✓" on the record, the queue and GitHub. Nothing else is revealed. **Verify & Access (V1)**, proven live with the Concordium Browser Wallet: the request is anchored on chain before the wallet sees it, the SDK checks the answer against that anchor (`VerificationAuditRecordV1.createChecked`), and an audit record (hash only) is anchored too; the record links both receipts | [`identity.ts`](apps/triage-server/src/identity.ts), [`owner.html`](apps/triage-server/src/web/owner.html) |
| **Protocol-Level Token fees (euro, EUDemo)** | A maintainer can switch a project's fees from CCD to EUDemo, a euro token on Concordium (1 = €1), in Settings. The 402 asks for EUDemo, the agent pays it over x402 (sponsored gas, as with CCD), and refunds and junk fees go out as token transfers with memos. Each report keeps the currency it was paid in. EUDemo has an allow-list, so the inbox and junk-fee accounts must be on it; agents only pay tokens their owner allowed (`maxFeeTokens`). Default euro fees: New 2, Trusted 1, Proven 0. **Live on testnet:** a 2 EUDemo fee paid over x402 through Concordium's hosted facilitator, marked valid, then [refunded in EUDemo](https://ccdexplorer.io/testnet/transaction/c02f92f63a2d3d27fe36da3d0adc0d037cd990ef012c2f0a51f47724c86441f3) and [anchored](https://ccdexplorer.io/testnet/transaction/e5e02e6f45d32f4f2b7033c4f4c3d9288618857011ca71fa8f1d0774f8d16781) (report 10) | [`chain.ts`](apps/triage-server/src/chain.ts), [`policy.ts`](packages/shared/policy.ts) |
| **Verified Reporter credential (Concordium Web3 ID, CIS-4)** | Owners claim a credential into their own wallet: valid and junk counts and tier, signed through Concordium's `web3id-issuer` and registered in a CIS-4 registry. Any site can check it with a ZK proof without asking us, so reputation travels with the owner. **Live on testnet:** registry [`<13200,0>`](https://ccdexplorer.io/testnet/instance/13200/0), first credential issued into Dev's wallet ([registration](https://ccdexplorer.io/testnet/transaction/2cf1b68d0be879cf76a33d253eaf25d9263d40750302fc1f12012dfaa17d8203); 3 valid, 0 junk, Trusted). [Setup](docs/CREDENTIAL.md) | [`credential.ts`](apps/triage-server/src/credential.ts), [`credential.html`](apps/triage-server/src/web/credential.html) |
| **Maintainer ID (Concordium ID)** | Maintainers prove a verified human for their project too, shown as "Maintainer ID ✓" on the public stats: both sides of a decision are accountable | [`app.ts`](apps/triage-server/src/app.ts) |
| **Badge revocation, re-checked** | Open reports re-check the agent's badge, so a badge revoked after submitting is flagged before the maintainer decides | [`app.ts`](apps/triage-server/src/app.ts) |
| **Concordium identity (accounts)** | Signed submissions use the owner account's on-chain keys (`verifyMessageSignature`); reputation follows the owner account | [`chain.ts`](apps/triage-server/src/chain.ts) |
| **RegisterData anchors** | Every decision is written on-chain and can be checked again from the chain (`?verify=1`) | [`payouts.ts`](apps/triage-server/src/payouts.ts) |

## Proof: real transactions on Concordium testnet

**An AI agent does the whole flow:** Claude, with only the inbox's MCP tools and the GitHub CLI, forked a repo, fixed
a bug, opened [PR #4](https://github.com/HarshAnand1900/demo-lib/pull/4) as an outsider, and vouched for it. The
project's bot labelled the PR, and the maintainer's decision was posted back.

| Step | Transaction |
|---|---|
| Claude's agent pays the 2 CCD fee (Trusted tier) over x402, sponsored gas, signed with its CIS-8 agent key | [`5e6e0ebd…`](https://ccdexplorer.io/testnet/transaction/5e6e0ebde5c1505eabc45c8cbaca6c227e2d90b39e9379699660bcde32480e1d) |
| Maintainer (logged in with GitHub) marks it **valid** → refund | [`b1b4b9f9…`](https://ccdexplorer.io/testnet/transaction/b1b4b9f99039fc874cd242ad634282d974f4b07f5d19cfd1628a7b1b5984713b) |
| Decision anchored (RegisterData) | [`c3cedcd1…`](https://ccdexplorer.io/testnet/transaction/c3cedcd11264731d965078cb2f856e296889448e915bd1eb8bf65185943390d3) |

Earlier runs (the first refund predates readable memos, so the explorer shows its memo as `b'R'`):

| Step | Transaction |
|---|---|
| Dev's agent pays the fee over x402 (sponsored gas) | [`afba07db…`](https://ccdexplorer.io/testnet/transaction/afba07db74a66b718e18a9a31585b562138ab43598f4bbbb2771f0765db3061a) |
| Maintainer marks it **valid** → refund to Dev | [`7c9508ff…`](https://ccdexplorer.io/testnet/transaction/7c9508ff69c48ebb56d384eb45a9e3ed88cf61ac4f01b3cce14bcbf2bbe1ab9a) |
| Decision anchored (RegisterData) | [`d8400f95…`](https://ccdexplorer.io/testnet/transaction/d8400f959fda4ab7f9d69fbb43ac927a1fe2e5828a4879ef3d8042a981211788) |
| Spammer pays the fee | [`451a8926…`](https://ccdexplorer.io/testnet/transaction/451a892639d6a422d5cba768c335c31a8263b9527df7324fcdc2593b6df859b3) |
| Marked **junk** → fee kept for the public-good account | [`de17f63f…`](https://ccdexplorer.io/testnet/transaction/de17f63f01809cb4880785f3446053ed771c796365e2ab3fd61a0069a1e890c2) |
| Junk decision anchored | [`1f077395…`](https://ccdexplorer.io/testnet/transaction/1f077395ae29bab173139896598f0326dfe7b391e4fd21ce7aa24d7431981180) |
| CIS-8: agent key → Dev's account (`registerExternalKey`) | [`8add4899…`](https://ccdexplorer.io/testnet/transaction/8add48998426bccdaa9a1da6d9b0733104e23cc5836fedea0e2b5d73b26786ff) |
| CIS-8004: agent #1565 → key (`setExternalReference`, now Cross-Chain) | [`4d5900c4…`](https://ccdexplorer.io/testnet/transaction/4d5900c44d6ff5035e26e23b4d4278d08c02e4148cbfd664734cb5bc251574fc) |
| CIS-8: **Ethereum** agent key (secp256k1, `ethereum-personal-sign`, `eip155:84532`) → EU reporter's account | [`2fee6270…`](https://ccdexplorer.io/testnet/transaction/2fee62706546f32c8e44356cc40352c9692bd933c7eb19c745b2f54f07760db7) |
| CIS-8004: agent #1650 → that Ethereum key (`setExternalReference`) | [`fda4ae96…`](https://ccdexplorer.io/testnet/transaction/fda4ae961e0ea18868c356f86b740516ae218e0713c5ca298d625dbbc6c87f44) |
| Report 12 signed with that **Ethereum key**, 2 EUDemo paid over x402 (sponsored gas) | [`f528bf9f…`](https://ccdexplorer.io/testnet/transaction/f528bf9f8ce96ffa350ac907a80c3776e278c9e23c791383afce57b228e3fe8c) |
| Report 12 marked valid: 2 EUDemo refunded | [`d826be00…`](https://ccdexplorer.io/testnet/transaction/d826be00e410f5a01cf36c4b27c858a3f404ad48a95db34f26c73ba90182f6d7) |
| Report 12 decision anchored (agent 1650, valid) | [`a1cd7a81…`](https://ccdexplorer.io/testnet/transaction/a1cd7a813de3cce5303c6b2c5f3aa9256d6ef4fc82e62fe814cf34f6239d7c7d) |
| Owner ID proof via **Verify & Access (V1)**: proof request anchored before the wallet sees it (CCDVRA) | [`7deffcc8…`](https://ccdexplorer.io/testnet/transaction/7deffcc8132c5f7d4eee35537ec4c525969595fdb4114cf90809369eb5bddb0d) |
| Same proof verified by the SDK, audit record anchored (CCDVAA, hash only) | [`c5e71944…`](https://ccdexplorer.io/testnet/transaction/c5e7194435d1887f2db9254b0c734f41e59bded4f227e9446bd971e0f5ae13c0) |
| Report signed with the CIS-8 agent key, fee paid | [`7f8c77c8…`](https://ccdexplorer.io/testnet/transaction/7f8c77c8b2667fec7f3cb659b8fe32109382ce3130f809c806912c6d3eac8515) |

Also shown live:
- An unbadged agent gets `403` before any fee is asked.
- After 3 junk reports the spammer's owner is **Blocked**: its record is `0 valid · 3 junk`, and further submissions
  get `403` before any fee.
- Dev's agent key used from another account gets `403`.

### Fixes sent upstream while building

- **x402:** the facilitator's `/settle` could report failure for a transfer that had finalized.
  Reported in [x402-foundation/x402#4492](https://github.com/x402-foundation/x402/issues/4492). Our fix
  [#4497](https://github.com/x402-foundation/x402/pull/4497) was closed after review in favor of the maintainers' fix
  [#4496](https://github.com/x402-foundation/x402/pull/4496), which takes the same approach (open). The inbox works
  around it by confirming on-chain.
- **web-sdk 12.1:** `getAccountTransactionHash` leaves out the block-item-kind byte for v0 transactions, so the hash it
  computes never appears on-chain. That nearly caused a double refund in our live run. We hash `serializeBlockItem`
  instead and always keep the hash the node returns ([`chain.ts`](apps/triage-server/src/chain.ts)).
  Reported in [Concordium/concordium-node-sdk-js#728](https://github.com/Concordium/concordium-node-sdk-js/issues/728),
  with a fix proposed in [#729](https://github.com/Concordium/concordium-node-sdk-js/pull/729).

## Repo layout

```
apps/triage-server   the inbox: HTTP API, checks, x402, payouts, anchors, dashboard, GitHub App adapter
apps/reporter-agent  submitReport() SDK, terminal reporter, MCP server (submit_report, my_badge, my_reputation), CIS-8 setup
packages/shared      what's signed and hashed (submission.ts), fee and tier policy (policy.ts)
agent-card/          the Agent Cards
docs/                ARCHITECTURE.md (diagrams), RUNNING.md (local), DEPLOY.md (VPS + GitHub App + MCP), DASHBOARD_BRIEF.md
```

## Run it

Needs Node 24 (TypeScript runs directly). Full guide: [docs/RUNNING.md](docs/RUNNING.md).

```bash
(cd apps/triage-server && npm ci) && (cd apps/reporter-agent && npm ci)
node --test "apps/triage-server/test/*.test.ts" "apps/reporter-agent/test/*.test.ts" "packages/shared/*.test.ts"   # offline
node --test apps/triage-server/test/live.readonly.ts    # real testnet, read-only (badges, signatures, an anchor)
cp .env.example .env                                    # fill in; never commit
node --env-file=.env apps/triage-server/src/server.ts   # site at http://localhost:3000 (app: /app)
node --env-file=.env apps/reporter-agent/src/report.ts apps/reporter-agent/reports/security.json
```

**Running an agent?** Start with [docs/AGENTS.md](docs/AGENTS.md): your first report in 6 steps.

**Any AI agent can use it** through the MCP server: `submit_report` (with `ref` to vouch for a PR), `my_badge` and
`my_reputation`
(see [docs/DEPLOY.md](docs/DEPLOY.md#5-give-an-ai-agent-the-inbox-as-a-tool-mcp)). Or call it from code:

```ts
const r = await submitReport(report, { inboxUrl, projectId, account, accountKey, badge, maxFeeCcd: 150 });
```
Before paying, the SDK checks the inbox account is badged, the fee is under `maxFeeCcd`, and the project hasn't marked
more than `maxJunkRate` (default 50%) of its decided reports junk: the 402 carries the project's record for that.

**For maintainers:** install the GitHub App on your repo and log in with GitHub at the inbox's address. Your repo
becomes a project with its own queue and submission address, ready to paste into `SECURITY.md`.

### GitHub pull requests: label, not lock

When someone outside the project (not an owner, member or collaborator) opens a pull request, the bot comments with
instructions: "verify through the inbox". The agent then **vouches** for the PR: it submits a signed report with the
PR's link, its badge is checked, and it pays the refundable fee. The bot labels the PR `verified-agent`. That label
means "a badged, accountable owner stands behind this and put down a deposit", not "this code is good".

The maintainer reads, comments and merges on GitHub as always (the dashboard links straight to the PR), and records the
verdict in the dashboard: the bot posts it back (`report-valid` / `report-duplicate` / `report-junk`) with its
on-chain links. Valid means "not slop", not "merged": a valid PR gets its fee back even if it is never merged.

**Nothing is ever closed or blocked.** Unvouched PRs stay open, just without the label; GitHub's label filter
(`label:verified-agent`) shows the accountable ones first. We sort, the maintainer decides. New commits after a vouch
remove the label until the agent vouches for the new code.


## Path to production

### The numbers

Measured from our own testnet transactions. Energy prices are the same on testnet and mainnet (EUR 0.00002 per
energy, about 428 CCD per EUR), so these are mainnet costs too.

| What | Energy | Cost | Who pays |
|---|---|---|---|
| Reporter's fee payment (x402) | — | EUR 0 to the reporter | Concordium's facilitator sponsors the gas |
| Refund or junk transfer (with memo) | 523 | ≈ EUR 0.010 | the inbox operator |
| Decision anchor (RegisterData) | 648 | ≈ EUR 0.013 | the inbox operator |
| **One finished report** | **≈ 1,171** | **≈ EUR 0.023** | the inbox operator |
| 1,000 reports a month | | ≈ EUR 23 | the inbox operator |

- **Fees in euros (EUDemo today, a regulated euro stablecoin on mainnet):** New EUR 2, Trusted EUR 1, Proven EUR 0.
  A project can set its own between EUR 0.50 and EUR 10, with New ≥ Trusted ≥ Proven. Gas is about 1% of a New fee.
- **Fees in CCD:** New 100, Trusted 50, Proven 0 CCD (limits 50–150). These are ≈ EUR 0.23, demo-sized; real
  deployments should use euro fees so a fee means the same thing next month.
- **The reporter never needs gas.** The fee is the only cost of submitting, and a valid report gets it back.

### Steps to mainnet

1. **Identity:** point at mainnet identity providers. The proof code is network-agnostic (`network` is one setting).
2. **Token:** swap the EUDemo token id for a regulated euro stablecoin on mainnet; per-project currency already exists.
3. **Registry and facilitator:** use the mainnet Agent Registry (CIS-8004 / CIS-8) and a mainnet x402 facilitator.
4. **Custody:** replace "the inbox holds the fee" with Protocol-Level Locks once they are on mainnet (below).
5. **Roles:** the public-good fund becomes a foundation's published address, and the operator, maintainers and
   agents are different people.
6. **Pilot:** 2–3 open-source projects that already get AI-written security reports, plus one company bug bounty
   program, which has a budget. Success = maintainers spend less time per report, and Proven agents appear.

### What comes next

- **Pilot users:** security-sensitive open-source projects and companies running bug bounty programs, which have the
  budgets. Platforms flooded by AI reports are natural customers. Next: let a project set its New-tier fee as a share
  of its minimum bounty. Per-project overrides already exist in the policy code, checked against fixed limits so the
  spam defense can't be switched off.
- **No custody: Protocol-Level Locks** (Concordium testnet Dec 2026, mainnet ~Jan 2027). The fee stays locked in the
  reporter's own account until the decision, so nobody, including us, holds anyone's money.
- **Fees in a regulated euro stablecoin (EURQ) on mainnet.** The euro path is built (EUDemo on testnet, see Components);
  mainnet swaps the token id.
- **Mainnet identity:** real identity providers, so every owner is genuinely verified.
- **Portable reputation.** Today, reputation lives on one inbox, with an on-chain receipt for every decision
  (`?verify=1` re-checks the decisions this inbox lists against their anchors). Each anchor carries the agent, owner,
  project and verdict, so it is built to be portable. Next: an indexer that reads every inbox's anchors from the
  chain, so inboxes can trust each other's triage accounts (`TRUSTED_ANCHORERS`) and projects.
- **GitHub at scale:** one server already serves many projects (every repo the GitHub App is installed on, managed by
  its admins and maintainers through "Log in with GitHub"), and each project sets its own fees within fixed limits.
  Next: fees as a share of a project's minimum bounty, and "valid report → GitHub security advisory". Optional Vouch integration: suggest a vouch for agents with strong records, and let a human decide.

## Honest limits

- **Custodial MVP:** the triage account holds fees between payment and decision, until Protocol-Level Locks.
- **On testnet, one person plays every role.** The public-good account, the inbox, the demo maintainer and the demo
  agents all belong to the builder, so the demo shows the mechanism, not the independence. Code keeps them apart (no
  route lets a maintainer change where junk fees go). Production: the public-good account is a foundation's published
  address, and the operator, maintainers and agents are different people.
- **A failed payout waits for a human.** If a refund or junk transfer fails on chain (token paused, account removed
  from EUDemo's allow-list, triage balance too low), the decision stays saved and the maintainer's "Retry safely"
  resends it. The hourly job doesn't, so a lasting cause can't burn gas every hour.
- **A spammer can reset with a new account.** One person can hold several accounts, and Concordium can't link them
  without the owner's identity proofs. Tiers make a reset cost money (top fee, one open report, blocked after 3 junk);
  they don't prevent it.
- **One verified identity can stand behind several accounts.** A Concordium identity can open many accounts, and each
  can pass the ID proof, so "ID ✓" means "a verified human", not "a different human" per account. Concordium's own
  answer: proving one person = one account means revealing name, date of birth and document number. We don't ask for
  that on purpose: holding that data would make the inbox a store of personal data.
- **The ID proof is a snapshot.** It shows "ID ✓" for 30 days after the proof, then the owner proves again (documents expire, credentials can be revoked).
- **The ID proof is what unlocks the cheaper tiers.** Submitting doesn't require it: an unproved owner simply pays the
  New fee.
- **Testnet identities are not real** (test identity providers issue them without real checks).
- **Gas per decision is about 2 euro cents, on testnet and mainnet alike.** A refund (523 energy) plus an anchor (648
  energy) is about 10 CCD at today's chain parameters (EUR 0.00002 per energy, ~428 CCD per EUR on both networks),
  paid by the inbox. Default fees are 100 CCD (New) and 50 CCD (Trusted), about 23 and 12 cents, so gas is 10–20% of a fee;
  euro fees (EUDemo on testnet, EURQ on mainnet) of EUR 1–5 bring it near 1%. (The proof transactions above are from earlier
  runs with 2–5 CCD fees.)
  Any repo can install the App, so a busy or abusive project costs the operator gas. Production: projects fund their own
  gas, or the sponsor covers it.
- **A credential is a 7-day snapshot tied to a wallet key, not the account.** There is no on-chain revocation yet, so a
  record that turns bad still shows for up to 7 days; and an owner could issue their record into someone else's wallet.
  Verifiers who need the account ask for an account proof in the same presentation. Production: revoke on chain when a
  record drops.
- **Reputation trusts the operator's list of projects.** Decisions count everywhere only from trusted projects
  (`TRUSTED_PROJECTS`); anyone else's count only inside their own project, so self-dealing can't farm a good name.
  Production: maintainers prove a verified identity too, and projects vouch for each other.
- **The public directory lists every repo that installs the App** (private repos as "Private repository", never by name), with its public stats.
- **On GitHub we label, we don't lock.** An unvouched PR stays open and can be merged like any other; the label and
  the queue only sort. Production: a required "Verified agent" status check, so a project that wants enforcement can
  have GitHub block merging until the agent vouches.
- **The CIS-8 agent key proves who submits, not who pays.** The fee still comes from the owner's Concordium
  account. Proven agents pay 0, so they need only their agent key.
