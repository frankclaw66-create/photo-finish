// One-time setup: two bot wallets (keys stay in .keys/, git-ignored), funded with testnet QOR from a faucet
// wallet, each registering its ML-DSA-87 key with proof of possession. Prints addresses only.
//   [FAUCET_KEYFILE=path/to/funder.json] npx tsx scripts/setup-bots.ts
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { msgSend } from "../src/lib/chain.js";
import { ensurePq, submit, walletFromMnemonic } from "../server/tx.js";

const file = new URL("../.keys/bots.json", import.meta.url);
const store = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { mnemonics: [generateMnemonic(wordlist, 256), generateMnemonic(wordlist, 256)] };
writeFileSync(file, JSON.stringify(store), { mode: 0o600 });
const bots = store.mnemonics.map(walletFromMnemonic);
console.log("bots:", bots.map((b: any) => b.address).join(" "));

if (process.env.FAUCET_KEYFILE) {
  const faucet = walletFromMnemonic(JSON.parse(readFileSync(process.env.FAUCET_KEYFILE, "utf8")).mnemonic);
  const DRIP = 2_000_000; // 2 test QOR each: hundreds of races
  const funded = await submit(faucet, bots.map((b: any) => msgSend(faucet.address, b.address, DRIP)), { memo: "photo-finish bots" });
  console.log("funded in", funded.txHash, "block", funded.height);
}
for (const b of bots) { const r = await ensurePq(b); console.log(b.address, r ? `ML-DSA-87 key registered in ${r.txHash}` : "key already registered"); }
