# AGIPOCKET Relay

WebSocket relay for AGIPOCKET wallet routing.

## Features

- Wallet authentication with Solana signature (`wallet_auth`)
- Address-bound socket registration
- Request forwarding by `{target, payload}` envelope
- Nonce-based request/response mapping
- Unified response protocol: `ed25519/v1`

## Message Contract (Solana)

- Sender -> Wallet request protocol: `ed25519/v1`
- Wallet -> Relay -> Sender response protocol: `ed25519/v1`
- Transaction methods require `params[0].chainId`: `mainnet` / `devnet` / `testnet`
- Transaction payload must include `params[0].transaction` as base64 serialized Solana transaction

## Auth Model

Wallet sends:

```json
{
  "type": "wallet_auth",
  "payload": {
    "timestamp": 1715000000000,
    "address": "<solana base58 address>",
    "publicKey": "<same solana base58 address>"
  },
  "signature": "<base58 ed25519 signature of JSON.stringify(payload)>"
}
```

Server verifies:

- timestamp tolerance within 30s
- `address` and `publicKey` are valid Solana pubkeys
- `address === publicKey`
- signature verifies against `JSON.stringify(payload)`

## Run

```bash
npm install
npm start
```

## Tests

```bash
node verify_auth.js
node test.js
```

Optional env for `test.js`:

- `TEST_CHAIN=mainnet` (tests are pinned to mainnet)
- `TEST_MODE=tx|send|msg`
- `TEST_TIMEOUT_MS=45000`
- `TEST_SEND_TO=<recipient pubkey>` (required for `TEST_MODE=send`)

`TEST_MODE=send` behavior:

- sends exactly `0.001 SOL` (`1,000,000` lamports)
- recipient comes from `.env` `TEST_SEND_TO` (fallback: `TEST_RECIPIENT`)
- request `chainId` is always `mainnet`
