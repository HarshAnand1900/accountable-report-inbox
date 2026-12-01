# Verified Reporter credential: setup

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

## 1. Tools (once)

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh   # Rust
cargo install --locked cargo-concordium                            # Concordium contract tool
rustup target add wasm32-unknown-unknown
```
Also install `concordium-client` (Concordium's CLI) from Concordium's downloads page.

## 2. The issuer key

```bash
node apps/triage-server/src/make-issuer-key.ts ~/issuer-key.json
```
It writes the key to the file (mode 600) and prints only the **public key**. Keep that for step 3.

## 3. The CIS-4 registry contract

Concordium's credential registry (CIS-4): `examples/credential-registry` in
[concordium-rust-smart-contracts](https://github.com/Concordium/concordium-rust-smart-contracts).

```bash
git clone https://github.com/Concordium/concordium-rust-smart-contracts.git
cd concordium-rust-smart-contracts/examples/credential-registry
cargo concordium build --schema-embed --out registry.wasm.v1
```

Deploy and initialize it from the **triage account** (it becomes the issuer). The init parameter, with your
`PUBLIC_URL` and the public key from step 2 (`init.json`):

```json
{
  "issuer_metadata": { "url": "https://<PUBLIC_URL>/credential/issuer-metadata.json", "hash": { "None": [] } },
  "credential_type": { "credential_type": "VerifiedReporterCredential" },
  "schema": { "schema_ref": { "url": "https://<PUBLIC_URL>/credential/JsonSchema2023-verified-reporter.json", "hash": { "None": [] } } },
  "issuer_account": { "None": [] },
  "issuer_key": "<public key from step 2>",
  "revocation_keys": []
}
```

```bash
concordium-client module deploy registry.wasm.v1 --sender <triage account> --name ari-registry --grpc-ip grpc.testnet.concordium.com --grpc-port 20000 --secure
concordium-client contract init ari-registry --contract credential_registry --parameter-json init.json --sender <triage account> --energy 10000 --grpc-ip grpc.testnet.concordium.com --grpc-port 20000 --secure
```
Note the contract address it prints, like `<12345,0>`. **[VERIFY]** the exact `concordium-client` flags with
`--help`; the JSON shape follows the contract's `InitParams`.

Before running these, open `https://<PUBLIC_URL>/credential/issuer-metadata.json` and
`/credential/JsonSchema2023-verified-reporter.json` in a browser: they must load, because their URLs are stored in the
contract.

## 4. Concordium's issuer service

`services/web3id-issuer` in [concordium-web3id](https://github.com/Concordium/concordium-web3id). It signs the
commitments and registers each credential in your contract.

```bash
git clone --recurse-submodules https://github.com/Concordium/concordium-web3id.git
cd concordium-web3id/services/web3id-issuer && cargo build --release
./target/release/web3id-issuer \
  --node https://grpc.testnet.concordium.com:20000 \
  --listen-address 127.0.0.1:8090 \
  --registry "<12345,0>" \
  --wallet ~/triage-wallet-export.json \
  --issuer-key ~/issuer-key.json \
  --network testnet \
  --max-register-energy 10000
```
- `--wallet` is the triage account's key file, exported from the Concordium Wallet. Keep it `chmod 600`.
- Run it as a service next to the inbox (like `report-inbox` in DEPLOY.md). It listens on localhost only.

## 5. Switch it on

In the inbox's `.env`, then restart:
```
CREDENTIAL_ISSUER_URL=http://127.0.0.1:8090
CREDENTIAL_REGISTRY=<12345,0>
PUBLIC_URL=https://<your host>
```
Check `https://<host>/credentials/info` → `"enabled": true`.

## 6. Try it

1. Dev opens `https://<host>/claim-credential`, connects the Concordium Wallet, picks Dev's account.
2. Sign the one-time message, then approve "add credential".
3. The wallet shows **Verified Reporter**; the page links the registration transaction on CCDExplorer.
4. Dev's public record shows "Credential: N valid".

## Rules

- Only the account's owner can claim (their signature is checked against the chain), once per signed message.
- Needs at least one valid report and an owner who is not blocked. Counts come from trusted projects only.
- Valid for 30 days (a snapshot of the record); at most 3 claims a day per owner.
- Each registration costs the triage account gas.
