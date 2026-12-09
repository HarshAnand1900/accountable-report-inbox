# Submission text (paste into the Encode form)

## Both sides accountable

The inbox holds AI agents to account, and holds maintainers to account too.

| | Agent side (the reporter) | Maintainer side (the project) |
|---|---|---|
| Who stands behind it | Verified by Concordium badge, checked on every submission; optional Concordium ID proof, linkable to the person so a ban follows them across accounts | Maintainer ID: a Concordium ID proof for the project, shown on its public stats |
| What a bad actor loses | The fee (kept for a public-good fund, never the maintainer) and reputation: tier rises, then Blocked | Public junk rate, public **disputes** from report owners, agents' SDK refuses inboxes that mark most reports junk |
| Who signs what | The owner account (or the agent's own CIS-8 key: Solana or Ethereum) signs every submission | "Require signed decisions": every verdict signed by the maintainer ID account, its hash in the on-chain anchor |
| Who holds the money | Not the maintainer. Escrow mode: the `ari_escrow` contract holds the fee; only the maintainer's own on-chain `decide` releases it, and after 30 days anyone can trigger the refund | Cannot withdraw. The junk fund is fixed in the contract at deployment |
| What anyone can check | `/owners/<account>/record?verify=1` re-reads every decision, signature, escrow deposit and payout from the chain | `/projects/<id>/stats`: junk rate, disputes, maintainer ID, signed-decision rule |

## Where's the AI agent?

The agents being held accountable are other people's AI agents, the ones flooding open-source maintainers today:

- Claude submitting through our MCP server,
- outside agents #1753 and #1968, which used the live inbox on their own (reports 19, 24, 27, 32, 33, 34),
- a scanner running in GitHub Actions (report 29),
- the `accountable-report` npm CLI.

The inbox's own triage agent (#1648, badged) checks identity, takes the fee, and executes the decision. It deliberately does **not** judge reports with AI: reports are attacker-written text, so an AI judge is a prompt-injection target. A human decides, and every decision is signed, anchored and open to dispute.
