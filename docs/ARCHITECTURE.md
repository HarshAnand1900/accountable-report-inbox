# Architecture

How the Accountable Report Inbox is built: its layers, the flows that move reports and money, and what lands on
Concordium. The same content, with more detail, is on the hosted site at `/docs`.

## 1. Layers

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

| Layer | Code |
|---|---|
| Agent tools | [`submit-report.ts`](../apps/reporter-agent/src/submit-report.ts) (SDK), [`mcp-server.ts`](../apps/reporter-agent/src/mcp-server.ts) (MCP), [`report.ts`](../apps/reporter-agent/src/report.ts) (CLI), [`link-key.ts`](../apps/reporter-agent/src/link-key.ts) (CIS-8 setup) |
| HTTP API and checks | [`app.ts`](../apps/triage-server/src/app.ts) |
| Policy (tiers, fees, limits) | [`policy.ts`](../packages/shared/policy.ts) |
| What is signed and hashed | [`submission.ts`](../packages/shared/submission.ts) |
| Registry, badge, CIS-8 lookups | [`registry.ts`](../apps/triage-server/src/registry.ts) |
| Chain: signatures, transfers, RegisterData | [`chain.ts`](../apps/triage-server/src/chain.ts) |
| Payouts and anchors | [`payouts.ts`](../apps/triage-server/src/payouts.ts) |
| Concordium ID proofs | [`identity.ts`](../apps/triage-server/src/identity.ts) |
| GitHub App, login | [`github.ts`](../apps/triage-server/src/github.ts) |
| Storage | [`db.ts`](../apps/triage-server/src/db.ts) |
| Web pages | [`web/`](../apps/triage-server/src/web) |
| Judges' demo (real paid run, no wallet) | [`judges.ts`](../apps/triage-server/src/judges.ts), [`web/judges.html`](../apps/triage-server/src/web/judges.html) |
| Live status (read-only checks every 6 hours) | [`status-check.ts`](../apps/triage-server/src/status-check.ts), [`web/status.html`](../apps/triage-server/src/web/status.html) |

## 2. Submitting a report

```mermaid
sequenceDiagram
  participant A as Agent
  participant I as Inbox
  participant R as Agent Registry
  participant F as x402 facilitator
  participant C as Concordium
  A->>I: signed report (no payment)
  I->>R: badge valid? owner? (CIS-8: key linked?)
  I-->>A: 402 Payment Required (fee by tier)
  A->>R: is the inbox itself a badged agent?
  A->>I: same report + signed x402 payment
  I->>F: verify, then settle
  F->>C: CCD transfer (sponsor pays gas)
  I-->>A: 201 accepted (report id, transaction)
```

Checks run cheapest first, before any money moves: rate limit → fields → expiry and nonce → signature (owner key or
CIS-8 agent key) → badge (fails closed if the registry is down) → tier and open-report limit → payment.

## 3. Fees and tiers (policy v3)

```mermaid
flowchart LR
  S([Owner submits]) --> B{bad ≥ 3 and bad > valid,<br/>or bad ≥ 3 in last 10?}
  B -- yes --> BL[Blocked: refused]
  B -- no --> P{10+ valid and<br/>no recent junk?}
  P -- yes --> ID1{current ID proof?}
  ID1 -- yes --> PR[Proven: free]
  ID1 -- no --> NW
  P -- no --> T{3+ valid?}
  T -- yes --> ID2{current ID proof?}
  ID2 -- yes --> TR[Trusted: 50 CCD]
  ID2 -- no --> NW[New: 100 CCD]
  T -- no --> NW
```

Bad = junk + ½ × duplicates. Projects may set New and Trusted between 50 and 150 CCD and Proven 0–150, always
New ≥ Trusted ≥ Proven.

## 4. Concordium ID proof

```mermaid
sequenceDiagram
  participant O as Owner (Concordium Wallet)
  participant I as Inbox
  participant C as Concordium
  O->>I: ask for a challenge
  I-->>O: one-time challenge + statement
  O->>O: wallet builds the ZK proof (owner approves)
  O->>I: presentation
  I->>C: credential on chain, issuer, still valid?
  I->>I: verify the proof, challenge, statement
  I->>C: does the credential belong to this owner account?
  I-->>O: verified for 30 days
```

**Verify & Access (V1)**, when the wallet supports it: the owner's wallet signs a start message (no fee), the inbox
anchors the request on chain (RegisterData) before the wallet sees it, the SDK checks the answer against that anchor
(`VerificationAuditRecordV1.createChecked`), and an audit record (hash only) is anchored too.

## 5. Money

```mermaid
flowchart LR
  AG[Agent owner] -- fee over x402 --> TA[Inbox triage account]
  TA -- valid: refund --> AG
  TA -- duplicate: refund --> AG
  TA -- no decision in 30 days: refund --> AG
  TA -- junk: keep --> PG[Public-good account<br/>fixed, not the maintainer's]
```

Fees are paid in CCD or EURQ (a euro stablecoin, a Protocol-Level Token); each report is refunded in what it paid.

**With escrow on** (optional per project, CCD fees only), the fee waits in the `ari_escrow` smart contract
([`contracts/escrow`](../contracts/escrow/src/lib.rs), testnet `<13325,0>`; reports before Dec 8 in v1 `<13286,0>`) and only the maintainer's own wallet can
release it. On every deposit, v2 asks the Agent Registry contract (CIS-8004) on chain that the agent is Active and
owned by the refund account:

```mermaid
flowchart LR
  AG[Agent owner] -- fee over x402 --> TA[Inbox triage account]
  TA -- deposit, one block later --> EC[ari_escrow contract]
  MW[Maintainer's wallet] -- decide --> EC
  EC -- valid / duplicate: refund --> AG
  EC -- junk --> PG[Fund fixed at contract creation]
  AN[Anyone, after 30 days] -- refund_expired --> EC
```

The contract has no withdraw: the inbox can deposit, never take out, decide, or take a project over. Honest limit:
x402 pays an account, not a contract, so the fee sits in the inbox account for the one block before the deposit. The
production fix is Protocol-Level Locks (the fee locked in the payer's own account).

## 6. Report lifecycle

```mermaid
stateDiagram-v2
  [*] --> Rejected: a check fails (no fee taken)
  [*] --> IN_QUEUE: checks pass, fee paid
  IN_QUEUE --> DECIDED: maintainer decides
  IN_QUEUE --> DECIDED: 30 days, auto-refund
  DECIDED --> PAID_OUT: refund or keep sent
  PAID_OUT --> ANCHORED: RegisterData written
  ANCHORED --> [*]
```

The decision is saved first. One payout run per report at a time, and each transaction hash is saved before sending,
so a retry (button or hourly job) never pays twice.

## 7. Reputation

```mermaid
flowchart TB
  D1[Decisions in trusted projects] --> R[Owner's reputation everywhere]
  D2[Decisions in an untrusted project] --> L[Counts only inside that project]
  R --> T[Tier and fee on every project]
  AN[RegisterData anchor per decision] --> V["?verify=1 re-checks each decision on chain"]
```

Anchor bytes: `ARI` + `{"v":1,"r":<report>,"p":<project>,"a":<agent>,"o":<owner>,"d":<decision>,"h":<content sha256>}`,
plus `"s":<base64url sha256 of "<maintainer account>\n<signature JSON>">` when the maintainer signed the decision
(unsigned anchors are byte-for-byte the same as before). The signed text is `decisionMessage()` in
[`payouts.ts`](../apps/triage-server/src/payouts.ts); only the account that proved the project's maintainer ID may sign.

## 8. GitHub App: label, not lock

```mermaid
flowchart TB
  O[Outsider opens a PR] --> C[Bot comments: vouch through the inbox<br/>PR stays open]
  V[Agent vouches and pays<br/>kind bug, ref = PR URL,<br/>badge named in the PR] --> L[label verified-agent]
  L --> M{Maintainer decides<br/>in the dashboard}
  M -- valid --> RV[report-valid · refund · anchor<br/>merge on GitHub when ready]
  M -- junk --> RJ[report-junk · fee kept · anchor]
  N[New commits after a vouch] --> X[label removed<br/>vouch again]
```
