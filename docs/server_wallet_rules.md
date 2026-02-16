# WebSocket Wallet Authentication Rules

To prevent unauthorized clients from masquerading as a specific Wallet Address (hijacking the routing), the Wallet must Authenticate itself immediately upon connection.

## 1. Auth Handshake (Wallet -> Server)

**Trigger**: Immediately after WebSocket `onopen`.

### Payload Structure
```json
{
  "type": "wallet_auth",
  "payload": {
    "timestamp": 1715000000000, // Current Milliseconds
    "address": "0x123...",       // Ethereum Address (The claimed identity)
    "publicKey": "0x04..."       // Full Uncompressed Public Key (Optional but recommended for encryption)
  },
  "signature": "0x..."           // Ethereum Signature of JSON.stringify(payload)
}
```

## 2. Signing Rules
1.  **Content**: Serialize the `payload` object to a JSON string.
    *   *Note*: Ensure key order is consistent or use a canonical serializer. For this spec, assumed standard `JSON.stringify`.
2.  **Signer**: Use the **Ethereum Private Key** of the `address`.
3.  **Algorithm**: EIP-191 (`personal_sign` standard).

## 3. Server Verification Logic
Upon receiving a message of `type: "wallet_auth"`:

1.  **Timestamp Check**:
    *   Verify `abs(server_time - payload.timestamp) < 30000ms` (30 seconds tolerance).
    *   Prevent replay of old auth packets.
2.  **Signature Recovery**:
    *   Recover the address from `signature` and `payload`.
    *   `recoveredAddress = verifyMessage(JSON.stringify(payload), signature)`
3.  **Identity Match**:
    *   Verify `recoveredAddress.toLowerCase() === payload.address.toLowerCase()`.
4.  **Registration**:
    *   If valid, register the WebSocket connection as the active route for `payload.address`.
    *   If invalid, close the connection.

## 4. Reconnection
If the connection drops, the Wallet must generate a **NEW** handshake with a fresh timestamp.
