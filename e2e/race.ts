// A whole race on testnet in a browser: a stand-in for QoreX (a real test wallet, hybrid-signing in Node) hosts,
// adds the two bots, starts, solves the five riddles, finishes, waits for the bots, shows its answers and checks
// the board.   npm run dev   then   CHROME=... npx tsx e2e/race.ts
import { chromium } from "playwright";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { CHAIN_ID } from "../src/lib/chain.js";
import { norm } from "../src/lib/race.js";
import { ensurePq, submit, walletFromMnemonic } from "../server/tx.js";

const BASE = process.env.URL ?? "http://localhost:5188/";
const kf = new URL("../.keys/player.json", import.meta.url);
if (!existsSync(kf)) writeFileSync(kf, JSON.stringify({ mnemonic: generateMnemonic(wordlist, 256) }), { mode: 0o600 });
const me = walletFromMnemonic(JSON.parse(readFileSync(kf, "utf8")).mnemonic);
console.log("player", me.address);
if (process.env.FUND_KEYFILE) {
  const { msgSend } = await import("../src/lib/chain");
  const f = walletFromMnemonic(JSON.parse(readFileSync(process.env.FUND_KEYFILE, "utf8")).mnemonic);
  await submit(f, [msgSend(f.address, me.address, 1_000_000)], { memo: "photo-finish test player" });
}
await ensurePq(me);
const bank: { id: string; answers: string[] }[] = JSON.parse(readFileSync(new URL("../server/bank.json", import.meta.url), "utf8"));

const t0 = Date.now(), lap = (s: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s  ${s}`);
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
page.on("pageerror", (e) => console.log("pageerror", e.message));
await page.exposeFunction("__sign", async (memo: string, msgs: { typeUrl: string; value: number[] }[]) => {
  const r = await submit(me, msgs.map((m) => ({ typeUrl: m.typeUrl, value: Uint8Array.from(m.value) })), { memo });
  return { txHash: r.txHash, code: 0 };
});
await page.addInitScript({ content: `window.qorex = { native: {
  enable: async () => {},
  getKey: async (c) => { if (c !== ${JSON.stringify(CHAIN_ID)}) throw new Error("wrong chain"); return { bech32Address: ${JSON.stringify(me.address)} }; },
  signAndBroadcast: (req) => window.__sign(req.memo, req.messages.map((m) => ({ typeUrl: m.typeUrl, value: Array.from(m.value) }))),
} };` });

await page.goto(BASE); await page.waitForSelector("h1");
const MODE = process.argv[2] ?? "riddles";
const MODE_NAME: Record<string, string> = { riddles: "Riddles", unscramble: "Unscramble", math: "Math sprint", emoji: "Emoji" };
await page.getByLabel("Your name").fill("tester");
await page.getByRole("radio", { name: MODE_NAME[MODE], exact: true }).click();
await page.getByRole("button", { name: "Host a race" }).first().click();
await page.waitForURL(/#\/r\/[0-9a-f]{8}/, { timeout: 90_000 });
const id = page.url().split("/r/")[1]; lap(`race ${id} open`);
await page.getByText("You're the host").waitFor({ timeout: 30_000 });
await page.getByRole("button", { name: "Add two bots" }).click();
await page.waitForFunction(() => document.querySelectorAll(".lane").length >= 3, null, { timeout: 120_000 }); lap("bots joined");
await page.getByRole("button", { name: "Start the race" }).first().click(); await page.getByRole("dialog").getByRole("button", { name: "Start the race" }).click();
await page.locator(".count-n").waitFor({ timeout: 60_000 }); lap("countdown");
await page.locator(".puzzle").waitFor({ timeout: 60_000 }); lap("racing");
const B = JSON.parse(readFileSync(new URL("../server/bank.json", import.meta.url), "utf8"));
const solve = (text: string): string => {
  if (MODE === "math") { const [x, op1, y, op2, z] = text.replace(" = ?", "").split(" "); const n = (v: string) => Number(v);
    return String(op1 === "×" ? (op2 === "+" ? n(x) * n(y) + n(z) : n(x) * n(y) - n(z)) : n(x) + n(y) * n(z)); }
  if (MODE === "unscramble") { const t = text.replace(/^Unscramble:\s*/, "").replace(/\s/g, "").toLowerCase().split("").sort().join("");
    return B.words.find((w: any) => w.word.split("").sort().join("") === t).word; }
  return (MODE === "emoji" ? B.emoji : B.riddles).find((x: any) => x.text === text).answers[0];
};
for (let k = 0; k < 5; k++) {
  const text = await page.locator(".puzzle").innerText();
  if (k === 0) { await page.getByLabel("Your answer").fill("123456 wrong"); await page.getByRole("button", { name: "Check" }).click(); await page.waitForTimeout(400); }
  const ans = solve(text); if (k === 0) console.log(`first puzzle: ${text.replace(/\s+/g, " ")} -> ${ans}`);
  await page.getByLabel("Your answer").fill(ans); await page.getByRole("button", { name: "Check" }).click();
  await page.waitForTimeout(500);
}
lap("solved all five");
await page.locator(".place").waitFor({ timeout: 90_000 }); lap("You finished " + await page.locator(".place").innerText());
console.log("board while racing:", (await page.locator(".lane").allInnerTexts()).map((t) => t.replace(/\s+/g, " ")).join(" | "));
await page.getByRole("button", { name: /Show my answers/ }).waitFor({ timeout: 240_000 }); lap("race ended");
await page.getByRole("button", { name: /Show my answers/ }).click();
await page.waitForFunction(() => document.querySelectorAll(".lane-t2 .mark-ok").length >= 3, null, { timeout: 180_000 }); lap("all answers check");
console.log("final board:", (await page.locator(".lane").allInnerTexts()).map((t) => t.replace(/\s+/g, " ")).join(" | "));
console.log("headline:", await page.locator(".track-title").first().innerText());
console.log(`race ${BASE}#/r/${id}`);
await browser.close();
void bank; void norm;
