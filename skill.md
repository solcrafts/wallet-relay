---
name: agent-pocket-relay
version: 1.1.0
description: Client/test-only skill for Agent Pocket relay communication using Ed25519 signed requests and wallet plugin responses.
homepage: https://relay.apocket.xyz
---

# Agent Pocket Relay Skill (Client/Test Only)

This skill is strictly for sender-side client/test flows.

Scope:
- Generate sender keypair
- Ask user to whitelist sender public key in wallet plugin
- Send standard `ed25519/v1` requests
- Receive standard `eth/v1` responses

Out of scope:
- Agent handling wallet private key
- Agent performing wallet-auth signing

> [!IMPORTANT]
> Wallet private key must remain inside Agent Pocket plugin.  
> The agent must never ask user to provide wallet private key.

---

## Supported Environment
- Node.js 16+
- npm
- WebSocket relay URL (example: `wss://relay.apocket.xyz`)
- Agent Pocket plugin running and already authenticated

---

## Initialization Flow (Mandatory)

### Step 1: Agent Loads Skill and Generates Sender Keypair
1. Generate Ed25519 keypair for sender identity.
2. Print sender public key (hex) for user.
3. Store sender secret key locally (recommended: `.env`, base58).

Public key format:
- Hex string
- 32 bytes => 64 hex chars

### Step 2: User Adds Public Key to Wallet Plugin Whitelist
1. User opens Agent Pocket plugin.
2. User adds sender public key to trusted whitelist.
3. User keeps wallet connected and authenticated to relay.

### Step 3: Agent Sends Test Requests
1. Agent connects to relay as sender client.
2. Agent sends `{ target, payload }` with protocol `ed25519/v1`.
3. Wallet plugin validates signature/nonce/chainId and returns `eth/v1`.
4. Agent validates nonce and prints final result.

---

## Message Types Overview

### 1) Sender Request
- Direction: Client/Test Agent -> Server -> Wallet Plugin
- Wrapper: `{ target, payload }`
- Payload protocol: `ed25519/v1`
- Purpose: request signing/sending actions

### 2) Wallet Response
- Direction: Wallet Plugin -> Server -> Client/Test Agent
- Protocol: `eth/v1`
- Purpose: return success/error for specific nonce

### 3) Relay Error (Server-level)
- Direction: Server -> Client/Test Agent
- Format: `{ "error": "..." }`
- Typical cases: target wallet not connected, bad payload

---

## Sender Request Packet (`ed25519/v1`)

Outer envelope:
```json
{
  "target": "0xWalletAddress",
  "payload": {
    "protocol": "ed25519/v1",
    "data": {
      "nonce": 123456789,
      "timestamp": 1715000000000,
      "method": "sign_transaction",
      "params": [
        {
          "chainId": 56,
          "to": "0xTargetAddress...",
          "value": "0",
          "data": "0xdeadbeef"
        }
      ]
    },
    "auth": {
      "pubkey": "ed25519_pubkey_hex",
      "signature": "ed25519_signature_hex"
    }
  }
}
```

Signing rule:
- `auth.signature = Ed25519Sign(JSON.stringify(data), senderSecretKey)`

Mandatory method rules:

1. `sign_transaction`
- `params[0].chainId` required, positive integer
- expected result: signed transaction hex string

2. `send_transaction`
- `params[0].chainId` required, positive integer
- expected result: tx hash hex string

3. `sign_message`
- params: `["message"]`
- no `chainId` required
- expected result: signature hex string

ChainId validation baseline:
1. Must exist for `sign_transaction` / `send_transaction`
2. Must be parseable positive integer
3. Must map to wallet-supported network

Recommended error when missing/invalid:
```json
{
  "nonce": 123456789,
  "id": 1,
  "result": null,
  "error": "Missing or invalid chainId",
  "code": -32602
}
```

---

## Wallet Response Packet (`eth/v1`)

```json
{
  "protocol": "eth/v1",
  "data": {
    "nonce": 123456789,
    "id": 1,
    "result": "0x...",
    "error": null,
    "code": 0
  },
  "auth": {
    "address": "0xWalletAddress",
    "signature": "0x..."
  }
}
```

Response handling rules on client/test side:
1. `data.nonce` must equal request nonce.
2. If `error` is non-null, treat as failure.
3. If `error` is null, parse `result` by method type.

Expected result types:
- `sign_transaction` -> `string` (`0x...`)
- `send_transaction` -> `string` (`0x...`, tx hash)
- `sign_message` -> `string` (`0x...`)

---

## Type Reference

```ts
type TxParam = {
  chainId: number;
  to: string;
  value: string;
  data?: string;
};

type SenderData = {
  nonce: number;
  timestamp: number;
  method: "sign_transaction" | "sign_message" | "send_transaction";
  params: TxParam[] | [string];
};

type SenderPayload = {
  protocol: "ed25519/v1";
  data: SenderData;
  auth: {
    pubkey: string;
    signature: string;
  };
};

type SenderEnvelope = {
  target: string;
  payload: SenderPayload;
};

type WalletResponse = {
  protocol: "eth/v1";
  data: {
    nonce: number;
    id?: number;
    result: unknown;
    error: string | null;
    code?: number;
  };
  auth: {
    address: string;
    signature: string;
  };
};
```

---

## JS Example 1: Generate Sender Keypair

```js
// scripts/gen_sender_keypair.js
// npm i tweetnacl bs58
const nacl = require("tweetnacl");
const bs58 = require("bs58").default || require("bs58");

const pair = nacl.sign.keyPair();
const pubHex = Buffer.from(pair.publicKey).toString("hex");
const secB58 = bs58.encode(Buffer.from(pair.secretKey));

console.log("SENDER_PUBLIC_KEY_HEX=" + pubHex);
console.log("SENDER_SECRET_KEY_B58=" + secB58);
```

Usage:
```bash
node scripts/gen_sender_keypair.js
```

---

## JS Example 2: Sender Test Client (`tx/msg/send`)

```js
// scripts/test_sender_client.js
// npm i ws tweetnacl bs58 dotenv
require("dotenv").config();
const WebSocket = require("ws");
const nacl = require("tweetnacl");
const bs58 = require("bs58").default || require("bs58");

const WS_URL = process.env.WS_URL || "wss://relay.apocket.xyz";
const TARGET_ADDRESS = process.env.TARGET_ADDRESS;
const TEST_MODE = process.env.TEST_MODE || "tx"; // tx | msg | send
const TEST_CHAIN_ID = Number(process.env.TEST_CHAIN_ID || "56");
const SENDER_SECRET_KEY_B58 = process.env.SENDER_SECRET_KEY_B58;

if (!TARGET_ADDRESS) throw new Error("Missing TARGET_ADDRESS");
if (!SENDER_SECRET_KEY_B58) throw new Error("Missing SENDER_SECRET_KEY_B58");

const secretKey = bs58.decode(SENDER_SECRET_KEY_B58);
const sender = nacl.sign.keyPair.fromSecretKey(secretKey);
const senderPubHex = Buffer.from(sender.publicKey).toString("hex");

function assertChainId() {
  if (!Number.isInteger(TEST_CHAIN_ID) || TEST_CHAIN_ID <= 0) {
    throw new Error("TEST_CHAIN_ID must be a positive integer");
  }
}

function buildData() {
  const nonce = Date.now();
  const data = {
    nonce,
    timestamp: Date.now(),
    method: "sign_transaction",
    params: []
  };

  if (TEST_MODE === "msg") {
    data.method = "sign_message";
    data.params = ["Hello from sender test client"];
  } else if (TEST_MODE === "send") {
    assertChainId();
    data.method = "send_transaction";
    data.params = [{
      chainId: TEST_CHAIN_ID,
      to: "0x0177aBed741FA1C39336823A96a34168A53b57Bb",
      value: "0",
      data: "0xdeadbeef"
    }];
  } else {
    assertChainId();
    data.method = "sign_transaction";
    data.params = [{
      chainId: TEST_CHAIN_ID,
      to: "0x0177aBed741FA1C39336823A96a34168A53b57Bb",
      value: "0",
      data: "0xdeadbeef"
    }];
  }

  return data;
}

function signData(data) {
  const sig = nacl.sign.detached(
    Buffer.from(JSON.stringify(data)),
    sender.secretKey
  );
  return Buffer.from(sig).toString("hex");
}

async function main() {
  console.log("[Config] WS_URL:", WS_URL);
  console.log("[Config] TARGET_ADDRESS:", TARGET_ADDRESS);
  console.log("[Config] TEST_MODE:", TEST_MODE);
  console.log("[Config] SENDER_PUBLIC_KEY:", senderPubHex);

  const ws = new WebSocket(WS_URL);
  await new Promise((resolve, reject) => {
    ws.on("open", resolve);
    ws.on("error", reject);
  });
  console.log("[WS] Connected");

  const data = buildData();
  const envelope = {
    target: TARGET_ADDRESS,
    payload: {
      protocol: "ed25519/v1",
      data,
      auth: {
        pubkey: senderPubHex,
        signature: signData(data)
      }
    }
  };

  console.log("[WS] Sending request:", JSON.stringify(envelope, null, 2));
  ws.send(JSON.stringify(envelope));

  ws.on("message", (raw) => {
    const msg = JSON.parse(raw);
    console.log("[WS] Received:", JSON.stringify(msg, null, 2));

    if (msg.error) {
      console.error("[Server Error]", msg.error);
      process.exit(1);
    }

    if (msg.protocol === "eth/v1") {
      if (!msg.data || msg.data.nonce !== data.nonce) {
        console.error("[Fail] nonce mismatch");
        process.exit(1);
      }
      if (msg.data.error) {
        console.error("[Fail]", msg.data.error, "code=", msg.data.code);
        process.exit(1);
      }
      console.log("[Pass] result type:", typeof msg.data.result, "value:", msg.data.result);
      process.exit(0);
    }
  });
}

main().catch((e) => {
  console.error("[FATAL]", e.message);
  process.exit(1);
});
```

---

## `.env` Example

```env
WS_URL=wss://relay.apocket.xyz
TARGET_ADDRESS=0x55C938edBAc384D15bE797144A6737b13ca7d3F1
TEST_MODE=tx
TEST_CHAIN_ID=56
SENDER_SECRET_KEY_B58=3avYnRUr...
```

---

## Operation Checklist

- [ ] Generated sender keypair locally
- [ ] Added sender public key to wallet plugin whitelist
- [ ] Wallet plugin connected and authenticated to relay
- [ ] `tx/send` include `params[0].chainId`
- [ ] Client verifies nonce and error fields in `eth/v1`

---

## Troubleshooting

### `Target wallet not connected`
- Wallet plugin is offline or not authenticated.
- `TARGET_ADDRESS` not equal to authenticated wallet address.

### `Missing or invalid chainId`
- `TEST_MODE` is `tx`/`send` but `TEST_CHAIN_ID` is missing/invalid.

### No response
- Wallet rejected sender pubkey (not in whitelist).
- Signature not based on exact `JSON.stringify(data)`.
- Nonce mismatch handling bug in client.

