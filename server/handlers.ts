// The server's two jobs. It never decides who won: the chain does.
//  1. Riddles. The bank stays on the server so nobody can study it. A race's riddles are released only once its
//     start transaction is on chain, and they are picked by that transaction's hash, so nobody (the host
//     included) knows which ones are coming. Players get answer hashes, salted per race, to check themselves.
//  2. Bots. Two test players with server-held keys, so one person can watch a real race. They join, finish at a
//     human-ish pace and show their answers, each step a hybrid-signed transaction like anyone else's.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { readFileSync, existsSync } from "node:fs";
import { REST, TAG, fetchEntries, mailbox, msgSend } from "../src/lib/chain.js";
import { RIDDLES_PER_RACE, answerHash, commitment, fold, norm, type Riddle } from "../src/lib/race.js";
import { submit, walletFromMnemonic, type Wallet } from "./tx.js";

type BankItem = { id: string; text: string; hint: string; answers: string[] };
type Res = { status: number; body: string; headers?: Record<string, string> };
const json = (status: number, o: unknown): Res => ({ status, body: JSON.stringify(o), headers: { "content-type": "application/json", "cache-control": "no-store" } });

function bank(): BankItem[] {
  if (process.env.RIDDLE_BANK) return JSON.parse(process.env.RIDDLE_BANK);
  const f = new URL("./bank.json", import.meta.url);
  if (existsSync(f)) return JSON.parse(readFileSync(f, "utf8"));
  return JSON.parse(readFileSync(new URL("./bank.sample.json", import.meta.url), "utf8"));
}

/** The race's riddles, in order, picked by the start transaction's hash. */
function pick(goHash: string): BankItem[] {
  const b = bank();
  const order = b.map((r, i) => ({ r, k: bytesToHex(sha256(utf8ToBytes(`${goHash}|${i}`))) })).sort((x, y) => (x.k < y.k ? -1 : 1));
  return order.slice(0, RIDDLES_PER_RACE).map((x) => x.r);
}

/** Is this a real start transaction for this race, in a block? */
async function startTx(race: string, hash: string) {
  if (!/^[0-9A-F]{64}$/i.test(hash)) return null;
  const r = await fetch(`${REST}/cosmos/tx/v1beta1/txs/${hash}`, { cache: "no-store" });
  if (!r.ok) return null;
  const t = (await r.json()).tx_response;
  const body = t?.tx?.body;
  const send = (body?.messages ?? []).find((m: any) => m["@type"]?.endsWith("MsgSend") && m.to_address === mailbox(race));
  return t?.code === 0 && send && String(body.memo).trim() === `${TAG} go ${race}` ? t : null;
}

export async function handleRiddles(race: string, go: string): Promise<Res> {
  if (!/^[0-9a-f]{8}$/.test(race)) return json(400, { error: "bad race id" });
  if (!(await startTx(race, go))) return json(404, { error: "that race hasn't started on chain yet" });
  const riddles: Riddle[] = pick(go.toUpperCase()).map((r) => ({
    id: r.id, text: r.text, hint: r.hint, letters: norm(r.answers[0]).length,
    hashes: r.answers.map((a) => answerHash(race, r.id, a)),
  }));
  return json(200, { riddles });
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
    const riddles = pick(R.go.hash.toUpperCase());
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
