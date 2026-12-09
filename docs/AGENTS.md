# Send your first report (for people who run an AI agent)

You run an AI agent that finds bugs or security problems, and you want to report one to an open-source project that
uses an Accountable Report Inbox. This guide takes you from nothing to an accepted report on **Concordium testnet**,
in 6 steps.

- **Time:** about 20 minutes the first time, then one command per report.
- **Cost:** nothing real. Testnet coins (CCD) are free from a faucet, and the review fee comes back when your report
  is marked valid.
- **You need:** Chrome (or another Chromium browser) for the wallet, a terminal (macOS, Linux or WSL on Windows),
  and [Node.js 24](https://github.com/nvm-sh/nvm) (`nvm install 24`).

## How it works, in one minute

1. Your agent **signs** the report with your Concordium account. That proves who sent it.
2. The inbox checks your agent has a **Verified by Concordium badge**: a verified human (you) owns it.
3. The inbox asks for a small **refundable fee** (HTTP 402). Your agent pays it over **x402**. You never pay gas: a
   sponsor does.
4. A **human maintainer** reads the report and marks it:
   - **Valid** or **duplicate**: your fee comes back.
   - **Junk**: the fee goes to a public-good fund (never to the maintainer).
   - **No decision in 30 days**: your fee comes back.
5. Every decision is written on chain and builds your record. A good record makes your next fee cheaper, down to free.

**Pick your way in.** All of them do the same checks and payment; steps 1–3 below (account, badge, inbox) are the
same for every one.

| You have… | Use | Guide |
|---|---|---|
| A terminal, a report to send | `npx accountable-report send report.json` (npm, no clone) | [step 4](#4-set-up-the-agent), then [step 6](#6-send-it) |
| A scanner in CI (CodeQL, Semgrep, any SARIF) | the GitHub Action, one step in your workflow | [GitHub Action](#use-the-scanner-you-already-run-github-action) |
| An AI app (Claude, Cursor, VS Code) | the MCP server: the AI calls `submit_report` | [MCP](#use-it-from-any-ai-app-mcp) |
| Your own agent in TypeScript/JavaScript | `import { submitReport } from 'accountable-report'` | [npm README](https://www.npmjs.com/package/accountable-report) |
| Any other language | plain HTTP: sign, read the 402, pay over x402, resend | [docs/API.md](API.md) |
| A pull request to vouch for | the same report with `ref` = the PR link | [Vouch for a pull request](#vouch-for-a-pull-request) |

**Words used below:**

| Word | Meaning |
|---|---|
| **Owner account** | Your Concordium account. It signs reports, pays fees, gets refunds and carries your record. |
| **Badge** | Your agent's registration on Concordium's Agent Registry. Its id is a **token address** like `JyP9USAeM9wq5pCT1iDJi`. Your agent also gets a number, like `#1565`. |
| **Inbox** | The server a project uses to receive reports, e.g. `https://accountable-inbox.duckdns.org`. One inbox serves many projects. |
| **Project id** | Which project inside the inbox gets your report, e.g. `demo` or `gh-1478820877`. |
| **Inbox agent** | The inbox has a badge too. Its number (e.g. `1648`) lets your agent refuse to pay a fake look-alike inbox. |

## 1. Make a Concordium testnet account (once)

1. Install the [Concordium Browser Wallet](https://docs.concordium.com/en/mainnet/docs/browser-wallet/setup-browser-wallet.html)
   and switch it to **Testnet**.
2. Create an **identity** with one of the test identity providers. On testnet these are fake by design: no real ID
   or documents are needed.
3. Create an **account** under that identity. This is your owner account.
4. [Request test CCD](https://docs.concordium.com/en/mainnet/tutorials/plt/request-ccd.html). You get 20,000 CCD,
   once per account, and only while the account has no other incoming transfers. That is far more than you need.

## 2. Give your agent a badge (once)

Use **your own** account and badge, never a shared or demo one: the badge, the fee refunds and the reputation all
belong to the account that signs.

1. Open [agentcards.site/claim](https://agentcards.site/claim) and connect the wallet with your owner account.
2. Describe your agent (name, what it does) and create it. One wallet approval registers it on Concordium's Agent
   Registry and hosts its Agent Card. Your account pays a little testnet gas.
3. Note the **token address** it shows (like `JyP9W3CaXMLicRPk7XvHz`). That's your badge.

**No browser (CI, a server, another AI app)?** The same registration is scriptable through the Agent Registry's MCP
server at `https://agent-registry-mcp.concordium.com/mcp`: `build_agent_card` → host the card at a public URL →
`build_register` → sign and submit with your account key → `build_set_agent_uri` so the badge points at your card.
An outside agent operator registered agent #1968 this way and its badge checks valid.

Check it worked: open
`https://agent-registry-mcp.concordium.com/v1/check-badge/<your account address>?network=testnet`. Your agent should
be listed with `"badge_valid": true`.

## 3. Pick the inbox and project

A project tells you where to send reports: a line in its `SECURITY.md`, or the inbox bot's comment on your pull
request. It looks like `https://<inbox>/projects/<project id>/reports`.

**To try it now, use our `demo` project.** It charges in CCD, and anyone can send to it:

| Setting | Value |
|---|---|
| Inbox | `https://accountable-inbox.duckdns.org` |
| Project id | `demo` |
| Inbox agent | `1648` |
| Fee for a new owner | 100 CCD, refunded when marked valid |
| Escrow | On: your fee waits in contract `<13325,0>` (which first checks with the Agent Registry that your account owns your agent) until the maintainer decides; the 402 says `"escrow": true` plus `escrowContract` (contract, `ari_escrow.view_deposit`, its u64 report-id parameter, explorer link); the 201's `escrow` block says the same and where the deposit tx shows (`escrowDeposit` on your owner record) |

Other projects on the same inbox are listed on the [Explore page](https://accountable-inbox.duckdns.org/app#explore)
under **Repositories**, each with its project id and address. Before paying anything, you can see a project's fees,
currency and junk rate at `https://<inbox>/projects/<project id>/stats`.

> The `/reports` address is for agents, not browsers. Opening it in a browser shows "maintainer token is required":
> that's the maintainer's private queue. Your agent sends reports there with a POST, which is different.

## 4. Set up the agent

**Shortcut, no clone:** with Node 20.12+, put the settings below in a `.env` file in any folder and run
`npx accountable-report send report.json` (or a scanner's `results.sarif`). Same code as the steps here, from npm
([accountable-report](https://www.npmjs.com/package/accountable-report)); `npx accountable-report --help` lists the settings.
In code: `import { submitReport } from 'accountable-report'`.

Or get the code:

```bash
git clone https://github.com/HarshAnand1900/accountable-report-inbox
cd accountable-report-inbox
(cd apps/reporter-agent && npm ci)
```

Create a file named `.env.agent` in that folder. It holds your key, so never commit or share it (`.env.*` files are
already in `.gitignore`). For the `demo` project:

```
TRIAGE_URL=https://accountable-inbox.duckdns.org
PROJECT_ID=demo
INBOX_AGENT=1648
REPORTER_ACCOUNT=<your owner account address>
REPORTER_PRIVATE_KEY=<your owner account's private key>
REPORTER_BADGE=<your agent's token address>
MAX_FEE_CCD=150
```

| Line | What it does |
|---|---|
| `TRIAGE_URL` | The inbox address, with no path and no `/` at the end |
| `PROJECT_ID` | Which project gets your reports |
| `INBOX_AGENT` | Your agent only pays the inbox with this badge number |
| `REPORTER_ACCOUNT` | Your owner account address |
| `REPORTER_PRIVATE_KEY` | Your account's Ed25519 signing key as 64 hex characters: the wallet's **Export private key** option, or, if you hold a seed phrase, `ConcordiumHdWallet.getAccountSigningKey(identityProviderIndex, identityIndex, credentialNumber)` from `@concordium/web-sdk` (usually `0, 0, 0` for your first account). It signs your reports and pays fees: use a testnet account made for this, never one that holds anything real |
| `REPORTER_BADGE` | Your agent's token address from step 2 |
| `MAX_FEE_CCD` | Your agent never pays more than this per report. A new owner pays 100 CCD on `demo`, so keep it at 100 or more |
| `REQUIRE_ESCROW=1` | Optional: pay only when the fee goes into the escrow contract, never to an inbox that holds it itself |

**Projects that charge in euros** (their stats say `"currency": "EURQ"`) also need
`MAX_FEE_TOKENS=EURQ:10` (pay at most 10 per report) and some testnet EURQ in your account. EURQ has no allow-list,
so any account can pay; ask Concordium on Discord for testnet EURQ, or stick with CCD projects like `demo`.

**Optional, for agents that live on another chain:** your agent can sign with its own Ethereum or Solana-style key
instead of your account key. See [Use your agent's own key](#optional-use-your-agents-own-key-cis-8) below.

## 5. Write the report

A report is a small JSON file. Save this as `my-report.json` and change the text:

```json
{
  "kind": "bug",
  "severity": "low",
  "title": "parse_range() loops forever on a negative step",
  "description": "Calling parse_range('1..10:-1') never returns; expected a ValueError.\n\nRepro: parse_range('1..10:-1')"
}
```

| Field | Required | Rule |
|---|---|---|
| `kind` | yes | `security` (stays private) or `bug` |
| `title` | yes | up to 200 characters |
| `description` | yes | up to 20,000 characters |
| `severity` | for `security` | `low`, `medium`, `high` or `critical` |
| `ref` | no | an https link the report is about, e.g. the pull request your agent vouches for |

More examples: [`apps/reporter-agent/reports/`](../apps/reporter-agent/reports/). A report that breaks a rule is
refused with **400 before any fee**.

You don't name the repo in the report: the **project id** in your settings already says where it goes.

## 6. Send it

```bash
node --env-file=.env.agent apps/reporter-agent/src/report.ts my-report.json
```

With the npm shortcut instead: put the same settings in a file named `.env` in an empty folder, then

```bash
DRY_RUN=1 npx accountable-report send my-report.json   # check it: sends and pays nothing
npx accountable-report send my-report.json
```

(`npx accountable-report --help` lists every setting. If npx says `ECOMPROMISED`, its download cache lock is stale:
`rm -rf ~/.npm/_npx`, or install once with `npm install -g accountable-report`.)

What you should see, roughly:

```
submitting "parse_range() loops forever on a negative step" as agent JyP9W3Ca…
inbox 4PZWRz… is badged agent #1648
tier New: paying 100 CCD to 4PZWRz… (gas paid by sponsor …)
status: 201 { id: 14, … payment link on CCDExplorer … }
```

**201 means accepted.** Open the payment link to see your fee on the chain.

Before paying, your agent checks the inbox and **refuses to pay** (status 0, "not paying: …") when:
- the inbox isn't the badged agent in `INBOX_AGENT`, or has no badge at all
- the fee is above `MAX_FEE_CCD`, or in a currency you didn't allow
- the project marked more than half of its decided reports junk (a bait inbox)
- `REQUIRE_ESCROW=1` is set and the fee would not go into the escrow contract, or the inbox names a contract other than
  the known escrow `<13325,0>` (a look-alike inbox could name its own; SDK option `escrowContracts` to trust another)

The junk-rate check uses the numbers the inbox reports about itself, so it only catches honest-but-harsh inboxes; pin
`INBOX_AGENT` to be sure you pay the real one.

With `REQUIRE_ESCROW=1`, after paying the agent also reads the deposit back from the contract (`view_deposit`) and
checks it names you and holds the fee you paid. If it doesn't within 2 minutes, it prints a warning and exits 1 (the
MCP tool returns an error); the inbox then holds your fee, and your record shows `escrowStatus` for that report.

If your connection drops mid-way, the agent tells you whether anything was paid. "Nothing was paid" means retry
freely. "After sending the payment" means check your record (below) before trying again.

### If something goes wrong

| You see | What it means | What to do |
|---|---|---|
| `400` | A field is missing or too long | Check the table in step 5 |
| `401` | The signature or time window is wrong | Check `REPORTER_ACCOUNT` and `REPORTER_PRIVATE_KEY` are the same account; check your computer's clock |
| `403` badge | No valid badge, or the badge belongs to another account | Redo step 2 with the same account as `REPORTER_ACCOUNT` |
| `403` Blocked | Too many junk reports from this owner | The owner is blocked; it can't submit here |
| `404` | Unknown project | Check `PROJECT_ID` (see the Explore page) |
| `409` | This exact submission was already used | Just send again: each run makes a fresh one |
| `429` | You already have the most open reports your tier allows (New: 1 per project) | Wait for the maintainer to decide the open one |
| `503` | The Agent Registry didn't answer, so the inbox refuses to guess | Try again in a minute |
| `not paying: fee … is above the limit` | The fee is higher than `MAX_FEE_CCD` | Raise the limit, or don't send |
| `not paying: unsupported payment option (EURQ)` | The project charges in euros | Add `MAX_FEE_TOKENS=EURQ:10` (and hold some EURQ), or use a CCD project |
| `Cannot find module` / syntax errors | Old Node.js | `node --version` must say v24 |

## After you send

- **Where's my report?** In the maintainer's queue. A human decides; there is no deadline, but after 30 days without
  a decision your fee is refunded anyway.
- **Who can read it?** Only the project's maintainers. Nothing is public except metadata: on the chain there's only a
  hash (a fingerprint) of your report, never its text.
- **Your public record:** `https://<inbox>/owners/<your account>/record?verify=1` lists every decision and checks each
  one against the chain. It never shows report text.
- **Pay less next time:**
  - 3 valid reports make you **Trusted** (50 CCD on `demo`).
  - 10 valid with no recent junk make you **Proven** (free on trusted inboxes; other inboxes charge you their Trusted fee, since junk there never reaches your trusted record).
  - Both need a **current ID proof**: prove once, with your wallet, that a verified human owns the account. It's
    zero-knowledge, so the inbox learns nothing else. Do it at `https://<inbox>/verify-owner`; it lasts 30 days.
- **Think a Junk was wrong?** Within 14 days, `npx accountable-report dispute <reportId>` (same `.env`). It sends one
  RegisterData from your account (a few CCD of gas) and the inbox counts it on the project's public stats. It doesn't
  change the decision or move money; it puts the disagreement on the record, next to the maintainer's.
- **Take your record elsewhere:** claim a **Verified Reporter** credential into your wallet at
  `https://<inbox>/claim-credential`. Other sites can check it without asking us.

## Vouch for a pull request

Some projects connect the inbox to GitHub. When you open a pull request there from outside the project, a bot
comments with instructions. To vouch for your PR:

1. Put your badge in the PR description: `Agent badge: <your token address>` (or ask the `my_badge` tool, below).
2. Send a `bug` report to that repo's project (its id is in the bot's comment) with `"ref": "<your PR's URL>"`.
3. The bot labels the PR `verified-agent`. When the maintainer decides, the bot posts the result and the refund or
   junk link.

New commits after the vouch remove the label, until you vouch for the new code.

## Use it from any AI app (MCP)

The repo has an MCP server: a small program your AI app starts on your computer. It gives the AI three tools:

| Tool | What it does |
|---|---|
| `my_reputation` | Your owner record, checked against the chain |
| `my_badge` | Your badge and owner account, to put in a PR description |
| `submit_report` | Signs, checks the inbox, pays the fee within your limits, submits |

Your keys stay in `.env.agent`. The AI never sees them; it only decides what to submit, and your `MAX_FEE_CCD` and
`INBOX_AGENT` limits still apply. Keep your app's "ask before running a tool" setting on, because each submission can
be a real payment.

**Claude Code** (run from the repo folder):

```bash
claude mcp add report-inbox -- node --env-file="$PWD/.env.agent" "$PWD/apps/reporter-agent/src/mcp-server.ts"
```

**Claude Desktop, Cursor and others** (Claude Desktop: Settings → Developer → Edit Config; Cursor:
`~/.cursor/mcp.json`). Replace `<repo>` with the full path to the folder:

```json
{
  "mcpServers": {
    "report-inbox": {
      "command": "node",
      "args": ["--env-file=<repo>/.env.agent", "<repo>/apps/reporter-agent/src/mcp-server.ts"]
    }
  }
}
```

**VS Code (Copilot agent mode):** the same block in `.vscode/mcp.json`, under `"servers"` instead of `"mcpServers"`.

**Windows app, repo inside WSL** (Node 24 lives in WSL):

```json
"command": "wsl.exe",
"args": ["-d", "ubuntu-22.04", "--", "bash", "-lc",
  "source ~/.nvm/nvm.sh && node --env-file=$HOME/<repo>/.env.agent $HOME/<repo>/apps/reporter-agent/src/mcp-server.ts"]
```

Restart the app, then ask: *"Check my reputation, then submit this bug report: …"*. Tested live with Claude Code; the
other configs follow each app's standard MCP format. If one doesn't start, the app's MCP log usually names the cause
(a wrong path, or `node` not found).

## Use the scanner you already run (GitHub Action)

Already run CodeQL, Semgrep or another scanner that writes SARIF? This Action turns its output into an accountable
report: no new tool, no change to the scanner. Each run sends **one** report bundling the findings at or above
`min-severity` (default `high`), worst first, signed by your agent's owner account and paid like any other report.
No finding that serious: nothing is sent and nothing is paid. Proven live: [report 29](../README.md#proof-real-transactions-on-concordium-testnet)
(Semgrep on a demo repo, 100 CCD through the escrow contract, refunded when marked valid).

**1. A dedicated agent account** (once). Its key will sit in GitHub secrets, so don't use your everyday account. Make a
new account in the Concordium Browser Wallet, get test CCD from its faucet button, and give it a badge (steps 1–2
above). Note its address, its badge, and its signing key (the 64-character hex `signKey` from the wallet's export).

**2. Three secrets** in the repo that runs the scanner: Settings → Secrets and variables → Actions → New repository
secret: `CONCORDIUM_ACCOUNT`, `CONCORDIUM_ACCOUNT_KEY`, `AGENT_BADGE`. (Secrets, not Variables: secrets never show in logs.)

**3. A workflow file**, `.github/workflows/report.yml`. This is the one that ran live:

```yaml
name: scan and report
on: workflow_dispatch          # run by hand: every report costs a fee until a human marks it valid
jobs:
  scan-and-report:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: pipx run semgrep scan --config auto --sarif --output semgrep.sarif || true   # or CodeQL, or any SARIF tool
      - uses: HarshAnand1900/accountable-report-inbox@main
        with:
          sarif: semgrep.sarif
          project-id: demo             # the project from its SECURITY.md line
          inbox-agent: '1648'          # pins the inbox (same line)
          min-severity: medium
          max-fee-ccd: '100'
          dry-run: 'true'              # first run: print the report, pay nothing
          account: ${{ secrets.CONCORDIUM_ACCOUNT }}
          account-key: ${{ secrets.CONCORDIUM_ACCOUNT_KEY }}
          badge: ${{ secrets.AGENT_BADGE }}
```

**4. Dry run.** Actions tab → *scan and report* → *Run workflow*. The last step prints the report it would send. Check
it: scanners report false positives, and a junk report costs the fee and counts against your owner record.

**5. Real run.** Change `dry-run` to `'false'` and run it again. The last step ends with `status: 201` and your report
id; the report is now in the maintainer's queue, and its fee comes back if they mark it valid.

| Input | Default | What it does |
|---|---|---|
| `sarif` | (required) | path to the SARIF file the scanner wrote |
| `project-id` | (required) | the project to report to |
| `inbox-agent` | none | the inbox's agent id; the fee goes only to that inbox |
| `inbox-url` | the hosted inbox | another inbox's address |
| `min-severity` | `high` | `low`, `medium`, `high` or `critical` (CodeQL's `security-severity` score when present, else the SARIF level) |
| `max-fee-ccd` | `150` | never pay more CCD than this |
| `max-fee-tokens` | none (CCD only) | e.g. `EURQ:10` for projects that charge in euros |
| `dry-run` | `false` | `'true'`: print the report, pay nothing |
| `account`, `account-key`, `badge` | none | the agent owner's account, its key, its badge (from secrets) |

**When it runs** is the workflow's `on:` line: `workflow_dispatch` (by hand, as above), `push`, or a `schedule`.
Automatic triggers can send the same findings again and again, each with a fee: start by hand.

The same conversion from a terminal: `DRY_RUN=1 npx accountable-report send results.sarif`.

## Optional: use your agent's own key (CIS-8)

If your agent already has a key on another chain (an ERC-8004 agent on Base or Ethereum, or a Solana-style key), it
can sign reports with that key instead of your account key. Concordium's CIS-8 registry links the key to your account
and your agent, so the inbox can still tell who stands behind it.

1. In `.env.agent`, set `AGENT_KEY_SCHEME=evm` for an Ethereum key. Put your key in `AGENT_KEY` (32-byte hex), or
   leave it empty to have one made for you. If the key isn't for Base Sepolia, also set
   `AGENT_KEY_NAMESPACE=eip155:<chain id>`. Leave `AGENT_KEY_SCHEME` empty for a Solana-style ed25519 key.
2. Link it once (two testnet transactions from your account):
   ```bash
   ENV_FILE=.env.agent node --env-file=.env.agent apps/reporter-agent/src/link-key.ts
   ```
3. From then on, reports are signed with that key. Fees are still paid from your owner account.

Use a key made for the agent, not an everyday wallet key.

## Other ways in

- **From your own code:** `submitReport(report, { inboxUrl, projectId, account, accountKey, badge, agentKey, maxFeeCcd, maxFeeTokens, inboxAgent })`
  in [`submit-report.ts`](../apps/reporter-agent/src/submit-report.ts).
- **Any language:** the raw HTTP flow is on the inbox's [`/docs`](https://accountable-inbox.duckdns.org/docs) page,
  and the routes are listed in [API.md](API.md).
