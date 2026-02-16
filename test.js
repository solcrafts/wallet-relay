require('dotenv').config();
const WebSocket = require('ws');
const nacl = require('tweetnacl');
const bs58 = require('bs58').default || require('bs58');
const { Connection, PublicKey, SystemProgram, Transaction } = require('@solana/web3.js');

const SERVER_URL = process.env.WS_URL || 'ws://localhost:8080';
const TARGET_ADDRESS = process.env.TARGET_ADDRESS;
const SEND_RECIPIENT = process.env.TEST_SEND_TO || process.env.TEST_RECIPIENT;
const SEND_LAMPORTS = 1_000_000; // 0.001 SOL
const DEFAULT_TEST_CHAIN = 'mainnet';
const RPC_BY_CHAIN = {
  mainnet: 'https://api.mainnet-beta.solana.com',
  devnet: 'https://api.devnet.solana.com',
  testnet: 'https://api.testnet.solana.com'
};

if (!TARGET_ADDRESS) {
  console.error('Error: TARGET_ADDRESS not found in .env');
  process.exit(1);
}

const secretKeyB58 = process.env.TEST_SECRET_KEY;
if (!secretKeyB58) {
  console.error('Error: TEST_SECRET_KEY not found in .env');
  process.exit(1);
}

let senderKeyPair;
try {
  const secretKey = bs58.decode(secretKeyB58);
  senderKeyPair = nacl.sign.keyPair.fromSecretKey(secretKey);
} catch (e) {
  console.error('Error decoding TEST_SECRET_KEY:', e.message);
  process.exit(1);
}

const senderPublicKeyBase58 = bs58.encode(senderKeyPair.publicKey);
const senderPublicKeyHex = Buffer.from(senderKeyPair.publicKey).toString('hex');
const authPubkeyFormat = (process.env.AUTH_PUBKEY_FORMAT || 'hex').toLowerCase();
const authSignatureFormat = (process.env.AUTH_SIGNATURE_FORMAT || 'hex').toLowerCase();
const senderAuthPubkey = authPubkeyFormat === 'base58' ? senderPublicKeyBase58 : senderPublicKeyHex;

function getTestChain() {
  const direct = String(process.env.TEST_CHAIN || '').trim().toLowerCase();
  if (direct && direct !== DEFAULT_TEST_CHAIN) {
    console.warn(`[Warn] TEST_CHAIN=${direct} ignored. Relay tests are pinned to ${DEFAULT_TEST_CHAIN}.`);
  }
  return DEFAULT_TEST_CHAIN;
}

function getRpcUrl(chainId) {
  return process.env.TEST_RPC_URL || RPC_BY_CHAIN[chainId];
}

async function buildSerializedTransferTx(chainId, feePayerAddress) {
  const rpcUrl = getRpcUrl(chainId);
  const connection = new Connection(rpcUrl, 'confirmed');

  const from = new PublicKey(feePayerAddress);
  const mode = String(process.env.TEST_MODE || 'tx').toLowerCase();
  const toAddress = mode === 'send' ? SEND_RECIPIENT : (SEND_RECIPIENT || feePayerAddress);
  if (!toAddress) {
    console.error('Error: TEST_SEND_TO (or TEST_RECIPIENT) is required for send mode.');
    process.exit(1);
  }
  const to = new PublicKey(toAddress);

  const lamports = mode === 'send' ? SEND_LAMPORTS : Number(process.env.TEST_LAMPORTS || '1000');
  if (!Number.isInteger(lamports) || lamports <= 0) {
    console.error('Error: invalid transfer lamports.');
    process.exit(1);
  }

  const tx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: from,
      toPubkey: to,
      lamports
    })
  );

  const latest = await connection.getLatestBlockhash('finalized');
  tx.feePayer = from;
  tx.recentBlockhash = latest.blockhash;

  const raw = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  return Buffer.from(raw).toString('base64');
}

async function runTest() {
  const testChain = getTestChain();
  const testRpc = getRpcUrl(testChain);
  const mode = String(process.env.TEST_MODE || 'tx').toLowerCase();

  console.log(`[Config] Server: ${SERVER_URL}`);
  console.log(`[Config] Target Wallet: ${TARGET_ADDRESS}`);
  console.log(`[Config] Test Mode: ${mode}`);
  console.log(`[Config] Test Chain (chainId): ${testChain}`);
  console.log(`[Config] Test RPC: ${testRpc}`);
  if (mode === 'send') {
    console.log(`[Config] Send Recipient: ${SEND_RECIPIENT || '(missing)'}`);
    console.log(`[Config] Send Amount: 0.001 SOL (${SEND_LAMPORTS} lamports)`);
  }
  console.log(`[Config] Signer PubKey (hex): ${senderPublicKeyHex}`);
  console.log(`[Config] Signer PubKey (base58): ${senderPublicKeyBase58}`);
  console.log(`[Config] Auth PubKey Format: ${authPubkeyFormat}`);
  console.log(`[Config] Auth Sig Format: ${authSignatureFormat}`);
  console.log(`[Config] Auth PubKey (used in payload): ${senderAuthPubkey}`);

  const ws = new WebSocket(SERVER_URL);
  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });

  console.log('[Test] Connected');

  const nonce = Date.now();
  const requestId = `relay-test-${nonce}`;
  let method = 'sign_transaction';
  let params = [];

  if (mode === 'msg') {
    method = 'sign_message';
    params = ['Hello from AGIPOCKET relay test'];
  } else {
    const serializedTx = await buildSerializedTransferTx(testChain, TARGET_ADDRESS);

    method = mode === 'send' ? 'send_transaction' : 'sign_transaction';
    params = [
      {
        chainId: testChain,
        transaction: serializedTx,
        skipPreflight: String(process.env.TEST_SKIP_PREFLIGHT || '').toLowerCase() === 'true',
        maxRetries: Number.isInteger(Number(process.env.TEST_MAX_RETRIES))
          ? Number(process.env.TEST_MAX_RETRIES)
          : 3
      }
    ];
  }

  const requestPayload = {
    protocol: 'ed25519/v1',
    data: {
      nonce,
      id: requestId,
      timestamp: Math.floor(Date.now() / 1000),
      method,
      params
    },
    auth: {
      pubkey: senderAuthPubkey
    }
  };

  const dataString = JSON.stringify(requestPayload.data);
  const signatureBytes = nacl.sign.detached(Buffer.from(dataString, 'utf8'), senderKeyPair.secretKey);
  requestPayload.auth.signature =
    authSignatureFormat === 'base58'
      ? bs58.encode(signatureBytes)
      : Buffer.from(signatureBytes).toString('hex');

  const outbound = {
    target: TARGET_ADDRESS,
    payload: requestPayload
  };

  console.log('[Sender] Sending request:');
  console.log(JSON.stringify(outbound, null, 2));
  ws.send(JSON.stringify(outbound));

  console.log('[Sender] Waiting for response...');
  const responseTimeoutMs = Number(process.env.TEST_TIMEOUT_MS || '45000');
  const timeout = setTimeout(() => {
    console.error(`[Sender] Timeout: no wallet response within ${responseTimeoutMs}ms`);
    process.exit(1);
  }, responseTimeoutMs);

  ws.on('message', (message) => {
    let msg;
    try {
      msg = JSON.parse(message);
    } catch {
      console.error('[Sender] Received non-JSON response:', String(message));
      return;
    }

    console.log('---------------------------------------------------');
    console.log('[Sender] RECEIVED RESPONSE:');
    console.log(JSON.stringify(msg, null, 2));
    console.log('---------------------------------------------------');

    if (msg.error) {
      console.error('Server returned error:', msg.error);
      clearTimeout(timeout);
      process.exit(1);
    }

    if (msg.data && msg.data.nonce === nonce) {
      if (msg.data.error) {
        console.error('Wallet returned error:', msg.data.error);
        clearTimeout(timeout);
        process.exit(1);
      }
      console.log('Response nonce matched. Test finished.');
      clearTimeout(timeout);
      process.exit(0);
    }
  });
}

runTest().catch((err) => {
  console.error('Test Error:', err);
  process.exit(1);
});
