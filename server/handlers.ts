// The server's two jobs. It never decides who won: the chain does.
//  1. Riddles. The bank stays on the server so nobody can study it. A race's riddles are released only once its
//     start transaction is on chain, and they are picked by that transaction's hash, so nobody (the host
//     included) knows which ones are coming. Players get answer hashes, salted per race, to check themselves.
//  2. Bots. Two test players with server-held keys, so one person can watch a real race. They join, finish at a
//     human-ish pace and show their answers, each step a hybrid-signed transaction like anyone else's.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { readFileSync, existsSync } from "node:fs";
import { TAG, fetchEntries, mailbox, msgSend } from "../src/lib/chain.js";
import { RIDDLES_PER_RACE, answerHash, commitment, fold, norm, type Mode, type Riddle } from "../src/lib/race.js";
import { submit, walletFromMnemonic, type Wallet } from "./tx.js";

type BankItem = { id: string; text: string; hint: string; answers: string[] };
type Bank = { riddles: BankItem[]; words: { id: string; word: string; hint: string }[]; emoji: BankItem[] };
type Res = { status: number; body: string; headers?: Record<string, string> };
const json = (status: number, o: unknown): Res => ({ status, body: JSON.stringify(o), headers: { "content-type": "application/json", "cache-control": "no-store" } });

function bank(): Bank {
  const raw = process.env.RIDDLE_BANK ? JSON.parse(process.env.RIDDLE_BANK)
    : JSON.parse(readFileSync(new URL(existsSync(new URL("./bank.json", import.meta.url)) ? "./bank.json" : "./bank.sample.json", import.meta.url), "utf8"));
  return Array.isArray(raw) ? { riddles: raw, words: [], emoji: [] } : raw;
}

/** Deterministic randomness from the start transaction: nobody knows it before that block. */
const rand = (seed: string, k: number) => parseInt(bytesToHex(sha256(utf8ToBytes(`${seed}|${k}`))).slice(0, 8), 16);
function choose<T>(list: T[], seed: string): T[] {
  return list.map((r, i) => ({ r, k: rand(seed, i) })).sort((x, y) => x.k - y.k).slice(0, RIDDLES_PER_RACE).map((x) => x.r);
}

/** The race's five puzzles, in order, made from the start transaction's hash. */
function pick(goHash: string, mode: Mode): BankItem[] {
  const b = bank();
  if (mode === "math") return Array.from({ length: RIDDLES_PER_RACE }, (_, k) => {
    const r = (n: number) => rand(goHash, 100 + k * 10 + n);
    const a = 12 + (r(1) % 88), m = 3 + (r(2) % 9), c = 5 + (r(3) % 60);
    const form = r(4) % 3 === 1 && a * m <= c ? 0 : r(4) % 3; // never negative
    const [text, v] = form === 0 ? [`${a} × ${m} + ${c}`, a * m + c] : form === 1 ? [`${a} × ${m} − ${c}`, a * m - c] : [`${a} + ${c} × ${m}`, a + c * m];
    return { id: `m${k + 1}`, text, hint: "", answers: [String(v)] };
  });
  if (mode === "unscramble") return choose(b.words, goHash).map((w, k) => {
    const letters = w.word.toUpperCase().split("");
    let mixed = letters.map((ch, i) => ({ ch, k: rand(goHash, 500 + k * 50 + i) })).sort((x, y) => x.k - y.k).map((x) => x.ch).join("");
    if (mixed === w.word.toUpperCase()) mixed = mixed.slice(1) + mixed[0];
    return { id: w.id, text: mixed.split("").join(" "), hint: w.hint, answers: [w.word] };
  });
  return choose(mode === "emoji" ? b.emoji : b.riddles, goHash);
}

export async function handleRiddles(race: string, go: string): Promise<Res> {
  if (!/^[0-9a-f]{8}$/.test(race)) return json(400, { error: "bad race id" });
  const R = fold(race, await fetchEntries(race), null);
  if (!R.go || R.go.hash.toUpperCase() !== go.toUpperCase()) return json(404, { error: "that race hasn't started on chain yet" });
  const riddles: Riddle[] = pick(R.go.hash.toUpperCase(), R.mode).map((r) => ({
    id: r.id, text: r.text, hint: r.hint, letters: norm(r.answers[0]).length, kind: R.mode === "math" ? "number" : "text",
    hashes: r.answers.map((a) => answerHash(race, r.id, a)),
  }));
  return json(200, { mode: R.mode, riddles });
}

// ---------- bots ----------
const BOTS = [
  { nick: "Lovelace-bot", finishMs: [62_000, 85_000] },
  { nick: "Turing-bot", finishMs: [95_000, 130_000] },
];
function botWallets(): Wallet[] {
  let list: string[] | undefined;
  if (process.env.BOT_MNEMONICS) list = JSON.parse(process.env.BOT_MNEMONICS);
  else {
    const f = new URL("../.keys/bots.json", import.meta.url);
    if (existsSync(f)) list = JSON.parse(readFileSync(f, "utf8")).mnemonics;
  }
  if (!list?.length) throw new Error("the bots aren't set up here");
  return list.slice(0, BOTS.length).map(walletFromMnemonic);
}
const busy = new Set<string>();

export async function handleBots(race: string, action: string): Promise<Res> {
  if (!/^[0-9a-f]{8}$/.test(race)) return json(400, { error: "bad race id" });
  if (!["join", "tick"].includes(action)) return json(400, { error: "join or tick" });
  const key = `${race}`;
  if (busy.has(key)) return json(202, { note: "busy" });
  busy.add(key);
  try {
    const wallets = botWallets();
    const R = fold(race, await fetchEntries(race), null);
    if (!R.open) return json(404, { error: "no such race" });
    const box = mailbox(race), done: string[] = [];
    const send = (w: Wallet, memo: string) => submit(w, [msgSend(w.address, box, 1)], { memo });
    const inRace = (w: Wallet) => R.players.find((p) => p.address === w.address);

    if (action === "join") {
      if (R.go) return json(409, { error: "the race has started" });
      for (const [i, w] of wallets.entries()) if (!inRace(w)) { await send(w, `${TAG} join ${race} ${BOTS[i].nick}`); done.push(`${BOTS[i].nick} joined`); }
      return json(200, { done });
    }

    // tick: finish when it's each bot's time, show answers once the race is over
    if (!R.go) return json(200, { done });
    const riddles = pick(R.go.hash.toUpperCase(), R.mode);
    const answers = riddles.map((r) => norm(r.answers[0]));
    const seed = parseInt(R.go.hash.slice(0, 8), 16);
    for (const [i, w] of wallets.entries()) {
      const p = inRace(w);
      if (!p) continue;
      const [lo, hi] = BOTS[i].finishMs, due = R.startAt! + lo + ((seed >> (i * 4)) % 1000) / 1000 * (hi - lo);
      if (!p.done && Date.now() >= due && Date.now() < R.closeAt!) {
        await send(w, `${TAG} done ${race} ${commitment(race, w.address, answers)}`); done.push(`${BOTS[i].nick} finished`);
      } else if (p.done && !p.show && R.ended) {
        await send(w, `${TAG} show ${race} ${answers.join(",")}`); done.push(`${BOTS[i].nick} showed`);
      }
    }
    return json(200, { done });
  } catch (e) {
    return json(502, { error: String((e as Error)?.message ?? e).slice(0, 240) });
  } finally {
    busy.delete(key);
  }
}
