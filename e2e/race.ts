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

const SHOTS = process.env.SHOTS; const shot = async (n: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${n}.png` }); };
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
const OPT = Number(process.argv[3] ?? 0);
const MODE_NAME: Record<string, string> = { riddles: "Riddles", unscramble: "Unscramble", math: "Math sprint", emoji: "Emoji", words: "Word guess", slide: "Block puzzle" };
const GAME = MODE === "words" || MODE === "slide";
await page.getByLabel("Your name").fill("tester");
if (GAME) await page.getByRole("radio", { name: "Games", exact: true }).click();
await page.getByRole("radio", { name: MODE_NAME[MODE], exact: true }).click();
if (MODE === "words") await page.getByRole("radio", { name: `${OPT} letters`, exact: true }).click();
if (MODE === "slide") await page.getByRole("radio", { name: `${OPT} × ${OPT}`, exact: true }).click();
await page.getByRole("button", { name: "Host a race" }).first().click();
await page.waitForURL(/#\/r\/[0-9a-f]{8}/, { timeout: 90_000 });
const id = page.url().split("/r/")[1]; lap(`race ${id} open`);
await page.getByText("You're the host").waitFor({ timeout: 30_000 });
await page.getByRole("button", { name: "Add two bots" }).click();
await page.waitForFunction(() => document.querySelectorAll(".lane").length >= 3, null, { timeout: 120_000 }); lap("bots joined");
await page.getByRole("button", { name: "Start the race" }).first().click(); await page.getByRole("dialog").getByRole("button", { name: "Start the race" }).click();
await page.locator(".count-n").waitFor({ timeout: 60_000 }); lap("countdown"); await shot("1-count");
if (!GAME) await page.locator(".puzzle").waitFor({ timeout: 60_000 });
else await page.locator(MODE === "words" ? ".wg" : ".sb").waitFor({ timeout: 60_000 });
lap("racing"); await page.waitForTimeout(300); await shot("2-go");
const { fetchEntries } = await import("../src/lib/chain.js");
const { fold, scramble } = await import("../src/lib/race.js");
const { pick } = await import("../server/handlers.js");
const R0 = fold(id, await fetchEntries(id), null);
if (MODE === "words") {
  const words = pick(R0.go!.hash.toUpperCase(), "words", OPT).map((w: any) => w.answers[0]);
  const wrong = ({ 4: "word", 5: "about", 6: "planet" } as Record<number, string>)[OPT];
  await page.getByLabel("Your guess", { exact: true }).fill(wrong); await page.getByRole("button", { name: "Guess" }).click();
  await page.locator(".wg-row[role=listitem]").first().waitFor({ timeout: 20_000 });
  console.log("wrong guess marks:", await page.locator(".wg-row").first().getAttribute("aria-label")); await page.waitForTimeout(900); await shot("3-guess");
  await page.getByLabel("Your guess", { exact: true }).fill("zzzz".slice(0, 1) + "qxqxqx".slice(0, OPT - 1)); await page.getByRole("button", { name: "Guess" }).click();
  await page.getByText("Not in the word list").waitFor({ timeout: 20_000 }); console.log("non-word refused");
  for (const w of words) { await page.getByRole("button", { name: "Guess" }).waitFor(); await page.getByLabel("Your guess", { exact: true }).fill(w); await page.getByRole("button", { name: "Guess" }).click(); await page.waitForTimeout(2400); }
} else if (MODE === "slide") {
  const inv = scramble(R0.go!.hash, OPT).moves.slice().reverse().map((d) => ({ U: "D", D: "U", L: "R", R: "L" } as any)[d]);
  const key: Record<string, string> = { U: "ArrowUp", D: "ArrowDown", L: "ArrowLeft", R: "ArrowRight" };
  for (const d of inv) { await page.keyboard.press(key[d]); await page.waitForTimeout(20); }
} else {
}
lap("solved");
await page.locator(".place").waitFor({ timeout: 90_000 }); lap("You finished " + await page.locator(".place").innerText()); await shot("4-finish");
console.log("board while racing:", (await page.locator(".lane").allInnerTexts()).map((t) => t.replace(/\s+/g, " ")).join(" | "));
await page.getByRole("button", { name: /Show my answers/ }).waitFor({ timeout: 240_000 }); lap("race ended");
await page.getByRole("button", { name: /Show my answers/ }).click();
await page.waitForTimeout(15_000);
console.log("after show:", (await page.locator(".tx, .msg-error").allInnerTexts()).map((t) => t.replace(/\s+/g, " ")).join(" | ") || "(no tx or error shown)");
await page.waitForFunction(() => document.querySelectorAll(".lane-t2 .mark-ok").length >= 3, null, { timeout: 180_000 }); lap("all answers check"); await shot("5-results");
console.log("final board:", (await page.locator(".lane").allInnerTexts()).map((t) => t.replace(/\s+/g, " ")).join(" | "));
console.log("headline:", await page.locator(".track-title").first().innerText());
console.log(`race ${BASE}#/r/${id}`);
await browser.close();
void bank; void norm;
