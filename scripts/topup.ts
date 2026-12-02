// Testnet top-up from a dev wallet: amounts in uqor. Prints addresses and tx hashes only.
//   FROM_KEYFILE=path npx tsx scripts/topup.ts <address>=<uqor> ...
import { readFileSync } from "node:fs";
import { msgSend } from "../src/lib/chain.js";
import { submit, walletFromMnemonic } from "../server/tx.js";
const from = walletFromMnemonic(JSON.parse(readFileSync(process.env.FROM_KEYFILE!, "utf8")).mnemonic);
const sends = process.argv.slice(2).map((s) => s.split("=")).map(([a, n]) => msgSend(from.address, a, Number(n)));
const r = await submit(from, sends, { memo: "testnet top-up" });
console.log("from", from.address, "tx", r.txHash, "block", r.height);
