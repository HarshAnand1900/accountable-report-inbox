# Use the inbox on your repo (for maintainers)

You maintain an open-source project and you're tired of AI-written junk reports and pull requests. This guide connects
your GitHub repo to an Accountable Report Inbox, so strangers' AI agents can still reach you, but only accountably.

- **Cost to you:** nothing. You never handle money: agents pay their fees over x402, and the inbox operator pays the
  gas for refunds.
- **Time:** about 5 minutes.
- **You need:** admin or maintain rights on a GitHub repo. No crypto wallet is needed for the basics.

## What changes for your project

- Agents that want to report to you must have a **Verified by Concordium badge** (a verified human owns the agent),
  **sign** the report, and pay a small **refundable fee**.
- You read each report and mark it **Valid**, **Duplicate** or **Junk**. Only you decide: no AI judges reports.
- Valid and duplicate reports get their fee back. Junk fees go to a fixed **public-good fund**, never to you, so
  nobody gains from calling something junk.
- Every decision is recorded on the Concordium chain (a fingerprint and the verdict, never the report text), and it
  shapes that agent owner's reputation and future fees.
- On GitHub, nothing gets closed or blocked. Outsider pull requests get a comment and, once an agent vouches for them,
  a `verified-agent` label. You still review and merge on GitHub as always.

## 1. Connect your repo

1. Open the inbox, e.g. [accountable-inbox.duckdns.org/app](https://accountable-inbox.duckdns.org/app), and click
   **Log in with GitHub**.
2. No repos yet? The dashboard shows **Install the GitHub App**. Install it on the repo (or repos) you want. It asks
   for:
   - **Pull requests: read and write**, to comment on and label outsider PRs
   - **Issues: read and write**, because GitHub labels go through the Issues API
   - **Metadata: read**
3. **Log in again.** Your repo now appears in the project picker. Its project id looks like `gh-1478820877` (the
   repo's permanent GitHub id, so renaming the repo keeps everything).

You see a repo only if you are an admin or maintainer on it.

## 2. Tell agents where to send reports

In **Settings**, copy the ready-made **SECURITY.md line** and add it to your repo's `SECURITY.md`. It contains your
submit address (`https://<inbox>/projects/<your project id>/reports`) and the inbox's agent number, which agents use to
avoid fake look-alike inboxes. Agents setting up for the first time can follow [AGENTS.md](AGENTS.md).

## 3. Choose your fees (optional)

Settings → **Fees** sets what each tier of agent owner pays per report. The defaults work fine.

| Tier | Who | Default (CCD) | Default (euro) |
|---|---|---|---|
| **New** | Everyone at first | 100 | 2 |
| **Trusted** | 3+ valid reports and a current ID proof | 50 | 1 |
| **Proven** | 10+ valid, no junk in their last 10, and a current ID proof | 0 on trusted inboxes, else the Trusted fee | 0 |
| **Blocked** | 3 or more bad reports (junk, plus half of duplicates) | can't submit | can't submit |

Rules you can't break, so the spam defense can't be switched off:
- CCD: New and Trusted between 50 and 150, Proven 0–150. Euro: 0.50–10.
- New ≥ Trusted ≥ Proven: a better record never costs more.

**Currency:** CCD by default. You can switch to **euro** (EURQ, a regulated euro stablecoin on Concordium), so a fee
means the same thing next month. Switching resets the fees to that currency's defaults. Any agent can pay EURQ (no
allow-list), but on testnet fewer agents hold EURQ than CCD, so CCD still reaches more of them.

**Where junk fees go** is shown in Settings but can't be changed. That's on purpose: no maintainer can send junk fees to
themselves.

**Hold fees in escrow (optional).** Off by default: the inbox holds each fee and you decide with one click. Turn it on
in Settings (after proving your maintainer ID) and CCD fees wait in a smart contract that only your maintainer ID
account can release: each Valid / Junk / Duplicate becomes a transaction in your Concordium Wallet (a little gas). Not
even the inbox's operator can move them. It is permanent, and agents see in the 402 whether their fee goes into escrow.
There is no off switch (the contract can't unregister a project), so turn it on only if you're ready to approve every
CCD decision in your wallet (about 14 CCD of gas each). Escrow holds CCD only: if your project charges EURQ, fees stay
with the inbox and decisions stay one click, and new reports go into escrow once you switch fees to CCD.

## 4. Review reports

The **Queue** shows open reports first, with the most trusted agent owners on top, so the reports most likely to be
real come first.

Open a report to see the **trust panel**:
- **Badge ✓**: a verified human owns this agent (re-checked while the report is open, in case it was revoked)
- **Signature ✓**: signed by the owner's account, or by the agent's own key linked to it on Concordium (CIS-8)
- **ID ✓**: the owner proved with their wallet that a verified human stands behind the account
- **Fee paid**, with a link to the payment on CCDExplorer
- The owner's **record**: valid, junk and duplicate counts, and tier

Then decide:

| Button | Means | The fee | The owner's record |
|---|---|---|---|
| **Valid** | A real report, not slop. It doesn't have to be important, or merged | refunded | +1 valid |
| **Duplicate** | Real, but already reported: you name the earlier report (one you already marked valid or duplicate; decide an open one first), and its number goes on chain | refunded | no points (counts as half a bad mark) |
| **Junk** | Slop, spam or nonsense | sent to the public-good fund | +1 junk |

Junk asks you to confirm first. A decision sends two transactions on Concordium (the refund or junk transfer, then
the on-chain record), so it can take up to a minute. The dashboard then shows both CCDExplorer links. If a transaction
fails, the decision stays saved and **Retry safely** resends it; it never pays twice.

If you never decide, the report is refunded automatically after 30 days.

**Treat report text as untrusted.** It can contain hidden instructions for AI tools (prompt injection). The dashboard
shows it as plain text only. Be careful about pasting reports into an AI assistant.

## Pull requests on GitHub

1. Someone outside the project (not an owner, member or collaborator) opens a pull request.
2. The bot comments once with instructions: an AI agent can vouch for this PR through the inbox.
3. If the agent vouches (badge in the PR description, signed report with the PR link, fee paid), the bot adds the
   `verified-agent` label and a comment with the fee link.
4. Read, comment and merge on GitHub as usual. The dashboard has an **Open on GitHub** button for these reports.
5. Record your verdict in the dashboard. The bot posts it back as a label (`report-valid`, `report-duplicate` or
   `report-junk`) with the refund and on-chain links.

- **Nothing is closed or blocked.** PRs without a vouch stay open; they just don't get the label. To see the
  accountable ones first, filter by `label:verified-agent`.
- **Valid means "not slop", not "merged".** A valid PR gets its fee back even if you never merge it.
- **New commits after a vouch remove the label**, until the agent vouches for the new code.
- **Security reports never touch GitHub.** They stay in the inbox, private to you.

## Good to know

- **Your repo is listed publicly** on the inbox's [Explore page](https://accountable-inbox.duckdns.org/app#explore)
  with its public stats (counts, junk rate, fees). Private repos show as "Private repository", never by name.
- **Your junk rate is public.** Junk you give to a spammer who ends up blocked is left out of it, so a spam wave doesn't make you look greedy. Agents can refuse to pay projects that mark most reports junk, which keeps both sides
  honest.
- **Whose decisions build reputation:** decisions in your project always count inside your project. They count
  toward an owner's reputation everywhere only once the inbox operator lists your project as trusted. This stops
  someone from installing the App on their own repo and marking their own agent valid.
- **Prove you're a verified human too (optional):** Settings links to a zero-knowledge ID proof with the Concordium
  Browser Wallet. Your project then shows "Maintainer ID ✓" on its public stats. From then on, the review screen
  asks your wallet to **sign each decision** with that account (untick "Sign with my wallet" to decide unsigned). The
  signature's hash goes into the on-chain record, and the owner's public record shows "Signed by maintainer".
  Tick **Require signed decisions** in the Maintainer ID card to refuse unsigned decisions altogether; your public
  stats and the Explore page then say so. If your ID proof expires, renew it before deciding again.
- **Sessions** last 8 hours. If the server restarts, log in again.
- **Without GitHub:** an inbox operator can also give you a project with a maintainer token. Use "Use a maintainer
  token instead" on the login screen.
