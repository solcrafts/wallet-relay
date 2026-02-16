require('dotenv').config();
const WebSocket = require('ws');
const nacl = require('tweetnacl');
const bs58Module = require('bs58');
const { Keypair } = require('@solana/web3.js');
const bs58 = bs58Module.default || bs58Module;

const SERVER_URL = process.env.WS_URL || 'ws://localhost:8080';

async function runAuthTest() {
  const wallet = Keypair.generate();
  const address = wallet.publicKey.toBase58();
  console.log(`[Test] Wallet Address: ${address}`);

  console.log('[Test] Connecting to server...');
  const ws = new WebSocket(SERVER_URL);

  await new Promise((resolve) => ws.on('open', resolve));
  console.log('[Test] Connected');

  const payload = {
    timestamp: Date.now(),
    address,
    publicKey: address
  };

  const messageBytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const signatureBytes = nacl.sign.detached(messageBytes, wallet.secretKey);
  const signature = bs58.encode(signatureBytes);

  const authMessage = {
    type: 'wallet_auth',
    payload,
    signature
  };

  console.log('[Test] Sending Auth Handshake...');
  ws.send(JSON.stringify(authMessage));

  ws.on('message', (data) => {
    const msg = JSON.parse(data);
    console.log('[Test] Received:', msg);

    if (msg.type === 'auth_success') {
      console.log('Authentication Successful!');
      process.exit(0);
    } else if (msg.type === 'auth_error') {
      console.error('Authentication Failed!');
      process.exit(1);
    }
  });
}

runAuthTest().catch(console.error);
