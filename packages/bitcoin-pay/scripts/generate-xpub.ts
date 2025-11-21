import * as bip39 from "bip39";
import * as bip32 from "bip32";
import * as ecc from "tiny-secp256k1";
import * as bitcoin from "bitcoinjs-lib";

const BIP32 = bip32.BIP32Factory(ecc);

async function main() {
  console.log("🔑 Generating Bitcoin Testnet Credentials...\n");

  // 1. Generate Mnemonic
  const mnemonic = bip39.generateMnemonic();
  console.log("📝 Mnemonic (Save this!):");
  console.log(mnemonic);
  console.log("");

  // 2. Derive Seed
  const seed = await bip39.mnemonicToSeed(mnemonic);
  const root = BIP32.fromSeed(seed, bitcoin.networks.testnet);

  // 3. Derive Account Path (BIP84 for Native Segwit - m/84'/1'/0')
  // 84' = Purpose (Native Segwit)
  // 1'  = Coin Type (Testnet)
  // 0'  = Account Index (0)
  const path = "m/84'/1'/0'";
  const account = root.derivePath(path);
  const xpub = account.neutered().toBase58();

  console.log("🔑 Extended Public Key (tpub):");
  console.log(xpub);
  console.log("");

  // 4. Construct Descriptor
  const descriptor = `wpkh(${xpub}/0/*)`;
  console.log("📜 Descriptor (Put this in your .env):");
  console.log(descriptor);
  console.log("");

  console.log("Example .env:");
  console.log("BITCOIN_NETWORK=testnet");
  console.log(`BITCOIN_DESCRIPTOR=${descriptor}`);
}

main().catch(console.error);
