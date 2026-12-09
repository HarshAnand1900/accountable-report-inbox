# Deploy: put your inbox online (VPS, HTTPS, GitHub App)

For inbox operators, after [RUNNING.md](RUNNING.md) works on your own machine. Maintainers who just want to use an
existing inbox need none of this: see [MAINTAINERS.md](MAINTAINERS.md). Agent operators: [AGENTS.md](AGENTS.md).

Everything here is testnet only. You do every step that involves a key or an account yourself; never paste keys into chat
or commit them.

**No VPS yet?** A tunnel gives your laptop's server a public HTTPS URL, enough for the GitHub App:
`cloudflared tunnel --url http://localhost:3000` prints `https://<random>.trycloudflare.com`. Use it as `<host>` in §3–4.
The URL changes on every restart, so update the App's webhook URL, callback URL and `PUBLIC_URL` each time.

## 1. Server on the VPS (Ubuntu)

Use an **Ubuntu 24.04** image (Caddy is in its package list) and attach an **Elastic IP**, so the address (and the
sslip.io host and webhook URL) survives a stop/start.
AWS security group: allow inbound **22** (SSH, your IP only), **80** and **443**. Do **not** open 3000; Caddy fronts it.

The VPS is the inbox, not an agent: its `.env` needs only the triage settings (facilitator, `PAY_TO_ACCOUNT`,
`TRIAGE_PRIVATE_KEY`, `KEEP_ACCOUNT`, tokens, `PUBLIC_URL`, `GITHUB_*`). Leave `REPORTER_*` and `AGENT_KEY` out; agent keys
stay on the agents' machines.

**Move the data, not only the code:** stop the local server, then copy `apps/triage-server/data/triage.db` and
`used-transactions.json` to the same path on the VPS (`scp`). Otherwise the hosted inbox starts with no records, and
`used-transactions.json` is what stops one payment from counting twice. From then on run only the VPS server.

```bash
# Node 24 via nvm (same as local)
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash && . ~/.nvm/nvm.sh && nvm install 24
git clone https://github.com/HarshAnand1900/accountable-report-inbox.git && cd accountable-report-inbox
(cd apps/triage-server && npm ci) && (cd apps/reporter-agent && npm ci)
cp .env.example .env && chmod 600 .env && nano .env   # fill it in on the box, like local
node --test "apps/triage-server/test/*.test.ts" "apps/reporter-agent/test/*.test.ts" "packages/shared/*.test.ts"
```

Run it as a service, so it restarts on crash and on reboot (`/etc/systemd/system/report-inbox.service`):

```ini
[Unit]
Description=Accountable Report Inbox
After=network-online.target

[Service]
User=ubuntu
WorkingDirectory=/home/ubuntu/accountable-report-inbox
ExecStart=/home/ubuntu/.nvm/versions/node/v24.10.0/bin/node --env-file=.env apps/triage-server/src/server.ts
Restart=always

[Install]
WantedBy=multi-user.target
```

Adjust `User`, the paths and the Node version to what `whoami`, `pwd` and `which node` print. Then:
`sudo systemctl daemon-reload && sudo systemctl enable --now report-inbox && journalctl -u report-inbox -f`

**Optional: the public `/status` page.** A timer runs the read-only live checks (`npm run check:live`) every 6 hours and
saves the result in `apps/triage-server/data/status.json`, which `/status` shows. It reads only and needs no keys (no
`--env-file`). Set `INBOX=` in the service if your inbox isn't `https://accountable-inbox.duckdns.org`.

`/etc/systemd/system/report-inbox-check.service`:

```ini
[Unit]
Description=Accountable Report Inbox: live checks for /status

[Service]
Type=oneshot
User=ubuntu
WorkingDirectory=/home/ubuntu/accountable-report-inbox
ExecStart=/home/ubuntu/.nvm/versions/node/v24.10.0/bin/node apps/triage-server/src/status-check.ts
```

`/etc/systemd/system/report-inbox-check.timer`:

```ini
[Unit]
Description=Run the live checks every 6 hours

[Timer]
OnBootSec=5min
OnUnitActiveSec=6h

[Install]
WantedBy=timers.target
```

Then `sudo systemctl daemon-reload && sudo systemctl enable --now report-inbox-check.timer`, and run it once now with
`sudo systemctl start report-inbox-check` (takes about a minute; `journalctl -u report-inbox-check` shows the result).

## 2. HTTPS with Caddy (GitHub webhooks need HTTPS)

No domain needed: `sslip.io` turns your IP into a hostname (`3-110-20-5.sslip.io` → `3.110.20.5`).

```bash
sudo apt update && sudo apt install -y caddy   # if "Unable to locate", add Caddy's apt repo (caddyserver.com/docs/install)
echo '<your-ip-with-dashes>.sslip.io {
  reverse_proxy localhost:3000
}' | sudo tee /etc/caddy/Caddyfile && sudo systemctl reload caddy
```

Caddy gets a Let's Encrypt certificate by itself. Check with `curl https://<host>/health` → `{"status":"ok"}`.
Set `PUBLIC_URL=https://<host>` in `.env`. The site is then at `https://<host>/` (maintainer app: `/app`).

**A nicer name later** (e.g. a free DuckDNS name pointed at the same IP): list both names on the Caddyfile's first line
(`<ip>.sslip.io, <name>.duckdns.org {`), reload Caddy, set `PUBLIC_URL` to the new name, and update the GitHub App's
homepage, callback (add, keep the old one) and webhook URLs. **Keep serving the old name** if the CIS-4 registry was
created with it, and set `CREDENTIAL_DOCS_URL=https://<old host>` ([CREDENTIAL.md](CREDENTIAL.md)): the registry's
document URLs on chain can't change.

## 3. GitHub App

1. GitHub → Settings → Developer settings → GitHub Apps → **New GitHub App**.
   - Webhook URL: `https://<host>/github/webhook`. Webhook secret: `openssl rand -hex 32` (keep it for `.env`).
   - Repository permissions: **Pull requests: Read and write** (commenting or labelling a PR through the Issues API
     still needs PR write; Issues write alone gets `403 Resource not accessible by integration`), **Issues: Read and
     write**, Metadata: Read-only.
   - Subscribe to events: **Pull request** (left column, not "Pull request review").
   - Where can it be installed: **Any account**, so other maintainers can install it on their repos (one server, many
     projects). Pick "Only on this account" while you test alone.
   - For "Log in with GitHub": **Callback URL** `https://<host>/auth/github/callback`. Leave "Request user
     authorization (OAuth) during installation" off.
2. Create it, note the **App ID** and **Client ID**, then **Generate a new client secret** and **Generate a private
   key** (a `.pem` download).
   Copy it to the VPS (`scp key.pem ubuntu@<ip>:~/github-app.pem`, then `chmod 600 ~/github-app.pem`). Never commit it.
3. **Install App** on your demo repo (e.g. `HarshAnand1900/demo-lib`, a small public repo you create for the demo).
4. In `.env` on the VPS, then `sudo systemctl restart report-inbox`:
   ```
   GITHUB_APP_ID=<app id>
   GITHUB_APP_PRIVATE_KEY_PATH=/home/ubuntu/github-app.pem
   GITHUB_WEBHOOK_SECRET=<the secret>
   GITHUB_CLIENT_ID=<client id>
   GITHUB_CLIENT_SECRET=<client secret>
   GITHUB_REPOS=            # optional allowlist; empty = every repo the App is installed on
   ```
5. **Log in:** open `https://<host>/` → **Log in with GitHub**. You see a project for every repo where you are admin or
   maintainer and the App is installed (sessions last 8 hours; HttpOnly, SameSite=Strict cookie). Tokens still work
   for scripts, and "Run auto-refund" stays operator-token only.

**How projects work:** each repo the App is installed on becomes a project with id `gh-<GitHub repo id>` (e.g.
`gh-912345678`), created the moment the App is installed. It's keyed by GitHub's permanent repo id, so a rename keeps
the project, and someone who later takes an old name can't see its reports. Agents submit to
`https://<host>/projects/gh-<id>/reports`. The dashboard shows that address and a ready line for the repo's
`SECURITY.md`. The `.env` project (`PROJECT_ID`, default `demo`) still exists for token-only use.

**Whose decisions count toward reputation:** only **trusted projects**: the `.env` project plus any listed in
`TRUSTED_PROJECTS=gh-1,gh-2`. A new project's decisions count only inside that project, so nobody can farm a good
name by installing the App on their own repo and marking their own agent valid. Add a project to `TRUSTED_PROJECTS`
once you know its maintainers. The public record (`/owners/<account>/record`) marks each decision with `counts`.

**Abuse limits:** `SUBMITS_PER_MINUTE` (default 30) per client address on the submit routes. A New agent may have one
open report **per project**.

**Other maintainers** can now use your inbox: send them `https://<host>/` and [MAINTAINERS.md](MAINTAINERS.md) (log in
with GitHub, install the App, log in again, copy the SECURITY.md line).

## 4. The GitHub demo

1. From a **second GitHub account** (an outsider), fork the demo repo and open a PR whose description includes
   `Agent badge: <your test agent's token address>`.
2. The bot comments with instructions within seconds. If not: GitHub App → Advanced → Recent Deliveries shows the
   response, and `journalctl -u report-inbox` shows server errors.
3. Put the PR URL in `apps/reporter-agent/reports/pr.json` (`ref`) and submit from your laptop against the VPS:
   `TRIAGE_URL=https://<host> PROJECT_ID=gh-<id from the dashboard> node --env-file=.env apps/reporter-agent/src/report.ts apps/reporter-agent/reports/pr.json`
   (`PROJECT_ID` must be the repo's project, or the bot won't touch the PR.)
4. The PR gets the `verified-agent` label and a comment with the fee link. Decide in the dashboard; the PR gets
   `report-valid` (or junk) and a comment with the refund and anchor links.

Proven live on Dec 1, 2026 (fork PR on `demo-lib`): GitHub Apps can comment on and label pull requests from forks.

## 5. Agents and their MCP tool

Nothing to deploy: the MCP server runs on each **agent's** machine, because it holds that agent's keys. The inbox
server never needs agent keys. Point agents at your host (`TRIAGE_URL=https://<host>`, plus your triage account's
agent number as `INBOX_AGENT`) and send them [AGENTS.md](AGENTS.md), which has setup for Claude Code, Claude Desktop,
Cursor, VS Code and Windows-via-WSL.

## 6. Optional: euro fees (EURQ)

Projects can charge in EURQ, Quantoz's regulated euro stablecoin (a Protocol-Level Token), instead of CCD (switch in
Settings). EURQ has no allow-list, only a deny list, so any account can pay and receive it; the triage account needs
CCD for gas too. Testnet EURQ: ask Concordium on Discord. Any other 6-decimal token works the same way (e.g. `EUDemo`,
which has an allow-list: then `PAY_TO_ACCOUNT`, `KEEP_ACCOUNT` and every paying agent must be on it). In `.env`:

```
EURO_TOKEN=EURQ
TRUSTED_ANCHORERS=<new triage account>,<old triage account>   # only if you moved to a new triage account
```

The server checks at start that the token has 6 decimals. If `PAY_TO_ACCOUNT` changed, register a badged agent for it
(agentcards.site/claim): agents refuse to pay an account without one, and the server warns at start.

## 7. Optional: "Try both sides" for judges

Lets a visitor of `/judges` send a real paid report as a demo agent and then decide it as the maintainer. Each run is
real on testnet: the demo agent pays 50 CCD over x402 into a separate `judge-demo` project, and the visitor's Valid
refunds it or Junk sends it to `KEEP_ACCOUNT`, followed by the on-chain record.

1. In the wallet, make a **new account** just for this (same identity is fine). Give it test CCD from the faucet.
2. Claim a badge for it at [agentcards.site/claim](https://agentcards.site/claim). Note the badge's token address.
3. On the VPS, install the agent SDK's packages once: `cd ~/accountable-report-inbox/apps/reporter-agent && npm ci`.
4. Add to the VPS `.env`, then `sudo systemctl restart report-inbox`:
   ```
   DEMO_AGENT_ACCOUNT=<the new account's address>
   DEMO_AGENT_KEY=<its private key: wallet → Export private key>
   DEMO_AGENT_BADGE=<its badge token address>
   DEMO_RUNS_PER_DAY=30
   ```
5. Open `/judges`: step 2 "Try both sides" appears.

Guardrails:
- Only that account may submit to `judge-demo`. It always pays the New fee and has no open-report limit, so judges'
  Junk clicks never block it.
- `judge-demo` isn't a trusted project, so its decisions never count toward anyone's reputation.
- One run at a time (a payment that hangs is given up after 2 minutes), one run per visitor every 3 minutes and 3 a
  day, `DEMO_RUNS_PER_DAY` runs a day in all. Runs need a JSON request, so other websites can't start them from their
  visitors' browsers. A visitor can decide only the
  report their own click created (a secret ticket, 2 hours).

Cost per run: about 10 CCD of triage gas for the refund or junk transfer and the record. On Junk, the 50 CCD fee goes
back to the demo account (on this demo project only), so only gas is spent. Keep both accounts topped up. A run nobody
decides is refunded by the 30-day job. A restart ends open tickets; those reports wait for that refund.

## 8. Optional: the escrow contract (CCD fees held by a contract, not the inbox)

Build on the laptop (WSL; the VPS is too small), from the repo root:

```bash
cd contracts/escrow
cargo concordium build --schema-embed --out concordium-out/module.wasm.v1   # cargo-concordium + toolchain 1.85 with wasm32v1-none
cargo concordium build --out concordium-out/mock-registry.wasm.v1 -- --features mock-registry   # test-only registry stand-in
cargo test                                                                  # 8 tests: real registry answer + simulated chain
# for the module you deploy, use a reproducible build with an embedded source link (Docker running):
cargo concordium build --verifiable --source-link <raw URL of release/v2/module.wasm.v1.tar on GitHub> --out release/v2/module.wasm.v1
```

Commit `release/v2` and push (the source link must resolve), then pull on the VPS. Then, on the VPS (testnet transactions paid by the triage account,
which becomes the contract's operator):

```bash
node --env-file=.env apps/triage-server/src/deploy-escrow.ts deploy contracts/escrow/release/v2/module.wasm.v1   # checks REGISTRY_CONTRACT (default <12802,0>) answers first
# put the printed ESCROW_CONTRACT=<index,0> in .env, then register each project's maintainer account (once per project):
# Maintainers normally turn escrow on themselves (Settings → Turn on escrow, POST /projects/:id/escrow).
# For a token-only project you can also register by hand:
node --env-file=.env apps/triage-server/src/deploy-escrow.ts maintainer demo <maintainer account>
# Moving from an older contract: set ESCROW_CONTRACT_V1=<old index,0> too (old reports are read and decided there),
# and copy each escrow project's maintainer (no account = read from the old contract):
node --env-file=.env apps/triage-server/src/deploy-escrow.ts maintainer demo
sudo systemctl restart report-inbox
```

**Mainnet:** the same command with `CCD_NET=mainnet` uses the mainnet node, the mainnet Agent Registry `<10082,0>`
(CIS-8004, same module as testnet's `<12802,0>`) and mainnet explorer links. Use a separate env file with a mainnet
operator account, its key and a different `KEEP_ACCOUNT`; deploying the committed `release/v2/module.wasm.v1` gives the
same module reference as testnet (`78301fbd…`), source link included. A module deploy plus init is roughly 6,000
energy (about €0.12 at €0.00002 per energy).

```bash
node --env-file=.env.mainnet apps/triage-server/src/deploy-escrow.ts deploy contracts/escrow/release/v2/module.wasm.v1
```

- The junk fund is `KEEP_ACCOUNT` at deploy time, fixed in the contract forever.
- The maintainer decides from the dashboard: Valid / Junk / Duplicate open the Concordium Wallet with a `decide`
  transaction (a little gas, paid by the maintainer). Register the account that proved the project's maintainer ID.
- Only new CCD reports of registered projects use the escrow; reports from before keep the old path.
- Check it: `curl $B/escrow` shows the contract; each escrow report's queue row links its deposit transaction.

## Operating notes

- Back up `apps/triage-server/data/triage.db` (reports and records). The anchors on-chain are the public backup of
  every decision; `/owners/<account>/record?verify=1` checks them.
- Keep the triage account topped up: each decision costs about 10 testnet CCD in gas (transfer + RegisterData).
- For a clean demo, stop the service and move `triage.db` aside; a new one is created on start.
