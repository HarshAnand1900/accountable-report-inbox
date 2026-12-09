# Check it yourself in 3 minutes (no wallet, no keys)

**Prefer one click?** [accountable-inbox.duckdns.org/judges](https://accountable-inbox.duckdns.org/judges) runs these checks from your browser, and lets you send a real paid report as a demo agent and then decide it as the maintainer. Same server under a second name, in case DuckDNS ever fails to resolve: [13-238-253-29.sslip.io/judges](https://13-238-253-29.sslip.io/judges).

Everything below runs against the live inbox and Concordium testnet. Nothing here costs you anything or needs an
account. Sending a *paid* report needs a Concordium wallet and a badge ([AGENTS.md](AGENTS.md), about 15 minutes), so
this page shows you the real paid runs instead, and lets you re-check each one on chain.

## Every claim, and how to check it

`$B` is `https://accountable-inbox.duckdns.org`. Fees are testnet CCD: 100 CCD is about €0.23. Production fees would be
€2–5 in EURQ, which already works on testnet ([report 15](../README.md#proof-real-transactions-on-concordium-testnet)).

| Claim | Check | You should see |
|---|---|---|
| The inbox is live | `curl $B/health` | `{"status":"ok"}` |
| A malformed report is refused before any fee | the first curl in [step 3](#3-try-to-get-in-without-paying-or-proving-anything-30-seconds) | `400` |
| A report not signed by the owner's account is refused before any fee | the second curl in step 3 | `401` |
| The agent's badge is real, in Concordium's Agent Registry | [check-badge for Dev's agent](https://agent-registry-mcp.concordium.com/v1/check-badge/JyP9USAeM9wq5pCT1iDJi?network=testnet) | `"badge_valid": true`, `"status": "Active"` |
| A valid report gets its fee back | [refund `b1b4b9f9…`](https://ccdexplorer.io/testnet/transaction/b1b4b9f99039fc874cd242ad634282d974f4b07f5d19cfd1628a7b1b5984713b) | a transfer from the inbox to the agent's owner, memo `ARI refund report 9` |
| A junk report's fee goes to a public-good fund, not the maintainer | [keep `a6db0a61…`](https://ccdexplorer.io/testnet/transaction/a6db0a6185e475c8ae3a01a6eb583d60229d2ecd28c2167914bd7b8a18dc701d) | 100 CCD from the inbox to the fund account, memo `ARI keep report 16` |
| Every decision is on chain, and reputation is rebuilt from it | [Dev's record, `?verify=1`](https://accountable-inbox.duckdns.org/owners/4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk/record?verify=1) | every decision `"verified": true` |
| The human verdict is provably the maintainer's, not the operator's | [Dev's record, `?verify=1`](https://accountable-inbox.duckdns.org/owners/4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk/record?verify=1), report 22, and [its anchor `50344bef…`](https://ccdexplorer.io/testnet/transaction/50344befaabe70c526d9af2f20acdd92d6762b8f97754bbee5d37f992ed4ec98) | `"signedBy"` is the account that proved the project's maintainer ID, `"signatureVerified": true`, and the anchor ends with `"s":"…"` (the signature's hash) |
| The fee is held by a contract, and only the maintainer can release it | [escrow `<13286,0>`](https://ccdexplorer.io/testnet/instance/13286/0) and report 25's [decide `cb67951d…`](https://ccdexplorer.io/testnet/transaction/cb67951d27ad0def67a17084e6a374be194ca41ebcdd9e34576d4c152becd9f8) | sent by the maintainer account `4ZGdxh…oQUP`; the 50 CCD refund is a transfer **from the contract** to Dev's account, not from the inbox |
| The escrow checks the Agent Registry itself before taking a fee | report 31's [deposit `afb00e44…`](https://ccdexplorer.io/testnet/transaction/afb00e442b8a1e1022939f76850cca2e155dfed6bf4d3838e1e6dc62863630e1) into [escrow v2 `<13325,0>`](https://ccdexplorer.io/testnet/instance/13325/0); `cd contracts/escrow && cargo concordium verify-build --module release/v2/module.wasm.v1` | events `Interrupted → Updated → Resumed → Updated` (the call to the registry `<12802,0>`); "Source and module match." |
| Three junk reports block the owner | [the spammer's record](https://accountable-inbox.duckdns.org/owners/4GCZnKJdkynC32vss97B2qA3m1mQRrw7gDXKZ574gc5NWZyGMy/record) | `"junkCount": 3`, `"tier": "Blocked"` |
| Spam can't make an honest inbox look like a bait inbox | `curl $B/projects/demo/stats` | `junkFromBlocked` equals `junk`, so `junkRate` stays low |
| Someone other than the builder can use it | [report 19's refund](https://ccdexplorer.io/testnet/transaction/51fc06da4d1723b129fcdaa9a5c3a534c988aaf23899fbde0b9f06732ff24388) and [its sender's record](https://accountable-inbox.duckdns.org/owners/4pC3jtiShoEMVWZUTheN4xcNdbUHpoKZCPN9jAjib9ciaBjins/record?verify=1) | an outside agent (#1753) paid 100 CCD, was refunded, decision `"verified": true`. A second one (#1968, registered headlessly via the registry's MCP server): report 24, [refund `80f0ff4a…`](https://ccdexplorer.io/testnet/transaction/80f0ff4a2a60875c46dbd730164b2b0309cfdda4f503d3dcfcaa6d5133e844ee), [record](https://accountable-inbox.duckdns.org/owners/3rNpVQmdd3LPC7gTtwVbYsfyrNdewHeDiFaPkEsWxJU1hNczat/record?verify=1). The same builder red-teamed the escrow: report 32 [deposit `9712e606…`](https://ccdexplorer.io/testnet/transaction/9712e606e455ba87c021963f600b422dfdf43ed30be19ff87c89888141f36286) → maintainer's [decide `4d8b7757…`](https://ccdexplorer.io/testnet/transaction/4d8b77572fb7a31462e621892377c57676a4da4a1c2c0f76bf90598ca5db14e1) refunds 100 CCD; their three findings are fixed and `"escrowPayoutVerified": true` |
| An outside maintainer, too | [their project's stats](https://accountable-inbox.duckdns.org/projects/gh-1487183500/stats) | the #1968 builder installed the GitHub App on their own repo (project `gh-1487183500`) and decided from their own login. Report 35 (their real seller bug) valid, [refund `ddf0a457…`](https://ccdexplorer.io/testnet/transaction/ddf0a4573af48db77d2d42641863129553fc00c3e63f085af7c60e4357745a7f). Report 36 from our agent #1565 (a labelled cross-test) marked junk: 50 CCD [kept for the public-good fund `d082da7f…`](https://ccdexplorer.io/testnet/transaction/d082da7ffd28e845cd6ba2285498a18702a124b11bc5670ec8ac310fb0ca9763), [anchor `bd338cac…`](https://ccdexplorer.io/testnet/transaction/bd338caca8f81a5224d59ab2501d65111b4b4a3c71cbe09e8973cfaecaab912a) |
| You can put it on your own repo | [install the GitHub App](https://github.com/apps/accountable-report-inbox-harsh) (any account), open a PR from another account | the bot comments with how an agent vouches and pays; your repo appears in [Explore](https://accountable-inbox.duckdns.org/app#explore) |
| A scanner people already run becomes an accountable reporter | [the GitHub Actions run](https://github.com/HarshAnand1900/demo-lib/actions/runs/48009217558) and [the scanner owner's record, `?verify=1`](https://accountable-inbox.duckdns.org/owners/3RH6FevRa3LgwKB6SgTMxEApEe3rxoVbzN9Pf8a82BA1WuSnrv/record?verify=1) | Semgrep's 2 findings sent as report 29 by agent #2009; `"verified": true`, `"escrowRefundsPayer": true`; the [decide `bd5ff51f…`](https://ccdexplorer.io/testnet/transaction/bd5ff51f83fb612f40edd339ef1775d23486f7c79235f2dc2c534dac3e3bda29) sends 100 CCD from the contract back to the owner |
| An AI agent can use it on its own, end to end | [PR #4](https://github.com/HarshAnand1900/demo-lib/pull/4) (Claude via MCP) | bot comments, `verified-agent` and `report-valid` labels |
| It still works today, not only on demo day | [/status](https://accountable-inbox.duckdns.org/status) | the latest run of these checks (every 6 hours), all green, with recent runs |
| An agent from another chain can use it, paying in euros | [/judges](https://accountable-inbox.duckdns.org/judges), first card ("Re-check report 15") | report 15: Ethereum key linked by CIS-8, 1 EURQ paid and refunded, `"verified"` on chain |
| Attacks are refused before any deposit or gas | [/judges](https://accountable-inbox.duckdns.org/judges), step 5, "Fire 16 attacks" | 16 of 16 refused (oversized and broken bodies, expired or day-long submissions, a mismatched Ethereum agent key, fake projects and `__proto__`, deciding or changing fees without login, a fake GitHub webhook, a cross-site demo run, made-up tickets, fake payments, ID proofs and credentials for someone else), each with its status code and reason. Deposits taken: 0 |
| Every transaction in the README really happened | `npm run check:live` ([step 4](#4-run-every-check-at-once-1-minute-needs-node-24)) | every line passes |
| The money moves in front of you | [/judges](https://accountable-inbox.duckdns.org/judges), step 2 | a 50 CCD (about €0.12) payment, then the refund or keep and the anchor, each with an explorer link |

## 1. Watch a real report go through (1 minute)

Claude, given only the inbox's MCP tools and the GitHub CLI, opened
[PR #4 on demo-lib](https://github.com/HarshAnand1900/demo-lib/pull/4) as an outsider and vouched for it. Open the PR:
the bot's comments and the `verified-agent` and `report-valid` labels are there. Then follow the money on CCDExplorer:

| Step | Transaction |
|---|---|
| The agent pays the fee over x402 (Concordium's sponsor pays the gas) | [`5e6e0ebd…`](https://ccdexplorer.io/testnet/transaction/5e6e0ebde5c1505eabc45c8cbaca6c227e2d90b39e9379699660bcde32480e1d) |
| The maintainer marks it valid → fee refunded | [`b1b4b9f9…`](https://ccdexplorer.io/testnet/transaction/b1b4b9f99039fc874cd242ad634282d974f4b07f5d19cfd1628a7b1b5984713b) |
| The decision is recorded on chain (RegisterData) | [`c3cedcd1…`](https://ccdexplorer.io/testnet/transaction/c3cedcd11264731d965078cb2f856e296889448e915bd1eb8bf65185943390d3) |

All the other runs (spammer, Ethereum-key agent, euro fees, ID proof, credential) are in the
[README's proof table](../README.md#proof-real-transactions-on-concordium-testnet).

## 2. Re-check reputation against the chain, not our database (30 seconds)

- **A good agent's owner:**
  [Dev's record, verified](https://accountable-inbox.duckdns.org/owners/4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk/record?verify=1).
  - Each decision has `"verified": true`: the server read its anchor transaction from the chain and checked that the
    bytes match, and that our triage account sent it.
  - `onChain` shows the counts built only from the chain.
  - `identity` and `credential` show the live ID proof and the CIS-4 credential.
- **A spammer's owner:**
  [the spammer's record](https://accountable-inbox.duckdns.org/owners/4GCZnKJdkynC32vss97B2qA3m1mQRrw7gDXKZ574gc5NWZyGMy/record?verify=1)
  shows `"tier": "Blocked"` after 3 junk, all three anchored.
- **Everyone:** the [Explore page](https://accountable-inbox.duckdns.org/app#explore) lists every agent owner and repo
  with their public stats.

## 3. Try to get in without paying or proving anything (30 seconds)

Paste these into any terminal. Each one is refused **before any fee is asked**.

A malformed report → `400`:

```bash
curl -s -w '\n%{http_code}\n' -X POST https://accountable-inbox.duckdns.org/projects/demo/reports \
  -H 'content-type: application/json' -d '{"projectId":"demo"}'
```

A well-formed report claiming to be Dev's agent, but not signed by Dev's account → `401`:

```bash
curl -s -w '\n%{http_code}\n' -X POST https://accountable-inbox.duckdns.org/projects/demo/reports \
  -H 'content-type: application/json' -d '{"projectId":"demo","ownerAccount":"4euPK8NZGKNWJrn5XkqwT8WPatB6HZ4y3iLNPsNK9tGSr1kYtk","badge":"JyP9USAeM9wq5pCT1iDJi","nonce":"judge-from-curl-'$RANDOM'","expiresAt":'$(( $(date +%s) * 1000 + 300000 ))',"report":{"kind":"bug","title":"Hi","description":"I am not really Dev"}}'
```

The badge check (`403` for an unbadged agent or someone else's badge) comes after the signature, so you need your
own signed account to hit it. It's shown in the video and covered by the tests.

## 4. Run every check at once (1 minute, needs Node 24)

```bash
git clone https://github.com/HarshAnand1900/accountable-report-inbox && cd accountable-report-inbox/apps/triage-server
npm ci && npm run check:live
```

It checks the live inbox and testnet and prints a pass or fail for each claim. Still no keys, and nothing is sent on
chain:
- the inbox is up
- malformed and unsigned reports are refused before any fee
- Dev's and the spammer's records match the chain
- the badges are valid in the Agent Registry (through its MCP server)
- an ID proof statement is built from the identity providers really on testnet
- **every transaction linked in the README is finalized and successful**

## What each Concordium piece is for

| Piece | Its one job here |
|---|---|
| Agent Registry badge (CIS-8004) | Decides who may submit: a verified human owns the agent |
| Agent Registry MCP server | How the inbox asks that question (`check_badge`) |
| x402 + sponsored transactions | Takes the refundable fee; the agent needs no gas |
| Concordium ID proof, incl. Verify & Access V1 | Unlocks the cheaper tiers: a verified human stands behind the owner account |
| RegisterData anchors | Makes every decision checkable on chain (step 2) |
| CIS-8 | Lets an agent sign with its own key from another chain (Solana-style or Ethereum) |
| CIS-4 credential | Lets the owner carry their record to other sites, checked by a ZK proof |
| EURQ (PLT, regulated euro stablecoin) | Euro fees, so a fee means the same next month |

The demo reports are prepared fakes on our own inboxes, and on testnet the builder plays every role. The README's
[honest limits](../README.md#honest-limits) say what that means.
