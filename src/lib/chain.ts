// The chain is the race's room, clock and scoreboard. A race is a mailbox address nobody holds a key for;
// every move is a 1 uqor transfer to it with a short memo, and every reader folds those transfers in block order.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { bech32 } from "@scure/base";
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx";

export const REST = "https://api-testnet.qore.host";
export const CHAIN_ID = "qorechain-diana";
export const EXPLORER = "https://explore.qore.network";
export const TAG = "pf1";

export const shaHex = (s: string) => bytesToHex(sha256(utf8ToBytes(s)));
export const mailbox = (race: string) => bech32.encode("qor", bech32.toWords(sha256(utf8ToBytes(`photo-finish/race/${race}`)).slice(0, 20)));
export const newRaceId = () => bytesToHex(crypto.getRandomValues(new Uint8Array(4)));

export const msgSend = (from: string, to: string, uqor: number) => ({
  typeUrl: "/cosmos.bank.v1beta1.MsgSend",
  value: MsgSend.encode({ fromAddress: from, toAddress: to, amount: [{ denom: "uqor", amount: String(uqor) }] }).finish(),
});

export type Entry = {
  hash: string; height: number; index: number; time: number; sender: string; pq: boolean;
  kind: string; args: string[];
};

/** Every transfer to the race's mailbox, oldest first (block, then position in the block). */
export async function fetchEntries(race: string): Promise<Entry[]> {
  const box = mailbox(race);
  const q = encodeURIComponent(`transfer.recipient='${box}'`);
  const out: Entry[] = [];
  for (let page = 1; page <= 3; page++) {
    const r = await fetch(`${REST}/cosmos/tx/v1beta1/txs?query=${q}&order_by=ORDER_BY_ASC&limit=100&page=${page}`, { cache: "no-store" });
    if (!r.ok) throw new Error(`the testnet API said ${r.status}`);
    const j = await r.json();
    const txs = j.tx_responses ?? [];
    for (const t of txs) {
      if (t.code !== 0) continue;
      const body = t.tx?.body ?? {};
      const send = (body.messages ?? []).find((m: any) => m["@type"]?.endsWith("MsgSend") && m.to_address === box);
      if (!send) continue;
      const parts = String(body.memo ?? "").trim().split(/\s+/);
      if (parts[0] !== TAG || parts[2] !== race) continue;
      out.push({
        hash: t.txhash, height: Number(t.height), index: out.length, time: Date.parse(t.timestamp), sender: send.from_address,
        pq: (body.extension_options ?? []).some((o: any) => /PQCHybridSignature/.test(o["@type"] ?? "")),
        kind: parts[1], args: parts.slice(3),
      });
    }
    if (txs.length < 100) break;
  }
  // Stable: block first, then the order the chain returned them in within the block.
  return out.sort((a, b) => a.height - b.height || a.index - b.index);
}

export async function waitForTx(hash: string, tries = 40): Promise<number> {
  for (let i = 0; i < tries; i++) {
    const r = await fetch(`${REST}/cosmos/tx/v1beta1/txs/${hash}`, { cache: "no-store" });
    if (r.ok) {
      const j = await r.json();
      if (j?.tx_response?.code) throw new Error(`the chain refused it: ${String(j.tx_response.raw_log).slice(0, 140)}`);
      return Number(j?.tx_response?.height ?? 0);
    }
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error("the transaction wasn't committed in time");
}

export const short = (a: string) => (a ? `${a.slice(0, 8)}…${a.slice(-4)}` : "");
export const txUrl = (h: string) => `${EXPLORER}/tx/${h}`;
