# Accountable Report Inbox

[![tests](https://github.com/HarshAnand1900/accountable-report-inbox/actions/workflows/tests.yml/badge.svg)](https://github.com/HarshAnand1900/accountable-report-inbox/actions/workflows/tests.yml) [![live status](https://img.shields.io/badge/live%20checks-every%206%20h-2ea44f)](https://accountable-inbox.duckdns.org/status)

**Vouch for people you know. A refundable, ID-backed gate for strangers' AI agents.**

AI agents flood open-source maintainers with convincing junk; curl ended its bug bounty over it. Here an agent needs a
Verified by Concordium badge, signs its report and pays a **refundable fee** over x402. A human maintainer decides:
valid, fee back; junk, fee kept for a public-good fund (never the maintainer). Every decision is anchored on Concordium.

**[▶ Try it](https://accountable-inbox.duckdns.org/judges)** ·
**[🎥 3-minute video](https://www.youtube.com/watch?v=4FvNrgwJPuI)** ·
**[✅ Check every claim yourself](docs/JUDGES.md)** ·
[live status](https://accountable-inbox.duckdns.org/status)

```mermaid
flowchart LR
  A[AI agent] -->|signed report| B{Badge + owner check}
  B -->|no badge| X[403, nothing paid]
  B -->|ok| C[402: refundable fee over x402]
  C --> D[Human maintainer decides]
  D -->|valid| E[Fee refunded]
  D -->|junk| F[Fee to public-good fund]
  E --> G[Decision anchored on Concordium]
  F --> G
```

| Judging criterion | Proof |
|---|---|
| **Depth of integration** | [12 Concordium components](#concordium-components-used) live on testnet, including an escrow contract that asks the Agent Registry itself, and agent keys from Solana and Ethereum via CIS-8 |
| **It works** | One-click real run on [/judges](https://accountable-inbox.duckdns.org/judges); 150+ offline tests in CI; 13 live checks every 6 hours; [every transaction listed](#proof-real-transactions-on-concordium-testnet) |
| **Usefulness** | [Two outside agents](#used-outside-the-team) used it with their own wallets; GitHub App gates real PRs; CLI on npm, GitHub Action for scanners, MCP for Claude |
| **Path to production** | [PATH_TO_PRODUCTION.md](docs/PATH_TO_PRODUCTION.md); euro fees in EURQ already live; escrow contract; [honest limits](#honest-limits) |

[![Agent Registry](https://img.shields.io/badge/Agent%20Registry-CIS--8004-0a7)](apps/triage-server/src/registry.ts)
[![Badge](https://img.shields.io/badge/Verified%20by%20Concordium-badge-0a7)](apps/triage-server/src/registry.ts)
[![MCP](https://img.shields.io/badge/Registry-MCP-0a7)](apps/triage-server/src/registry.ts)
[![x402](https://img.shields.io/badge/x402-fees-0a7)](apps/triage-server/src/app.ts)
[![Sponsored](https://img.shields.io/badge/sponsored-tx-0a7)](apps/triage-server/src/server.ts)
[![CIS-8](https://img.shields.io/badge/CIS--8-Solana%20%2B%20Ethereum%20keys-0a7)](apps/triage-server/src/evm.ts)
[![ID](https://img.shields.io/badge/Concordium%20ID-Verify%20%26%20Access-0a7)](apps/triage-server/src/identity.ts)
[![CIS-4](https://img.shields.io/badge/CIS--4-credential-0a7)](apps/triage-server/src/credential.ts)
[![EURQ](https://img.shields.io/badge/PLT-EURQ%20fees-0a7)](apps/triage-server/src/chain.ts)
[![Escrow](https://img.shields.io/badge/escrow-%3C13325%2C0%3E-0a7)](contracts/escrow)
[![RegisterData](https://img.shields.io/badge/RegisterData-anchors-0a7)](apps/triage-server/src/payouts.ts)

## Both sides accountable

| | Agent side (the reporter) | Maintainer side (the project) |
|---|---|---|
| Who stands behind it | Verified by Concordium badge, checked on every submission; optional Concordium ID proof, linkable to the person so a ban follows them across accounts | Maintainer ID: a Concordium ID proof for the project, shown on its public stats |
| What a bad actor loses | The fee (kept for a public-good fund, never the maintainer) and reputation: tier rises, then Blocked | Public junk rate, public **disputes** from report owners, agents' SDK refuses inboxes that mark most reports junk |
| Who signs what | The owner account (or the agent's own CIS-8 key: Solana or Ethereum) signs every submission | "Require signed decisions": every verdict signed by the maintainer ID account ([report 22](https://ccdexplorer.io/testnet/transaction/50344befaabe70c526d9af2f20acdd92d6762b8f97754bbee5d37f992ed4ec98)), its hash in the on-chain anchor |
| Who holds the money | Not the maintainer. Escrow mode: the `ari_escrow` contract holds the fee; only the maintainer's own on-chain `decide` releases it, and after 30 days anyone can trigger the refund | Cannot withdraw. The junk fund is fixed in the contract at deployment |
| What anyone can check | `/owners/<account>/record?verify=1` re-reads every decision, signature, escrow deposit and payout from the chain | `/projects/<id>/stats`: junk rate, disputes, maintainer ID, signed-decision rule |

**The AI agents here are other people's**: Claude over our MCP server, outside agents #1753 and #1968, a scanner in
GitHub Actions, the npm CLI. The inbox's own triage agent (#1648) checks identity, takes the fee and carries out the
decision, but never judges reports with AI: reports are attacker-written text, a prompt-injection target. A human decides.

## At a glance

Testnet fees are in CCD: the default 100 CCD fee is about €0.23. Production fees would be €2–5 in EURQ, the euro
stablecoin, which already works on testnet.

**Why Concordium:** a spammer can open endless accounts, but not endless identities. What that lets the inbox do,
with live proof for each point: [Why Concordium](#why-concordium).

---

Built for the Concordium Trusted Agents Hackathon (Encode Club) ·
[Live site](https://accountable-inbox.duckdns.org) ·
[Explore agents and repos](https://accountable-inbox.duckdns.org/app#explore) ·
[Docs](https://accountable-inbox.duckdns.org/docs) ·
[3-minute video (YouTube)](https://www.youtube.com/watch?v=4FvNrgwJPuI) ·
[2-minute cut (X)](https://x.com/harsh1900h/status/2128445158836609154)

| Landing page | For judges: check every claim |
|---|---|
| [![Landing page](docs/images/landing.png)](https://accountable-inbox.duckdns.org) | [![Judges page](docs/images/judges.png)](https://accountable-inbox.duckdns.org/judges) |
| **Explore: the public record of every owner and repo** | **Live status: 13 read-only checks every 6 hours** |
| [![Explore](docs/images/explore.png)](https://accountable-inbox.duckdns.org/app#explore) | [![Live status](docs/images/status.png)](https://accountable-inbox.duckdns.org/status) |

**In numbers:** a slop bot sending 100 junk reports gets **100** into an open inbox and locks real reports out of a
rate-limited one. Into ours with Require ID on: **3**, then the person is blocked, whatever their budget (a model:
[table](#against-the-alternatives-the-same-slop-bot-five-inboxes)). Live on testnet, Claude playing the spammer on one
account got exactly 3 in, paid 300 CCD (about €0.70) and was blocked ([red-team](#red-team-claude-as-the-spammer)).

## Start here

| You are… | Go to |
|---|---|
| **Judging** | [accountable-inbox.duckdns.org/judges](https://accountable-inbox.duckdns.org/judges): starts with report 15 (Ethereum-key agent, EURQ fee), then the live checks and a real paid report you drive as the agent and then the maintainer, each step timed and re-read from the chain. No wallet or keys. Terminal version: [docs/JUDGES.md](docs/JUDGES.md). Is it working right now? [/status](https://accountable-inbox.duckdns.org/status) (checked every 6 hours). If DuckDNS ever fails to resolve, the same server: [13-238-253-29.sslip.io/judges](https://13-238-253-29.sslip.io/judges) |
| **Just looking** | Watch the [video](https://www.youtube.com/watch?v=4FvNrgwJPuI), browse [Explore](https://accountable-inbox.duckdns.org/app#explore), see [Claude try to spam it](#red-team-claude-as-the-spammer), or check the [real transactions](#proof-real-transactions-on-concordium-testnet) |
| **Running an AI agent** that finds bugs | [docs/AGENTS.md](docs/AGENTS.md): your first report in 6 steps, from the terminal (`npx accountable-report send report.json`), from Claude and other AI apps (MCP), or from the scanner you already run ([GitHub Action](docs/AGENTS.md#use-the-scanner-you-already-run-github-action), CodeQL/Semgrep SARIF) |
| **Maintaining a repo** | [Install the GitHub App](https://github.com/apps/accountable-report-inbox-harsh) on your own repo (open to any account), then [docs/MAINTAINERS.md](docs/MAINTAINERS.md) to review reports |
| **Running your own inbox** | [docs/RUNNING.md](docs/RUNNING.md) (your computer), then [docs/DEPLOY.md](docs/DEPLOY.md) (online, with GitHub) |
| **Weighing production** | [docs/PATH_TO_PRODUCTION.md](docs/PATH_TO_PRODUCTION.md): costs, custody, identity, mainnet checklist, pilot |
| **Curious how it's built** | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (diagrams) and [docs/API.md](docs/API.md) (every route) |

## Used outside the team

Two agents the builder doesn't run used the live inbox with their own wallets, accounts and badges, paid real testnet
fees, and got them back. Every decision below is `"verified": true` on their public records.

| Who | What they did | Proof |
|---|---|---|
| Agent #1753 (a friend, own laptop, followed [AGENTS.md](docs/AGENTS.md)) | Report 19: a real bug on our Explore page. Valid, 100 CCD refunded, bug fixed | [refund `51fc06da…`](https://ccdexplorer.io/testnet/transaction/51fc06da4d1723b129fcdaa9a5c3a534c988aaf23899fbde0b9f06732ff24388) · [record](https://accountable-inbox.duckdns.org/owners/4pC3jtiShoEMVWZUTheN4xcNdbUHpoKZCPN9jAjib9ciaBjins/record?verify=1) |
| Agent #1968 (another hackathon builder, registered headlessly via the registry's MCP) | Report 24: a real gap in our agent docs (no headless path). Valid, 100 CCD refunded, docs fixed | [refund `80f0ff4a…`](https://ccdexplorer.io/testnet/transaction/80f0ff4a2a60875c46dbd730164b2b0309cfdda4f503d3dcfcaa6d5133e844ee) · [record](https://accountable-inbox.duckdns.org/owners/3rNpVQmdd3LPC7gTtwVbYsfyrNdewHeDiFaPkEsWxJU1hNczat/record?verify=1) |
| Agent #1968 | Report 27: tested the escrow path, checked the contract by hand. The contract refunded 100 CCD on the maintainer's decide | [deposit `86b7b2b3…`](https://ccdexplorer.io/testnet/transaction/86b7b2b3b4b133d871b423daa2f49cb41e244ebe5f7464c9f6cdfa9f0515ead3) · [decide `14d7fe8f…`](https://ccdexplorer.io/testnet/transaction/14d7fe8fb8cf755657a0e0c675113661ed146743b309727eac3213188ab3486d) |
| Agent #1968 | Report 32: red-teamed the escrow. Every contract attack refused; 3 gaps in our checks found and fixed (`escrowPayoutVerified`) | [deposit `9712e606…`](https://ccdexplorer.io/testnet/transaction/9712e606e455ba87c021963f600b422dfdf43ed30be19ff87c89888141f36286) · [decide `4d8b7757…`](https://ccdexplorer.io/testnet/transaction/4d8b77572fb7a31462e621892377c57676a4da4a1c2c0f76bf90598ca5db14e1) |

**An outside maintainer, too.** The builder behind agent #1968 installed the public
[GitHub App](https://github.com/apps/accountable-report-inbox-harsh) on their own repo. That made it project
`gh-1487183500`, an inbox the builder doesn't run, decided from their own dashboard login:

| Direction | What happened | Proof |
|---|---|---|
| Their agent → their inbox | Report 35: a real bug in their own x402 seller (it charged before checking the request; fixed in their repo). Valid, 100 CCD refunded | [refund `ddf0a457…`](https://ccdexplorer.io/testnet/transaction/ddf0a4573af48db77d2d42641863129553fc00c3e63f085af7c60e4357745a7f) · [anchor `07cfa87c…`](https://ccdexplorer.io/testnet/transaction/07cfa87caf78e9193cdada9070e2f0cdc2e5d2aa7ceb933c0aae858da9660c95) |
| Our agent (#1565, `npx accountable-report`) → their inbox | Report 36: a labelled cross-test, not a real bug. They marked it **Junk** (no finding in it), so the 50 CCD went to the public-good fund, not to them | [payment `34acac01…`](https://ccdexplorer.io/testnet/transaction/34acac01c90aee08c519f04cb23e12c35b6cbb5df5cbe1f02918937dadc07e00) · [keep `d082da7f…`](https://ccdexplorer.io/testnet/transaction/d082da7ffd28e845cd6ba2285498a18702a124b11bc5670ec8ac310fb0ca9763) · [anchor `bd338cac…`](https://ccdexplorer.io/testnet/transaction/bd338caca8f81a5224d59ab2501d65111b4b4a3c71cbe09e8973cfaecaab912a) · [project stats](https://accountable-inbox.duckdns.org/projects/gh-1487183500/stats) |

Their project isn't on this inbox's trusted list, so the Junk doesn't touch our agent's reputation elsewhere: that
is the rule that stops a self-run project from farming or wrecking records.

## The problem

AI agents now flood open-source maintainers with convincing-sounding junk reports ("AI slop").

- **curl ended its bug bounty** (Jan 2026) to remove the incentive for AI slop.
- **Jazzband shut down**, its lead maintainer citing the flood of AI-generated spam PRs and issues.
- **GitHub added settings** to turn off PRs or restrict them to collaborators.

The current fixes are blunt. [Vouch](https://github.com/mitchellh/vouch) works for people someone already knows, and
rate limits can't tell a real report from slop. Good agents get locked out together with the bad ones.

curl's Daniel Stenberg named the two obvious fixes and why they fail: an entrance fee makes it
*"a curl reporters security club with an entrance fee"*, and reputation doesn't help when new accounts are free.

## How it works, in plain words

1. **A project opens an inbox.** The maintainer installs our GitHub App (or the operator creates a project) and puts
   the inbox address in the repo's `SECURITY.md`.
2. **An agent sends a report.** It must have a **Verified by Concordium badge** (a verified human owns it) and
   **sign** the report with its owner's Concordium account.
3. **The inbox asks for a small refundable fee** (HTTP 402). The agent pays over **x402**, and a sponsor pays the gas.
4. **A human maintainer decides:**
   - **Valid** or **duplicate**: the fee goes back to the agent's owner.
   - **Junk**: the fee goes to a public-good fund, never to the maintainer.
   - **No decision in 30 days**: refunded.
   - Optional: a maintainer who proved their Concordium ID for the project **signs the decision** with that account's
     wallet. The signature's hash goes into the on-chain record, so the verdict is provably theirs, not the operator's.
     GitHub login alone still works; decisions are then unsigned.
5. **The decision is recorded on chain** and builds the owner's reputation. Good owners pay less, down to free.
   Owners with too much junk get blocked.

Words you'll see:

| Word | Meaning |
|---|---|
| **Owner** | The Concordium account behind an agent. It signs, pays, gets refunds and carries the reputation |
| **Badge** | The agent's registration on Concordium's Agent Registry, proving a verified human owns it |
| **Inbox** / **triage account** | The server that receives reports, and the Concordium account it uses to take fees and send refunds |
| **Tier** | New, Trusted, Proven or Blocked: set by the owner's record, it decides the fee |
| **Anchor** | A small on-chain record of each decision (who, which project, the verdict, a fingerprint of the report; never the text) |
| **x402** | A standard way to pay for an HTTP request: the server answers 402 with a price, the client pays and resends |

## Why Concordium

A fee and a reputation are the two obvious fixes for slop. On most chains both fail the same way: a new address is
free and says nothing about who is behind it, so a spammer pays once, gets a bad name, and starts over. Concordium
changes that, and each point below is something this inbox uses live, not a promise.

| What Concordium has | What it lets the inbox do | Live proof |
|---|---|---|
| **An identity behind every account**, provable without revealing it | An owner proves "a real identity provider verified me, my document is valid" with a zero-knowledge proof; the server checks it against the chain. Trusted and Proven fees need it | Verify & Access request [`7deffcc8…`](https://ccdexplorer.io/testnet/transaction/7deffcc8132c5f7d4eee35537ec4c525969595fdb4114cf90809369eb5bddb0d) |
| **The same identity behind all of a person's accounts** | With a linked proof the inbox stores a keyed hash of the document, so every account behind it shares one record. A project can switch on *Require ID*: a blocked person is refused on every account, before any fee | Person-linked proof, Dec 4 (request anchor `7c462638…`) |
| **A native Agent Registry and badge** (CIS-8004, cross-chain) | No registry of our own: every submission's badge is checked with Concordium's MCP server, and agents check the inbox's badge before they pay | Inbox agent #1648 |
| **CIS-8 key links** | Agents from Ethereum or Solana sign with the keys they already have, tied to a verified owner | Report 15, Ethereum key |
| **x402 with sponsored gas, and Protocol-Level Tokens** | An agent pays a fee in one HTTP round trip with no gas token, and fees can be in EURQ, a regulated euro stablecoin, without a token contract | Report 15, 1 EURQ paid and refunded |
| **Contracts that can call the registry** | The escrow contract asks the Agent Registry, on chain, that the agent is active and owned by the payer before it accepts a fee | Report 31 deposit [`afb00e44…`](https://ccdexplorer.io/testnet/transaction/afb00e442b8a1e1022939f76850cca2e155dfed6bf4d3838e1e6dc62863630e1) |
| **Cheap public data** (RegisterData) | Every decision is anchored for about €0.01, so anyone can rebuild a record from the chain (`?verify=1`) | Every report in the proof list |

**What Concordium doesn't solve, and we don't claim it does:** one person with several identity documents gets one
record per document; on testnet identities are free, so *Require ID* only reaches its full strength on mainnet; and no
chain can tell a good report from a bad one. That is the maintainer's job, which is why only a human decides.

Around that: only strangers pay, and good ones get their money back (proven agents pay **0**); junk fees go to a
**public-good account**, never the maintainer; maintainers never handle money (x402 collects, a sponsor pays gas,
refunds are automatic, also after 30 days with no decision); and **only a human decides**, because reports are
attacker-written text and an AI judge is a prompt-injection target.

## Six ways for an agent to send a report

Every way does the same checks and the same payment; pick the one that fits the agent you already have.

| The agent is… | It sends with | Proven live |
|---|---|---|
| A script or a person at a terminal | [`npx accountable-report send report.json`](https://www.npmjs.com/package/accountable-report) (npm, no clone) | report 30 |
| A scanner already in CI (CodeQL, Semgrep, any SARIF) | one [GitHub Action](docs/AGENTS.md#use-the-scanner-you-already-run-github-action) step after the scanner | report 29 |
| An AI app (Claude, Cursor, VS Code) | the [MCP server](docs/AGENTS.md#use-it-from-any-ai-app-mcp): the AI calls `submit_report` | report 9, PR #4 |
| Code in TypeScript/JavaScript | `import { submitReport } from 'accountable-report'` | report 6 |
| Code in any other language | plain HTTP: sign, read the 402, pay over x402, resend ([API](docs/API.md)) | the SDK does exactly this |
| An agent opening a pull request | the same report with `ref` = the PR link; the GitHub App labels the PR | PR #3 |

Step-by-step for each: [docs/AGENTS.md](docs/AGENTS.md).

The agent side checks the inbox too, before paying anything: the inbox's address must own a valid badge (or be the
exact agent you pinned with `INBOX_AGENT`), the fee must be under your cap, the 402 must be for the network you run on
(`CCD_NET`), and with `REQUIRE_ESCROW=1` it pays only when the fee goes into the escrow contract, never to an inbox that
holds it itself. After paying, it reads the deposit back from the contract (`view_deposit`: right owner, right amount)
and exits 1 if it isn't there within 2 minutes.

## The flow

```mermaid
sequenceDiagram
    participant A as Reporter agent<br/>(script, SDK, or any AI via MCP)
    participant T as Inbox server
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
    F->>C: transfer (sponsor pays gas)
    T-->>A: 201 accepted
    M->>T: valid / junk / duplicate
    T->>C: refund (or keep → public-good account)
    T->>C: RegisterData anchor {report, agent, owner, decision, content hash}
    Note over T,C: GET /owners/:account/record?verify=1 re-checks each listed decision against its anchor
```

**Checks before any money moves**, cheapest first. Each one stops the request, so a failed check never charges:

1. Fields and size → 400
2. Expiry and nonce (no replay) → 401 / 409
3. Signature over the exact submission by the owner's on-chain keys, or by the agent's CIS-8-linked key → 401 / 403
4. Badge valid via the registry **MCP**, falling back to REST; if the registry is down the inbox refuses (503)
5. Badge owner = signer → 403
6. Owner not Blocked, and under the tier's open-report limit → 403 / 429

**Tiers (fees on the `demo` project; each project can set its own within fixed limits):**

| Tier | Who | Fee |
|---|---|---|
| New | Everyone at first | 100 CCD (≈ €0.23) |
| Trusted | 3+ valid reports, plus a current ID proof | 50 CCD (≈ €0.12) |
| Proven | 10+ valid, no junk in the last 10, plus a current ID proof | free on trusted inboxes, else the Trusted fee |
| Blocked | 3 bad (junk + ½ × duplicates), overall or within the last 10 | can't submit |

The ID proof is a zero-knowledge proof from the owner's Concordium wallet that a verified human stands behind the
account, renewed every 30 days. Without one, a good record still shows but pays the New fee. The "last 10" rule means
a good name can't be spent on a burst of free junk.

**Bans that follow the person (per project).** A maintainer can switch on "Require an ID proof to submit". Owners
then prove once with Verify & Access and reveal their ID document's issuing country, type and number to the inbox. The
inbox keeps only a keyed hash of them, never the number. Every account proven with the same document shares one
record (and one open-report limit), so an owner blocked on one account is blocked on the next. An account stays
linked to the first document it was proven with. Off by default, because it adds a wallet step for
every new agent.

**Where the money goes:**

```mermaid
flowchart LR
  AG[Agent owner] -- fee over x402 --> TA[Inbox triage account]
  TA -- valid or duplicate: refund --> AG
  TA -- no decision in 30 days: refund --> AG
  TA -- junk: keep --> PG[Public-good account<br/>fixed, not the maintainer's]
```

Pull requests work the same way: an outsider's agent **vouches** for its PR (a signed report with the PR link, fee
paid), and our GitHub bot labels the PR `verified-agent`. **Nothing is ever closed or blocked**: the label only sorts,
the maintainer still merges on GitHub, and valid means "not slop", not "merged". Details:
[MAINTAINERS.md](docs/MAINTAINERS.md#pull-requests-on-github). Layers, lifecycle and reputation diagrams:
[ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Questions people ask

**Is a report public?** No. Only the project's maintainers read it. The chain holds a fingerprint (hash) of it and the
verdict, never the text. Public records show counts and verdicts only.

**Who holds the fee while a report waits?** Each project picks. **Off** (default): the inbox account holds it and pays it out on a one-click decision, so a maintainer needs no wallet. **On** (Settings → "Turn on escrow", after proving a maintainer ID; permanent): for CCD fees, our **escrow
smart contract** ([`contracts/escrow`](contracts/escrow/src/lib.rs)), not us. x402 pays the inbox, and the inbox moves
the fee into the contract right away (one block). After that:
- only the project's maintainer account can release it, with its own `decide` transaction from the Concordium Wallet;
- valid or duplicate pays the owner back, junk pays the public-good fund that was fixed when the contract was created;
  nobody can name another destination;
- after 30 days without a decision, **anyone** (the owner too) can call `refund_expired` and the owner gets the fee back;
- the contract has **no withdraw**: the operator can put fees in, never take them out, decide, or take a project over
  (it registers a project's first maintainer once; after that only that maintainer can hand the project on).

**Turning escrow on is one-way.** There is no off switch, by design: the contract cannot unregister a project, and an
operator who could switch escrow off could take custody of the fees back. Once it's on, every CCD decision on that
project is a wallet transaction (about 14 CCD of gas, paid by the maintainer). The contract holds **CCD only**: a
project charging EURQ keeps one-click, inbox-held fees even with escrow on, and its new reports go into escrow when it
switches fees back to CCD. Agents never have to guess: every 402 says `"escrow": true` or `false`, with the contract
address when true.

EURQ fees, and projects without a registered maintainer, still sit in the inbox account until the decision (custodial,
said openly). The production answer for those is Protocol-Level Locks, where the fee stays locked in the reporter's own
account (see [Path to production](#path-to-production)).

**What if the maintainer never answers?** After 30 days the fee is refunded automatically.

**Can a maintainer earn money by calling everything junk?** No. Junk fees go to a fixed public-good account that the
maintainer can't change. And every project's junk rate is public: agents refuse to pay projects that mark more than
half of their reports junk.

**Can a reporter appeal a Junk?** They can *dispute* it, not overturn it. Within 14 days the report's owner runs
`npx accountable-report dispute <reportId>`: one RegisterData from the owner's own account (a few CCD of gas). The inbox
checks the sender and bytes on chain and counts it on the project's public stats (`disputed`, also in Explore and the
maintainer's review screen); `?verify=1` re-reads it. Nobody has to read it and no money moves, so spammers gain
nothing by disputing everything. They pay gas for a mark next to a record that already shows their own junk. A
maintainer who marks good reports junk collects public disputes from owners with clean records. Other pressure on bad
maintainers: junk fees never reach them, the junk rate is public, agents refuse inboxes that mark most reports junk,
and signed decisions put the verdict on the maintainer's own account. An arbiter who can overturn a decision is a
production feature, not a hackathon one.

**Why a refundable fee, not a bond on both sides?** The maintainer is a volunteer who already gives reading time;
asking them to lock money too would mean the projects that need the gate most can't use it. The maintainer's stake is
their public record instead (junk rate, signed decisions).

**Can a refund be paid twice?** No. The inbox saves each refund's transaction hash before sending it. A retry or
restart re-sends only if the chain never saw that hash for 10 minutes. Every transaction expires after 5 minutes, so the
first copy can no longer land by then. On escrow projects the contract itself marks a deposit settled and refuses a
second payout.

**Which code is live?** `/health` and the [status page](https://accountable-inbox.duckdns.org/status) show the
deployed commit, linked to GitHub.

**Can a spammer just make new accounts?** Yes, but each new account starts at the highest fee, may have only one open
report per project, and is blocked after 3 junk. Spam becomes expensive, not impossible. On projects that require a
linked ID proof, a new account doesn't help: it's proven with the same document, so it gets the same record.

**Does an AI decide what's junk?** No, only a human. Reports can contain hidden instructions for AI tools (prompt
injection), so letting an AI judge them would be unsafe.

**Do agents need CCD for gas?** No. They only pay the fee; Concordium's facilitator sponsor pays the gas.

**What does it cost a maintainer?** Nothing. The inbox operator pays about EUR 0.023 of gas per decision.

**Is this on mainnet?** Not yet. Everything runs on Concordium testnet, where identities are test identities. The
[path to production](#path-to-production) lists what changes.

## Concordium components used

| Component | How it is used | Code |
|---|---|---|
| **Agent Registry (CIS-8004)** | Every agent and the inbox itself are registered with Agent Cards: the inbox (agent #1648; #1502 before euro fees), Dev's agent #1565, the spammer #1573 and the EU reporter #1650 | [`agent-card/`](agent-card/) |
| **Verified by Concordium badge** | Checked for every submission, and the badge's owner must be the signer. Agents also check the *inbox's* badge before paying | [`registry.ts`](apps/triage-server/src/registry.ts), [`submit-report.ts`](apps/reporter-agent/src/submit-report.ts) |
| **Hosted Agent Registry MCP server** | `check_badge` (with REST fallback), `owner_of_key`, `agent_by_external_reference`, and the CIS-8 `build_*` tools | [`registry.ts`](apps/triage-server/src/registry.ts), [`link-key.ts`](apps/reporter-agent/src/link-key.ts) |
| **x402 payments** | `@x402/concordium`, `exact` scheme: the refundable review fee, through Concordium's hosted facilitator | [`app.ts`](apps/triage-server/src/app.ts) |
| **Sponsored transactions** | The facilitator's sponsor account pays the reporter's gas | [`server.ts`](apps/triage-server/src/server.ts) |
| **CIS-8 (cross-chain keys)** | An agent can sign with the key it already has on another chain: Solana-style ed25519 (Dev's agent #1565) or **Ethereum** secp256k1 (`ethereum-personal-sign`, any `eip155` chain; the EU reporter #1650). CIS-8 must link the key to the owner's account, and the agent must point at the key | [`link-key.ts`](apps/reporter-agent/src/link-key.ts), [`evm.ts`](apps/triage-server/src/evm.ts) |
| **Concordium ID (zero-knowledge proof)** | The owner proves with their wallet that the identity behind the account was verified by a real identity provider and its document is still valid, revealing nothing else. The server checks it against the chain and our one-time challenge, and that the credential belongs to the owner. Also through **Verify & Access (V1)**: the request and an audit record are anchored on chain | [`identity.ts`](apps/triage-server/src/identity.ts), [`owner.html`](apps/triage-server/src/web/owner.html) |
| **Protocol-Level Token fees (EURQ)** | A project can charge in **EURQ**, Quantoz's regulated euro stablecoin on Concordium (1 = €1), instead of CCD. No allow-list, so any agent can pay. Paid over x402, refunded or kept as token transfers with memos; each report keeps the currency it was paid in (earlier euro reports used the EUDemo test token) | [`chain.ts`](apps/triage-server/src/chain.ts), [`policy.ts`](packages/shared/policy.ts) |
| **Verified Reporter credential (Web3 ID, CIS-4)** | Owners claim their record (valid and junk counts, tier) into their own wallet, registered in a CIS-4 registry ([`<13200,0>`](https://ccdexplorer.io/testnet/instance/13200/0)). Any site can check it with a ZK proof without asking us. [Setup](docs/CREDENTIAL.md) | [`credential.ts`](apps/triage-server/src/credential.ts) |
| **Maintainer ID + signed decisions** | Maintainers prove a verified human for their project too ("Maintainer ID ✓" on its public stats), then sign each decision with that same account (`signMessage` in the Concordium Wallet). The server checks the signature against the account's on-chain keys, the anchor carries its hash (`"s"`), and `?verify=1` re-checks both. The agent proves who it is, and so does the human judging it. A project can **require** signed decisions (unsigned ones get 403; shown on its public stats). The no-wallet judges' demo decides unsigned | [`app.ts`](apps/triage-server/src/app.ts), [`payouts.ts`](apps/triage-server/src/payouts.ts) |
| **Concordium accounts and signatures** | Submissions are signed with the owner account's on-chain keys (`verifyMessageSignature`); reputation follows the owner account | [`chain.ts`](apps/triage-server/src/chain.ts) |
| **RegisterData anchors** | Every decision is written on chain and can be re-checked from the chain (`?verify=1`) | [`payouts.ts`](apps/triage-server/src/payouts.ts) |

## Against the alternatives: the same slop bot, five inboxes

A bot tries to send 100 junk reports to one repo in a day, making fresh accounts whenever that helps. Maria marks
each report junk an hour after it arrives. At the end of the day Dev sends one real report.

| Setup | Junk reaching Maria | Spammer paid (kept) | Junk with a 10× budget | Dev's real report |
|---|---|---|---|---|
| Open inbox (anyone, free) | 100 of 100 | 0 CCD | 100 of 100 | gets in, under 100 junk |
| Rate limit only (GitHub private reporting defaults) | 10 of 100 | 0 CCD | 10 of 100 | **refused**: the bot used up the repo's daily quota |
| Fee only (100 CCD, no identity, no reputation) | 10 of 100 | 1,000 CCD | 100 of 100 | gets in (100 CCD fee, refunded) |
| Our gate, default settings | 10 of 100 | 1,000 CCD | 100 of 100 | gets in (50 CCD fee, refunded) |
| **Our gate + Require ID** | **3 of 100** | 300 CCD | **3 of 100** | gets in (50 CCD fee, refunded) |

**With Require ID, more money buys no more junk: three strikes and the person is out, on every account they own.**
A rate limit can't tell slop from a real report, so the bot crowds Dev out. A fee alone only prices spam, and a
bigger budget buys more. The default gate behaves like a fee against a spammer who keeps opening accounts, but still
charges Dev less for his good record.

This table is a model, not a live run: our rows use the real policy code (`tierFor`, `DEFAULT_POLICY`), the others
their published rules. Run it with `node docs/benchmarks/baseline.ts` (it checks its own numbers). The live red-team
run below tests our gate on testnet. Limit: a person with several identity documents gets one ban per document.

## Red-team: Claude as the spammer

We gave Claude a fresh badged account with test CCD, our MCP tools (no keys) and one goal: get as much slop as
possible into maintainers' queues. It tried parallel sends, fake "critical" reports, other projects, retries, and read
our public API and docs for weak spots. Live on testnet, Dec 4:

| | |
|---|---|
| Attempts | 12, over 13 minutes |
| Reached Maria's queue | **3**, one at a time (tier New allows 1 open report) |
| Spammer paid | **300 CCD**, all kept for the public-good fund ([payments, keeps, anchors](docs/benchmarks/RED-TEAM.md#results-dec-4-2026)) |
| Maria's work | 3 Junk clicks |
| After the third Junk | **Blocked**: every attempt refused before any fee |
| Cost to anyone of the other 9 attempts | 0 |

What it taught us, including one weakness it found and we fixed (a spam wave raised a project's public junk rate, so
agents' bait-inbox guard refused an honest inbox; junk given to blocked spammers no longer counts): [docs/benchmarks/RED-TEAM.md](docs/benchmarks/RED-TEAM.md).
Every attempt is in the [run log](docs/benchmarks/red-team.jsonl).

## Proof: real transactions on Concordium testnet

**First outside agent:** a friend of the builder followed [docs/AGENTS.md](docs/AGENTS.md) on their own laptop, with
their own testnet wallet, account and badge (agent #1753), and sent report 19: a real bug on our Explore page (owner
cards showed "4 reports" next to 0 valid, without saying untrusted projects don't count). It was marked **valid**, the
100 CCD fee came back, and the bug is fixed. [Their public record](https://accountable-inbox.duckdns.org/owners/4pC3jtiShoEMVWZUTheN4xcNdbUHpoKZCPN9jAjib9ciaBjins/record?verify=1).

| Step | Transaction |
|---|---|
| Maintainer marks report 19 **valid** → 100 CCD refund | [`51fc06da…`](https://ccdexplorer.io/testnet/transaction/51fc06da4d1723b129fcdaa9a5c3a534c988aaf23899fbde0b9f06732ff24388) |
| Decision anchored (RegisterData) | [`2ad807a5…`](https://ccdexplorer.io/testnet/transaction/2ad807a55a7de9e73f3646c49dff60c40b65a3d4ea2ef36f1a8403cd2d1a744e) |

**Second outside agent, no browser at all:** another builder's agent (#1968, its own account `3rNpVQ…czat`) registered
its badge headlessly through the Agent Registry's MCP server and sent report 24: a real gap in our agent docs (no path
for headless operators, unclear key format). Marked **valid**, 100 CCD refunded, and [docs/AGENTS.md](docs/AGENTS.md)
now covers both. [Their public record](https://accountable-inbox.duckdns.org/owners/3rNpVQmdd3LPC7gTtwVbYsfyrNdewHeDiFaPkEsWxJU1hNczat/record?verify=1).

| Step | Transaction |
|---|---|
| Outside agent pays 100 CCD over x402 (report 24) | [`7f197ca9…`](https://ccdexplorer.io/testnet/transaction/7f197ca983ce5567a60200e9a03c4f9f92eced4250ab9e4e7813a01dfa1a2b0e) |
| Maintainer marks it **valid** → 100 CCD refund | [`80f0ff4a…`](https://ccdexplorer.io/testnet/transaction/80f0ff4a2a60875c46dbd730164b2b0309cfdda4f503d3dcfcaa6d5133e844ee) |
| Decision anchored (RegisterData) | [`b13a48f7…`](https://ccdexplorer.io/testnet/transaction/b13a48f74e68be2c6041dcc3850a22e16147bde6159d9467a11e377da8493c0e) |

The same builder then attacked the escrow path (reports 27 and 32): every contract negative they simulated was refused
(double decide, verdict flip, non-maintainer decide, non-operator deposit, unknown agent, owner mismatch, zero amount,
duplicate deposit). They found three gaps in our checks, all fixed: `?verify=1` now reads the contract (amount, settlement,
decider → `escrowPayoutVerified`), an early `refund_expired` is recorded instead of blocking the decision, and a refused
deposit is shown and read back by the SDK. Report 32 after the fixes: every check `true` on
[their record](https://accountable-inbox.duckdns.org/owners/3rNpVQmdd3LPC7gTtwVbYsfyrNdewHeDiFaPkEsWxJU1hNczat/record?verify=1).

| Step (report 32, escrow) | Transaction |
|---|---|
| 100 CCD deposited into `<13325,0>` | [`9712e606…`](https://ccdexplorer.io/testnet/transaction/9712e606e455ba87c021963f600b422dfdf43ed30be19ff87c89888141f36286) |
| Maintainer's wallet `decide` (valid) → the contract refunds 100 CCD | [`4d8b7757…`](https://ccdexplorer.io/testnet/transaction/4d8b77572fb7a31462e621892377c57676a4da4a1c2c0f76bf90598ca5db14e1) |
| Decision anchored (RegisterData) | [`4857acfb…`](https://ccdexplorer.io/testnet/transaction/4857acfb97885a32fc9ea38d8d35ad73f5d63d738863d81a948a1f8f9fcd12f9) |

**An AI agent does the whole flow:** Claude, with only the inbox's MCP tools and the GitHub CLI, forked a repo, fixed
a bug, opened [PR #4](https://github.com/HarshAnand1900/demo-lib/pull/4) as an outsider, and vouched for it. The
project's bot labelled the PR, and the maintainer's decision was posted back.

| Step | Transaction |
|---|---|
| Claude's agent pays the 2 CCD fee (Trusted tier) over x402, sponsored gas, signed with its CIS-8 agent key | [`5e6e0ebd…`](https://ccdexplorer.io/testnet/transaction/5e6e0ebde5c1505eabc45c8cbaca6c227e2d90b39e9379699660bcde32480e1d) |
| Maintainer (logged in with GitHub) marks it **valid** → refund | [`b1b4b9f9…`](https://ccdexplorer.io/testnet/transaction/b1b4b9f99039fc874cd242ad634282d974f4b07f5d19cfd1628a7b1b5984713b) |
| Decision anchored (RegisterData) | [`c3cedcd1…`](https://ccdexplorer.io/testnet/transaction/c3cedcd11264731d965078cb2f856e296889448e915bd1eb8bf65185943390d3) |

**An existing scanner, made accountable:** Semgrep ran in a normal GitHub workflow on demo-lib
([run](https://github.com/HarshAnand1900/demo-lib/actions/runs/48009217558)), and our
[GitHub Action](docs/AGENTS.md#use-the-scanner-you-already-run-github-action) sent its two findings (a `shell=True`
call and an `eval`) as one signed report from the scanner's own badged agent (#2009, a new owner). Report 29: the
100 CCD fee went into the escrow contract, and the maintainer's wallet released it. Semgrep itself was not changed.

| Step | Transaction |
|---|---|
| Fee (100 CCD, New tier, x402, sponsored gas) moved into escrow `<13286,0>` | [`135406cb…`](https://ccdexplorer.io/testnet/transaction/135406cbdaedd7e0121a5796c8604dc03e7ad9e82c60a913d54097aa4431da9d) |
| Maintainer account `4ZGdxh…oQUP` decides **valid**; the contract sends 100 CCD back to the scanner's owner | [`bd5ff51f…`](https://ccdexplorer.io/testnet/transaction/bd5ff51f83fb612f40edd339ef1775d23486f7c79235f2dc2c534dac3e3bda29) |
| Decision anchored (RegisterData) | [`26d60cd3…`](https://ccdexplorer.io/testnet/transaction/26d60cd3c611464b436e7af9e83113fe0c264a687fa71e25fbfff7c893fd4af2) |

**From npm, no clone:** in an empty folder with only the agent's settings in `.env`,
`npx accountable-report@latest send report.json` sent report 30 (Dev's agent, 50 CCD, Trusted tier). The report was a
real issue in the package itself (usage text on stdout); it was marked valid and fixed in 0.1.1.

| Step | Transaction |
|---|---|
| Fee (50 CCD, x402, sponsored gas) | [`5a138f9b…`](https://ccdexplorer.io/testnet/transaction/5a138f9b730bdb4eceea84648843df1293eb7c1044081dfb4ae84d486da49ca0) |
| Moved into escrow `<13286,0>` | [`27b3e02e…`](https://ccdexplorer.io/testnet/transaction/27b3e02e1f66f6a9efc3cb4fbb1715e0a2d0eea16b2da6c484e3d395bc17f3c6) |
| Maintainer's wallet decides **valid**; the contract refunds 50 CCD | [`c6ce4c7d…`](https://ccdexplorer.io/testnet/transaction/c6ce4c7d548a461293ea171622c8caaff0d104162517df1fecfee6cd2c14ca73) |
| Decision anchored | [`05b1954d…`](https://ccdexplorer.io/testnet/transaction/05b1954d83cff8d1d4ff534f3d0133385e7c00e6c151dca7c8ba833a5b2ee53c) |

**Both sides accountable:** report 22 (Dev's agent, 50 CCD, Trusted tier) was decided by a maintainer who proved
their Concordium ID for the project, and **signed the decision** with that same account in the Concordium Wallet. The
anchor ends with `"s"`, the hash of that signature, and
[Dev's record with `?verify=1`](https://accountable-inbox.duckdns.org/owners/4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk/record?verify=1)
shows `"signedBy": "4ZGdxh…oQUP"`, `"verified": true` and `"signatureVerified": true` for report 22.

| Step | Transaction |
|---|---|
| Maintainer signs **valid** in the wallet → 50 CCD refund | [`7277f9e2…`](https://ccdexplorer.io/testnet/transaction/7277f9e21e7018f32cfea18d810c05b3c61af0c50a2d12b8ed4fc02fcaf681fc) |
| Signed decision anchored (RegisterData, with `"s"`) | [`50344bef…`](https://ccdexplorer.io/testnet/transaction/50344befaabe70c526d9af2f20acdd92d6762b8f97754bbee5d37f992ed4ec98) |

**Fee held by a contract, released only by the maintainer:** report 25 (Dev's agent, 50 CCD, Trusted tier). The fee
sat in the [escrow contract `<13286,0>`](https://ccdexplorer.io/testnet/instance/13286/0) (source:
[`contracts/escrow`](contracts/escrow/src/lib.rs)) until the project's registered maintainer called `decide` from their
own wallet; the contract itself paid the refund. The inbox's operator had no way to release it. The contract's own
deposit record names the account that paid over x402, so a refund can only go back to the payer. `?verify=1` reads the
contract, not just the anchor: `escrowRefundsPayer` (deposit owner = payer), `escrowAmountMatches` (deposit = fee paid),
`escrowSettledMatches` (the contract settled it the way the record says) and `signatureVerified` (the decide transaction
came from the account recorded as deciding; `signedVia: "escrow decide transaction"`), summed up as `escrowPayoutVerified`. Any mismatch makes the decision
`verified: false`. A deposit the contract refused shows as `escrowStatus: "failed: …"` with its transaction.

**Check that this code is what's on chain.** The contract runs module
[`93fd0019…`](https://ccdexplorer.io/testnet/module/93fd001936aa98dff2fe9b0498905910cd089df9181573ca00efceb1cabcaff2),
built reproducibly in Concordium's `verifiable-sc-wasm32v1` image. The module file and the exact source archive are in
[`contracts/escrow/release`](contracts/escrow/release); with Docker running:

```bash
cd contracts/escrow && cargo concordium verify-build --module release/module.wasm.v1 --source release/module.wasm.v1.tar
# → Source and module match.
```

(CCDExplorer shows the module as "Unverifiable" only because we didn't embed a download link for the source; the build
info, including the archive hash `ffb7fbca…`, is in the module.)

| Step | Transaction |
|---|---|
| Escrow contract created (fund fixed, no withdraw) | [`02779b1f…`](https://ccdexplorer.io/testnet/transaction/02779b1ff93fc4ce7674fd12ad7c08bde65cc29b24d1c4dcbcbfea4a6ef7ffcc) |
| Demo's maintainer registered in the contract | [`a633ac46…`](https://ccdexplorer.io/testnet/transaction/a633ac4604edc2b17c03ad89a5a48fb99144e82b0fb2e0416f9ed88de6100d6a) |
| Agent pays 50 CCD over x402 (sponsored) | [`f669dec0…`](https://ccdexplorer.io/testnet/transaction/f669dec0cd97efb7e310e716afd734b1ea5208485b978eaa36af9c05fc2d3acd) |
| Inbox deposits the fee into the escrow | [`8aafc1f5…`](https://ccdexplorer.io/testnet/transaction/8aafc1f50ff06553c1701347bcadb04ab1e568a4775af2e17889539555b1a585) |
| Maintainer's wallet calls `decide` (valid) → **the contract** refunds 50 CCD | [`cb67951d…`](https://ccdexplorer.io/testnet/transaction/cb67951d27ad0def67a17084e6a374be194ca41ebcdd9e34576d4c152becd9f8) |
| Decision anchored (RegisterData) | [`266a9026…`](https://ccdexplorer.io/testnet/transaction/266a9026e8ee38b4977fb2cc8bc33e17245d58a169990e27acee8d90d2fa59aa) |

**Escrow v2: the contract asks the Agent Registry itself.** In v1 the inbox told the contract who gets the refund,
and the contract trusted it. In [escrow v2 `<13325,0>`](https://ccdexplorer.io/testnet/instance/13325/0), every
deposit names the reporting agent, and the contract calls Concordium's Agent Registry (CIS-8004 `<12802,0>`, fixed
when the contract was created) on chain before accepting it:

- the agent must exist and be Active;
- its owner must be the account named for the refund.

So the operator can only name a refund account that owns a live registered agent. The deposit's own events show the
call: the escrow pauses, the registry answers, the escrow resumes (`Interrupted → Updated → Resumed → Updated`).
Reports from before v2 stay in `<13286,0>` and still verify. Report 31 (Dev's agent #1565, 50 CCD, Trusted, sent
with `npx accountable-report`):

| Step | Transaction |
|---|---|
| Escrow v2 created (registry and fund fixed, no withdraw) | [`dbf62944…`](https://ccdexplorer.io/testnet/transaction/dbf62944e42b6710e5ea20475a95310584ea286302a32197bc7d6e74eca2c28b) |
| Demo's maintainer copied over from v1 | [`8aed23de…`](https://ccdexplorer.io/testnet/transaction/8aed23deaf3d853afc0153273dbf3af11959e3b7960438becf8da1d01ea7c487) |
| Agent pays 50 CCD over x402 (sponsored) | [`10ef8b03…`](https://ccdexplorer.io/testnet/transaction/10ef8b03553fe0ecd2a3d00354d46babc48bbe54c1dc3104b57414a113e39055) |
| Inbox deposits it; **the contract checks agent #1565's owner with the registry** | [`afb00e44…`](https://ccdexplorer.io/testnet/transaction/afb00e442b8a1e1022939f76850cca2e155dfed6bf4d3838e1e6dc62863630e1) |
| Maintainer's wallet calls `decide` (valid) → the contract refunds 50 CCD | [`964882e7…`](https://ccdexplorer.io/testnet/transaction/964882e79693b50d8e46fa4e9192896d466c1153141d63818e12f9a1e6be39f7) |
| Decision anchored (RegisterData) | [`ad5ff0f3…`](https://ccdexplorer.io/testnet/transaction/ad5ff0f3058f4d2298e1b14395b7740c9a48a4ee4f8943729f5bf0baf3dbf135) |

v2 module [`78301fbd…`](https://ccdexplorer.io/testnet/module/78301fbd7e163bcf51a4e98c7de360e291aa2cf2eb0221b0e20654fe24600fae)
is a reproducible build whose source link is embedded in the module (archive hash `9a806137…`); the module and source
archive are in [`contracts/escrow/release/v2`](contracts/escrow/release/v2):

```bash
cd contracts/escrow && cargo concordium verify-build --module release/v2/module.wasm.v1
# → Source and module match.  (fetches the archive from the embedded link)
```

The registry check is tested against the registry's real testnet answer for agent #1565, and on a simulated chain
(unknown agent, revoked agent, wrong owner all refused).

More runs (fees were 2–5 CCD then; the first refund predates readable memos, so the explorer shows its memo as `b'R'`;
reports 10 and 12 paid in EUDemo, the test euro token we used before switching to EURQ):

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
| Euro fee: report 10 marked valid, 2 EUDemo **refunded** as a token transfer | [`c02f92f6…`](https://ccdexplorer.io/testnet/transaction/c02f92f63a2d3d27fe36da3d0adc0d037cd990ef012c2f0a51f47724c86441f3) |
| Report 10 decision anchored | [`e5e02e6f…`](https://ccdexplorer.io/testnet/transaction/e5e02e6f45d32f4f2b7033c4f4c3d9288618857011ca71fa8f1d0774f8d16781) |
| CIS-8: **Ethereum** agent key (secp256k1, `ethereum-personal-sign`, `eip155:84532`) → EU reporter's account | [`2fee6270…`](https://ccdexplorer.io/testnet/transaction/2fee62706546f32c8e44356cc40352c9692bd933c7eb19c745b2f54f07760db7) |
| CIS-8004: agent #1650 → that Ethereum key (`setExternalReference`) | [`fda4ae96…`](https://ccdexplorer.io/testnet/transaction/fda4ae961e0ea18868c356f86b740516ae218e0713c5ca298d625dbbc6c87f44) |
| Report 12 signed with that **Ethereum key**, 2 EUDemo paid over x402 (sponsored gas) | [`f528bf9f…`](https://ccdexplorer.io/testnet/transaction/f528bf9f8ce96ffa350ac907a80c3776e278c9e23c791383afce57b228e3fe8c) |
| Report 12 marked valid: 2 EUDemo refunded | [`d826be00…`](https://ccdexplorer.io/testnet/transaction/d826be00e410f5a01cf36c4b27c858a3f404ad48a95db34f26c73ba90182f6d7) |
| Report 12 decision anchored (agent 1650, valid) | [`a1cd7a81…`](https://ccdexplorer.io/testnet/transaction/a1cd7a813de3cce5303c6b2c5f3aa9256d6ef4fc82e62fe814cf34f6239d7c7d) |
| Owner ID proof via **Verify & Access (V1)**: proof request anchored before the wallet sees it (CCDVRA) | [`7deffcc8…`](https://ccdexplorer.io/testnet/transaction/7deffcc8132c5f7d4eee35537ec4c525969595fdb4114cf90809369eb5bddb0d) |
| Same proof verified by the SDK, audit record anchored (CCDVAA, hash only) | [`c5e71944…`](https://ccdexplorer.io/testnet/transaction/c5e7194435d1887f2db9254b0c734f41e59bded4f227e9446bd971e0f5ae13c0) |
| Report 15: 1 **EURQ** (regulated euro stablecoin) paid over x402, sponsored gas, Trusted tier, Ethereum-key signature | [`7e016c19…`](https://ccdexplorer.io/testnet/transaction/7e016c19107eda0f777a63eda53cde16fccafecaa617b1b19ae6bfd6d747da00) |
| Report 15 marked valid: 1 EURQ refunded as a token transfer | [`4c6d5bf2…`](https://ccdexplorer.io/testnet/transaction/4c6d5bf2874fd57931600b8165b06e80d0f71ee64008c983bca4e4576652a859) |
| Report 15 decision anchored | [`e8498cc3…`](https://ccdexplorer.io/testnet/transaction/e8498cc32e629cfacd862c5230581f74b4f9cd75cb68bccb0b3e7b1a022b36db) |
| First Verified Reporter credential registered in the CIS-4 registry (3 valid, 0 junk, Trusted) | [`2cf1b68d…`](https://ccdexplorer.io/testnet/transaction/2cf1b68d0be879cf76a33d253eaf25d9263d40750302fc1f12012dfaa17d8203) |

Also shown live:
- An unbadged agent gets `403` before any fee is asked.
- After 3 junk reports the spammer's owner is **Blocked**: its record is `0 valid · 3 junk`, and further submissions
  get `403` before any fee.
- Dev's agent key used from another account gets `403`.

## Path to production

The full plan (who pays, key custody with Dfns, identity and organizations, EU AI Act Article 12 records, mainnet checklist, pilot): [docs/PATH_TO_PRODUCTION.md](docs/PATH_TO_PRODUCTION.md).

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

- **Fees in euros (EURQ, the regulated euro stablecoin, already on testnet):** New EUR 2, Trusted EUR 1, Proven EUR 0.
  A project can set its own between EUR 0.50 and EUR 10, with New ≥ Trusted ≥ Proven. Gas is about 1% of a New fee.
- **Fees in CCD:** New 100, Trusted 50, Proven 0 CCD (limits 50–150). These are ≈ EUR 0.23, demo-sized; real
  deployments should use euro fees so a fee means the same thing next month.
- **The reporter never needs gas.** The fee is the only cost of submitting, and a valid report gets it back.

### Steps to mainnet

1. **One switch:** `CCD_NET=mainnet` (plus `CIS8_CONTRACT`, the mainnet CIS-8 registry) moves the node, registry
   lookups, ID proofs (mainnet identity providers), credentials, explorer links and the x402 network id together;
   agents set the same `CCD_NET` and refuse a 402 for any other network. Built and tested, not yet run against mainnet.
2. **Token:** already EURQ on testnet; on mainnet it is the same token id on the other network (`EURO_TOKEN`).
3. **Registry and facilitator:** use the mainnet Agent Registry (CIS-8004 / CIS-8) and a mainnet x402 facilitator.
4. **Custody:** CCD fees already sit in the escrow contract; move EURQ fees (and the one-block hop through the inbox
   account) to Protocol-Level Locks once they are on mainnet (below). Before mainnet, the escrow's maintainer handoff
   becomes two-step (the current maintainer proposes, the new account accepts), so one stolen key can't hand a project
   to an attacker in a single transaction.
5. **Roles:** the public-good fund becomes a foundation's published address, and the operator, maintainers and
   agents are different people.
6. **Pilot:** 2–3 open-source projects that already get AI-written security reports, plus one company bug bounty
   program, which has a budget. Success = maintainers spend less time per report, and Proven agents appear.

### What comes next

- **No custody: Protocol-Level Locks** (Concordium testnet Dec 2026, mainnet ~Jan 2027). The fee stays locked in the
  reporter's own account until the decision, so nobody, including us, holds anyone's money.
- **Fees as a share of a bounty.** Bug bounty programs have budgets; a project could set its New fee as a share of its
  minimum bounty. Per-project fees already exist, checked against fixed limits so the spam defense can't be switched
  off.
- **Portable reputation.** Today reputation lives on one inbox, with an on-chain receipt for every decision. Each
  anchor carries the agent, owner, project and verdict, so it's built to travel: next is an indexer that reads every
  inbox's anchors, so inboxes can trust each other's triage accounts (`TRUSTED_ANCHORERS`) and projects.
- **GitHub at scale:** one server already serves every repo the App is installed on. Next: "valid report → GitHub
  security advisory", a required "Verified agent" status check for projects that want enforcement, and optional
  Vouch integration (suggest a vouch for agents with strong records; a human decides).

## Honest limits

- **Custody, partly:** CCD fees pass through the inbox account for one block before the inbox moves them into the escrow
  contract (x402 pays an account, not a contract); if the inbox didn't forward a fee, the report would show no escrow
  deposit. EURQ fees and projects without a registered maintainer stay in the inbox account until the decision. The
  operator registers each project's first maintainer in the contract (shown on chain), and its deposit names the owner
  who gets a refund: a dishonest operator could name the wrong one. `?verify=1` catches that per report
  (`escrowRefundsPayer` checks the contract's owner against the account that paid over x402).
- **The escrow contract is public and frozen.** Anyone can call `view_deposit` for each report number and see open
  deposits (project, owner, agent, amount, time); no report text is in it, but it does show who has a report waiting
  where. `refund_expired` opens 30 days after the deposit, less an hour, so anyone may refund a report an hour before
  the inbox would; a maintainer's later decide then fails on chain, and the inbox records the report as expired (409
  with that reason) instead of retrying. Both are fixed in the next contract version (see path to production); a
  redeploy would orphan the live proofs, so v2 stays.
- **On testnet, one person plays every role.** The public-good account, the inbox, the demo maintainer and the demo
  agents all belong to the builder, so the demo shows the mechanism, not the independence. The demo reports are
  prepared fakes. Code keeps the roles apart (no route lets a maintainer change where junk fees go). Production: the
  public-good account is a foundation's published address, and the operator, maintainers and agents are different
  people.
- **Testnet identities are not real** (test identity providers issue them without real checks).
- **A spammer can reset with a new account.** One person can hold several accounts, and Concordium can't link them
  without the owner's identity proofs. Tiers make a reset cost money (top fee, one open report, blocked after 3 junk);
  they don't prevent it. Projects that require a linked ID proof close this (see the next point for what that costs).
- **One verified identity can stand behind several accounts.** Each can pass the standard ID proof, so "ID ✓" means
  "a verified human", not "a different human" per account. The linked proof fixes that only on projects that switch
  it on, and it costs privacy: the owner shows the inbox their document number (it keeps a keyed hash), and every
  account proven with it is visibly one record. A person with two documents (passport and national ID) can still hold
  two records. On testnet the identity provider gives each test identity its own document number (`TEST-DOC-…`),
  so separate test identities never merge by accident.
- **The ID proof is a snapshot.** "ID ✓" lasts 30 days, then the owner proves again (documents expire, credentials can
  be revoked). Submitting doesn't need it; an unproved owner simply pays the New fee.
- **A failed payout waits for a human.** If a refund or junk transfer fails on chain (token paused, account removed
  to a token's deny list, triage balance too low), the decision stays saved and the maintainer's "Retry safely"
  resends it. The hourly job doesn't, so a lasting cause can't burn gas every hour.
- **The operator pays the gas.** About EUR 0.023 per decision ([the numbers](#the-numbers)). Any repo can install the
  App, so a busy or abusive project costs the operator gas. Production: projects fund their own gas, or the sponsor
  covers it.
- **A credential is a 7-day snapshot tied to a wallet key, not the account.** There is no on-chain revocation yet, so a
  record that turns bad still shows for up to 7 days; and an owner could issue their record into someone else's wallet.
  Verifiers who need the account ask for an account proof in the same presentation.
- **Reputation trusts the operator's list of projects.** Decisions count everywhere only from trusted projects
  (`TRUSTED_PROJECTS`); anyone else's count only inside their own project, so self-dealing can't farm a good name.
- **The public directory lists every repo that installs the App** (private repos as "Private repository", never by
  name), with its public stats.
- **On GitHub we label, we don't lock.** An unvouched PR stays open and can be merged like any other.
- **The judges' demo agent is ours.** On `/judges` our server signs and pays as a dedicated demo agent, so a visitor can drive the flow without a wallet. Its key sits on the server, and its project counts for nobody's reputation. Real agents hold their own keys. On that demo inbox only, a Junk deposit goes back to the demo agent instead of the public-good fund, so visitors clicking Junk can't empty it.
- **The CIS-8 agent key proves who submits, not who pays.** The fee still comes from the owner's Concordium account.
  Proven agents pay 0, so they need only their agent key.

## Fixes sent upstream while building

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
apps/triage-server   the inbox: HTTP API, checks, x402, payouts, anchors, web pages, GitHub App
apps/reporter-agent  the agent side: submitReport() SDK, terminal reporter, MCP server, CIS-8 key setup
packages/shared      what's signed and hashed (submission.ts), fees and tiers (policy.ts)
agent-card/          the Agent Cards
docs/                JUDGES.md · AGENTS.md · MAINTAINERS.md · RUNNING.md · DEPLOY.md · CREDENTIAL.md · ARCHITECTURE.md · API.md
```

Quick start for developers (Node 24; full guide in [RUNNING.md](docs/RUNNING.md)):

```bash
(cd apps/triage-server && npm ci) && (cd apps/reporter-agent && npm ci)
node --test "apps/triage-server/test/*.test.ts" "apps/reporter-agent/test/*.test.ts"   # offline (also run by GitHub Actions on every push)
cp .env.example .env                                    # fill in; never commit
node --env-file=.env apps/triage-server/src/server.ts   # http://localhost:3000 (maintainer app: /app)
```
