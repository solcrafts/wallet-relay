require('dotenv').config();
const WebSocket = require('ws');
const http = require('http');
const nacl = require('tweetnacl');
const bs58Module = require('bs58');
const { PublicKey } = require('@solana/web3.js');
const bs58 = bs58Module.default || bs58Module;

const PORT = process.env.PORT || 8080;
const server = http.createServer();
const wss = new WebSocket.Server({ server });

// Map: walletAddress (base58) -> WebSocket
const wallets = new Map();

// Map: RequestID (nonce + walletAddress) -> Sender WebSocket
const requestMap = new Map();

function isValidSolanaAddress(address) {
  try {
    // Throws on invalid base58 or invalid length
    new PublicKey(address);
    return true;
  } catch {
    return false;
  }
}

function verifySolanaSignature(message, signatureBase58, pubkeyBase58) {
  try {
    const messageBytes = Buffer.from(message, 'utf8');
    const signature = bs58.decode(signatureBase58);
    const publicKeyBytes = bs58.decode(pubkeyBase58);
    return nacl.sign.detached.verify(messageBytes, signature, publicKeyBytes);
  } catch (err) {
    console.error('Signature verification error:', err.message);
    return false;
  }
}

// Helper: Verify Wallet Auth Signature using Solana ed25519
async function verifyWalletAuth(payload, signature) {
  try {
    const now = Date.now();
    if (Math.abs(now - payload.timestamp) > 30000) {
      console.warn(`Auth failed: Timestamp out of range (${now} vs ${payload.timestamp})`);
      return null;
    }

    const address = payload.address;
    const publicKey = payload.publicKey || payload.address;

    if (!isValidSolanaAddress(address) || !isValidSolanaAddress(publicKey)) {
      console.warn('Auth failed: Invalid Solana address/publicKey format');
      return null;
    }

    // Require address to match public key identity for strict binding.
    if (address !== publicKey) {
      console.warn(`Auth failed: Address/publicKey mismatch (${address} vs ${publicKey})`);
      return null;
    }

    const message = JSON.stringify(payload);
    const valid = verifySolanaSignature(message, signature, publicKey);

    if (!valid) {
      console.warn('Auth failed: Invalid signature');
      return null;
    }

    return address;
  } catch (err) {
    console.error('Auth verification error:', err);
    return null;
  }
}

wss.on('connection', (ws) => {
  ws.isWallet = false;
  ws.walletAddress = null;

  console.log('New connection established (Pending Auth)');

  ws.on('close', () => {
    if (ws.isWallet && ws.walletAddress) {
      console.log(`Wallet disconnected: ${ws.walletAddress}`);
      wallets.delete(ws.walletAddress);
    } else {
      console.log('Client disconnected');
    }
  });

  ws.on('message', async (message) => {
    try {
      const msg = JSON.parse(message);

      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
        return;
      }

      // 1. Handle Wallet Authentication
      if (msg.type === 'wallet_auth') {
        const { payload, signature } = msg;
        if (!payload || !signature) {
          ws.send(JSON.stringify({ type: 'error', message: 'Invalid auth format' }));
          return;
        }

        const verifiedAddress = await verifyWalletAuth(payload, signature);
        if (verifiedAddress) {
          ws.isWallet = true;
          ws.walletAddress = verifiedAddress;
          wallets.set(verifiedAddress, ws);

          console.log(`Wallet Authenticated: ${verifiedAddress}`);
          ws.send(JSON.stringify({ type: 'auth_success', message: 'Authenticated' }));
        } else {
          console.warn('Authentication failed for connection');
          ws.send(JSON.stringify({ type: 'auth_error', message: 'Authentication failed' }));
          ws.close();
        }
        return;
      }

      // 2. Handle Wallet Response (Wallet -> Server -> Sender)
      if (msg.protocol === 'ed25519/v1' && msg.data && msg.auth) {
        if (!ws.isWallet) {
          console.warn('Unauthenticated client tried to send Wallet Response');
          return;
        }

        if (msg.auth.address !== ws.walletAddress) {
          console.warn('Wallet address mismatch in response');
          return;
        }

        const walletAddress = msg.auth.address;
        const nonce = msg.data.nonce;
        const key = `${walletAddress}:${nonce}`;

        const senderWs = requestMap.get(key);
        if (senderWs && senderWs.readyState === WebSocket.OPEN) {
          console.log(`Forwarding response from ${walletAddress} (nonce: ${nonce}) to sender`);
          senderWs.send(message);
          requestMap.delete(key);
        } else {
          console.warn(`Sender not found or disconnected for ${key}. Pending map size=${requestMap.size}`);
        }
        return;
      }

      // 3. Handle Sender Request (Sender -> Server -> Wallet)
      if (msg.target && msg.payload) {
        const targetAddress = String(msg.target);
        const walletWs = wallets.get(targetAddress);

        if (walletWs && walletWs.readyState === WebSocket.OPEN) {
          const payload = msg.payload;
          if (payload.data && payload.data.nonce) {
            const nonce = payload.data.nonce;
            const key = `${targetAddress}:${nonce}`;
            requestMap.set(key, ws);

            console.log(`Forwarding request to ${targetAddress} (nonce: ${nonce})`);
            walletWs.send(JSON.stringify(payload));
          } else {
            ws.send(JSON.stringify({ error: 'Invalid payload: missing nonce' }));
          }
        } else {
          console.warn(`Target wallet ${targetAddress} not connected`);
          ws.send(JSON.stringify({ error: 'Target wallet not connected' }));
        }
        return;
      }

      console.warn('Unhandled message shape from client:', {
        isWallet: ws.isWallet,
        keys: Object.keys(msg || {}),
        protocol: msg?.protocol,
        hasTarget: Boolean(msg?.target),
        hasPayload: Boolean(msg?.payload),
        hasData: Boolean(msg?.data),
        hasAuth: Boolean(msg?.auth)
      });
    } catch (err) {
      console.error('Error processing message:', err);
    }
  });
});

server.listen(PORT, () => {
  console.log(`Relay Server listening on port ${PORT}`);
});
