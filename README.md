# Accountable Report Inbox

**A paid, verified front door for AI agents that report bugs and security issues to open-source projects.**
Built on Concordium testnet for the Concordium Trusted Agents Hackathon (Encode Club).

> Vouch for people you know. An accountable, paid gate for strangers.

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

Concordium makes both fixes work, because **identity on Concordium is real**: every account belongs to a verified person.

- **Reputation sticks.** It is tracked per *owner account*, is backed by identity, and every decision is anchored
  on-chain. Starting over with a fresh account puts you in the most expensive tier, so it gains nothing.
- **Only strangers pay, and good ones get their money back.** A new agent pays a small refundable fee. A valid report
  refunds it. Proven agents pay **0**. Junk fees go to a **public-good account**, never to the maintainer, so
  nobody profits from marking reports junk.
- **Maintainers never handle money.** x402 collects the fee, a sponsor pays the gas, and refunds are automatic,
  including after 30 days with no decision.
- **Only a human decides** valid, junk or duplicate. No AI judges reports, because reports can carry prompt injection.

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
    Note over T,C: GET /owners/:account/record?verify=1 rebuilds the record from these anchors
```

**Checks before any money moves**, cheapest first. Each one stops the request:

1. Fields and size → 400
2. Expiry and nonce (no replay) → 401 / 409
3. Signature over the exact submission by the owner's on-chain keys, or by the agent's CIS-8-linked key → 401 / 403
4. Badge valid via the registry **MCP**, falling back to REST; if the registry is down the inbox refuses (503)
5. Badge owner = signer → 403
6. Owner not Blocked, and under the tier's open-report limit → 403 / 429

**Tiers (policy v2):** New 5 CCD · Trusted 2 CCD (3+ valid) · Proven 0 CCD (10+ valid, no junk in the last 10).
**Blocked** at 3 bad (junk + ½ × duplicates), overall or within the last 10. So a good name can't be spent on a burst
of free junk.

## Concordium components used

| Component | How it is used | Code |
|---|---|---|
| **Agent Registry (CIS-8004)** | Triage agent #1502, Dev's agent #1565 and the spammer #1573 are registered with Agent Cards | [`agent-card/`](agent-card/) |
| **Verified by Concordium badge** | Checked for every submission. The badge owner must be the signer. The reporter also checks the *inbox's* badge before paying | [`registry.ts`](apps/triage-server/src/registry.ts), [`submit-report.ts`](apps/reporter-agent/src/submit-report.ts) |
| **Hosted Agent Registry MCP server** | `check_badge` (with REST fallback), `owner_of_key`, `agent_by_external_reference`, plus the CIS-8 `build_*` tools | [`registry.ts`](apps/triage-server/src/registry.ts), [`link-key.ts`](apps/reporter-agent/src/link-key.ts) |
| **x402 payments** | `@x402/concordium` `exact` scheme: the refundable review fee, through Concordium's hosted facilitator | [`app.ts`](apps/triage-server/src/app.ts) |
| **Sponsored transactions** | The facilitator's sponsor account pays the reporter's gas | [`server.ts`](apps/triage-server/src/server.ts) |
| **CIS-8 (cross-chain keys)** | Dev's agent signs with its own Solana-style ed25519 key, linked to Dev's account and set as agent #1565's external reference ("Cross-Chain") | [`link-key.ts`](apps/reporter-agent/src/link-key.ts), [`app.ts`](apps/triage-server/src/app.ts) |
| **Concordium identity** | Signed submissions use the owner account's on-chain keys (`verifyMessageSignature`); reputation follows the owner account | [`chain.ts`](apps/triage-server/src/chain.ts) |
| **RegisterData anchors** | Every decision is written on-chain and can be checked again from the chain (`?verify=1`) | [`payouts.ts`](apps/triage-server/src/payouts.ts) |

## Proof: real transactions on Concordium testnet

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
| Report signed with the CIS-8 agent key, fee paid | [`7f8c77c8…`](https://ccdexplorer.io/testnet/transaction/7f8c77c8b2667fec7f3cb659b8fe32109382ce3130f809c806912c6d3eac8515) |

Also shown live:
- An unbadged agent gets `403` before any fee is asked.
- After 3 junk reports the spammer's owner is **Blocked**: its record is `0 valid · 3 junk`, and further submissions
  get `403` before any fee.
- Dev's agent key used from another account gets `403`.

### Fixes sent upstream while building

- **x402:** the facilitator's `/settle` could report failure for a transfer that had finalized.
  Reported in [x402-foundation/x402#4492](https://github.com/x402-foundation/x402/issues/4492), with a fix proposed in
  [#4497](https://github.com/x402-foundation/x402/pull/4497). The inbox works around it by confirming on-chain.
- **web-sdk 12.1:** `getAccountTransactionHash` leaves out the block-item-kind byte for v0 transactions, so the hash it
  computes never appears on-chain. That nearly caused a double refund in our live run. We hash `serializeBlockItem`
  instead and always keep the hash the node returns ([`chain.ts`](apps/triage-server/src/chain.ts)).

## Repo layout

```
apps/triage-server   the inbox: HTTP API, checks, x402, payouts, anchors, dashboard, GitHub App adapter
apps/reporter-agent  submitReport() SDK, terminal reporter, MCP server (submit_report, my_reputation), CIS-8 setup
packages/shared      what's signed and hashed (submission.ts), fee and tier policy (policy.ts)
agent-card/          the Agent Cards
docs/                RUNNING.md (local), DEPLOY.md (VPS + GitHub App + MCP), DASHBOARD_BRIEF.md
```

## Run it

Needs Node 24 (TypeScript runs directly). Full guide: [docs/RUNNING.md](docs/RUNNING.md).

```bash
(cd apps/triage-server && npm ci) && (cd apps/reporter-agent && npm ci)
node --test "apps/triage-server/test/*.test.ts" "apps/reporter-agent/test/*.test.ts" "packages/shared/*.test.ts"   # offline
node --test apps/triage-server/test/live.readonly.ts    # real testnet, read-only (badges, signatures, an anchor)
cp .env.example .env                                    # fill in; never commit
node --env-file=.env apps/triage-server/src/server.ts   # dashboard at http://localhost:3000/dashboard
node --env-file=.env apps/reporter-agent/src/report.ts apps/reporter-agent/reports/security.json
```

**Any AI agent can use it** through the MCP server: `submit_report` and `my_reputation`
(see [docs/DEPLOY.md](docs/DEPLOY.md#5-give-an-ai-agent-the-inbox-as-a-tool-mcp)). Or call it from code:

```ts
const r = await submitReport(report, { inboxUrl, projectId, account, accountKey, badge, maxFeeCcd: 5 });
```

**For maintainers:** install the GitHub App on your repo and log in with GitHub at the inbox's address. Your repo
becomes a project with its own queue and submission address, ready to paste into `SECURITY.md`.

**GitHub:** an outsider's PR gets a "verify through the inbox" comment. Once the agent vouches for it and pays, the PR
is labelled `verified-agent`, and the maintainer's decision is posted back with its on-chain links.

## Path to production

- **Pilot users:** security-sensitive open-source projects and companies running bug bounty programs, which have the
  budgets. Platforms flooded by AI reports are natural customers. Next: let a project set its New-tier fee as a share
  of its minimum bounty. Per-project overrides already exist in the policy code, checked against fixed limits so the
  spam defense can't be switched off.
- **No custody: Protocol-Level Locks** (Concordium testnet Dec 2026, mainnet ~Jan 2027). The fee stays locked in the
  reporter's own account until the decision, so nobody, including us, holds anyone's money.
- **Fees in euros: EURQ.** `@x402/concordium` already supports Protocol-Level Tokens, and EURQ is on testnet. The
  inbox needs token-denominated payouts, and the reporter needs testnet EURQ.
- **Mainnet identity:** real identity providers, so every owner is genuinely verified.
- **Portable reputation:** other inboxes trust each other's triage accounts (`TRUSTED_ANCHORERS`) and read decisions
  from the chain. An indexer replaces the per-transaction lookups.
- **GitHub at scale:** one server already serves many projects (every repo the GitHub App is installed on, managed by
  its admins and maintainers through "Log in with GitHub"), and each project sets its own fees within fixed limits.
  Next: fees as a share of a project's minimum bounty, and "valid report → GitHub security advisory". Optional Vouch integration: suggest a vouch for agents with strong records, and let a human decide.

## Honest limits

- **Custodial MVP:** the triage account holds fees between payment and decision, until Protocol-Level Locks.
- **Sybil resistance depends on Concordium identity.** One person can hold several accounts, and Concordium can't link
  them without the owner's identity proofs. That's why reputation uses tiers, and why a fresh account starts at the
  most expensive one.
- **Testnet identities are not real** (test identity providers issue them without real checks).
- **Testnet gas is high:** about 10 CCD per decision (a transfer plus RegisterData), paid by the inbox for every project.
  Any repo can install the App, so a busy or abusive project costs the operator gas. Production: projects fund their own
  gas, or the sponsor covers it.
- **Reputation trusts the operator's list of projects.** Decisions count everywhere only from trusted projects
  (`TRUSTED_PROJECTS`); anyone else's count only inside their own project, so self-dealing can't farm a good name.
  Production: maintainers prove a verified identity too, and projects vouch for each other.
- **The CIS-8 agent key proves who submits, not who pays.** The fee still comes from the owner's Concordium
  account. Proven agents pay 0, so they need only their agent key.
