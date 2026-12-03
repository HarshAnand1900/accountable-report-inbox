# Verified Reporter credential: setup (for inbox operators)

Agent owners don't need this page: they claim their credential at `https://<inbox>/claim-credential` with the
Concordium Browser Wallet. This page is for whoever runs the inbox and wants to switch credentials on.

The inbox can issue an agent owner a **Verified Reporter** credential (Concordium Web3 ID) into their own Concordium
Wallet: their valid and junk counts and tier, signed by the inbox and registered in a CIS-4 contract. Any other site can
check it with a zero-knowledge proof (for example "validReports ≥ 3") without asking the inbox.

```mermaid
sequenceDiagram
  participant O as Owner (Concordium Wallet)
  participant I as Inbox (/claim-credential)
  participant W as web3id-issuer (Concordium)
  participant R as CIS-4 registry contract
  O->>I: ask to claim (owner account)
  I-->>O: one-time message + the record values
  O->>O: sign the message with the owner account
  O->>O: wallet: add credential? (gives its holder key)
  O->>I: holder key + signed message
  I->>I: signature by the owner account? still eligible?
  I->>W: issue(holder key, values)
  W->>R: registerCredential
  W-->>I: signed commitments (proof + randomness)
  I-->>O: wallet stores the credential
```

The inbox code is done ([`credential.ts`](../apps/triage-server/src/credential.ts), the routes in
[`app.ts`](../apps/triage-server/src/app.ts), the page [`credential.html`](../apps/triage-server/src/web/credential.html)).
It switches on when `CREDENTIAL_ISSUER_URL` and `CREDENTIAL_REGISTRY` are set. Three things need setting up once, by you,
**on the VPS** (the credential documents must stay at one public URL; a tunnel URL changes):

Everything is testnet. Keys never go in chat or in the repo.

## 1. Build on a laptop (once)

The VPS (2 GB RAM) is too small to compile these; build on any Linux/WSL machine and copy the results over.

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
cargo install --locked cargo-concordium
rustup target add wasm32v1-none

# CIS-4 registry contract → registry.wasm.v1 (schema embedded)
git clone --recurse-submodules https://github.com/Concordium/concordium-rust-smart-contracts.git
cd concordium-rust-smart-contracts/examples/credential-registry && cargo concordium build --out registry.wasm.v1 && cd -

# Concordium's issuer service (needs glibc ≥ 2.34; Ubuntu 24.04 has it)
git clone --recurse-submodules https://github.com/Concordium/concordium-web3id.git
cd concordium-web3id/services/web3id-issuer && cargo build --release && cd -

scp -i <your .pem> concordium-rust-smart-contracts/examples/credential-registry/registry.wasm.v1 \
  concordium-web3id/target/release/web3id-issuer ubuntu@<VPS>:~/
```

## 2. The issuer key (on the VPS)

```bash
node apps/triage-server/src/make-issuer-key.ts ~/issuer-key.json
```
It writes `{signKey, verifyKey}` (hex) to the file, mode 600, and prints only the **public key**.

## 3. Create the registry (on the VPS, two testnet transactions)

The inbox must already be running at `PUBLIC_URL` (the script checks that the credential documents load, because their
URLs are stored in the contract). The triage account from `.env` sends and pays for both transactions.

**The issuer is its own account.** Make a new account in the Concordium Wallet and fund it from the faucet. Not the
triage account: `web3id-issuer` counts the account's transaction numbers (nonces) itself from startup, so a refund or
anchor from a shared account would make its next registration fail until a restart. It also keeps the key that holds
the fees off the issuer's file.

```bash
node --env-file=.env apps/triage-server/src/deploy-registry.ts ~/registry.wasm.v1 <public key from step 2> <issuer account>
```
It deploys the module (skipped if already on chain), creates the registry with credential type
`VerifiedReporterCredential` and our schema, and prints `CREDENTIAL_REGISTRY=<index,0>` plus CCDExplorer links.

## 4. Run Concordium's issuer service (on the VPS)

`--wallet` is the **issuer account's** key file, exported from the Concordium Wallet (copy it yourself, `chmod 600`).

```bash
chmod +x ~/web3id-issuer
~/web3id-issuer \
  --node https://grpc.testnet.concordium.com:20000 \
  --listen-address 127.0.0.1:8090 \
  --registry "<index,0>" \
  --wallet ~/issuer-wallet-export.json \
  --issuer-key ~/issuer-key.json \
  --network testnet \
  --max-register-energy 10000
```
Run it as a systemd service next to `report-inbox` (DEPLOY.md). It listens on localhost only.

## 5. Switch it on

In the inbox's `.env`, then restart:
```
CREDENTIAL_ISSUER_URL=http://127.0.0.1:8090
CREDENTIAL_REGISTRY=<12345,0>
PUBLIC_URL=https://<your host>
```
Check `https://<host>/credentials/info` → `"enabled": true`.

The registry stores its schema and metadata URLs on chain, built from `PUBLIC_URL` at deploy time, and they can't be
changed. If the site later moves to another name, keep serving the old one and set
`CREDENTIAL_DOCS_URL=https://<old host>`, so new credentials and the served schema keep matching the registry.
(Our registry `<13200,0>` uses `https://13-238-253-29.sslip.io`.)

## 6. Try it

1. Dev opens `https://<host>/claim-credential`, connects the Concordium Wallet, picks Dev's account.
2. Sign the one-time message, then approve "add credential".
3. The wallet shows **Verified Reporter**; the page links the registration transaction on CCDExplorer.
4. Dev's public record shows "Credential: N valid".

## Rules

- Only the account's owner can claim (their signature is checked against the chain), once per signed message.
- Needs at least one valid report and an owner who is not blocked. Counts come from trusted projects only.
- Valid for 7 days (a snapshot of the record; no on-chain revocation yet). One claim at a time per owner, at most 3 a day, and a new one only when the record changed or the current one expires within 2 days.
- Shown on the record only once its registration is final on chain.
- It belongs to the wallet key it was issued to, not the account: an owner could issue their record into someone else's wallet. Verifiers who care ask for an account proof in the same presentation.
- Each registration costs the triage account gas.
