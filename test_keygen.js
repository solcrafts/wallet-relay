const nacl = require('tweetnacl');
const bs58Module = require('bs58');

const bs58 = bs58Module.default || bs58Module;

function main() {
  const keypair = nacl.sign.keyPair();
  const publicKeyBase58 = bs58.encode(Buffer.from(keypair.publicKey));
  const privateKeyBase58 = bs58.encode(Buffer.from(keypair.secretKey));

  console.log('Public Key (base58):');
  console.log(publicKeyBase58);
  console.log('');
  console.log('Private Key (base58):');
  console.log(privateKeyBase58);
}

main();
