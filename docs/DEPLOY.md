# Deploy: VPS, HTTPS, GitHub App, and the agent's MCP tool

Everything here is testnet only. You do every step that involves a key or an account yourself; never paste keys into chat
or commit them.

## 1. Server on the VPS (Ubuntu)

AWS security group: allow inbound **22** (SSH, your IP only), **80** and **443**. Do **not** open 3000; Caddy fronts it.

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

## 2. HTTPS with Caddy (GitHub webhooks need HTTPS)

No domain needed: `sslip.io` turns your IP into a hostname (`3-110-20-5.sslip.io` → `3.110.20.5`).

```bash
sudo apt install -y caddy
echo '<your-ip-with-dashes>.sslip.io {
  reverse_proxy localhost:3000
}' | sudo tee /etc/caddy/Caddyfile && sudo systemctl reload caddy
```

Caddy gets a Let's Encrypt certificate by itself. Check with `curl https://<host>/health` → `{"status":"ok"}`.
Set `PUBLIC_URL=https://<host>` in `.env`. The dashboard is then at `https://<host>/dashboard`.

## 3. GitHub App

1. GitHub → Settings → Developer settings → GitHub Apps → **New GitHub App**.
   - Webhook URL: `https://<host>/github/webhook`. Webhook secret: `openssl rand -hex 32` (keep it for `.env`).
   - Repository permissions: **Pull requests: Read-only**, **Issues: Read and write** (PR comments and labels go
     through the Issues API), Metadata: Read-only.
   - Subscribe to events: **Pull request**.
   - Where can it be installed: Only on this account.
2. Create it, note the **App ID**, then **Generate a private key** (a `.pem` download).
   Copy it to the VPS (`scp key.pem ubuntu@<ip>:~/github-app.pem`, then `chmod 600 ~/github-app.pem`). Never commit it.
3. **Install App** → only on the demo repo (e.g. `HarshAnand1900/demo-lib`, a small public repo you create for the demo).
4. In `.env` on the VPS, then `sudo systemctl restart report-inbox`:
   ```
   GITHUB_APP_ID=<app id>
   GITHUB_APP_PRIVATE_KEY_PATH=/home/ubuntu/github-app.pem
   GITHUB_WEBHOOK_SECRET=<the secret>
   GITHUB_REPOS=HarshAnand1900/demo-lib
   ```

## 4. The GitHub demo

1. From a **second GitHub account** (an outsider), fork the demo repo and open a PR whose description includes
   `Agent badge: JyP9USAeM9wq5pCT1iDJi`.
2. The bot comments with instructions within seconds. If not: GitHub App → Advanced → Recent Deliveries shows the
   response, and `journalctl -u report-inbox` shows server errors.
3. Put the PR URL in `apps/reporter-agent/reports/pr.json` (`ref`) and submit from your laptop against the VPS:
   `TRIAGE_URL=https://<host> node --env-file=.env apps/reporter-agent/src/report.ts apps/reporter-agent/reports/pr.json`
4. The PR gets the `verified-agent` label and a comment with the fee link. Decide in the dashboard; the PR gets
   `report-valid` (or junk) and a comment with the refund and anchor links.

**[VERIFY on the first run]** that the App can comment and label on a PR **from a fork**. Apps act on the base repo, so
this should work (the fork restriction applies to Actions tokens, not Apps), but it isn't proven yet.

## 5. Give an AI agent the inbox as a tool (MCP)

The MCP server runs on the agent's machine (it holds the agent's keys from `.env`), not on the VPS.
Claude Code (run inside WSL, from the repo root):

```bash
claude mcp add report-inbox -- node --env-file="$PWD/.env" "$PWD/apps/reporter-agent/src/mcp-server.ts"
```

Set `TRIAGE_URL` in that `.env` to the VPS URL. In Claude: *"Check my reputation, then submit this bug report to the
demo project: …"*. Claude calls `my_reputation`, then `submit_report`, which signs, checks the inbox's badge, pays the
fee over x402 (at most `MAX_FEE_CCD`) and returns the result. Any MCP client works the same way (stdio, one command).

## Operating notes

- Back up `apps/triage-server/data/triage.db` (reports and records). The anchors on-chain are the public backup of
  every decision; `/owners/<account>/record?verify=1` checks them.
- Keep the triage account topped up: each decision costs about 10 testnet CCD in gas (transfer + RegisterData).
- For a clean demo, stop the service and move `triage.db` aside; a new one is created on start.
