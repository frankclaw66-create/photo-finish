// The race rules. Every reader folds the same transactions the same way, so nobody needs a server to agree on
// who joined, when it started, who finished first, or whether a finish was honest.
//
//   pf1 open <race> <nick> <mode> the host opens the race (riddles, unscramble, math or emoji) and joins it
//   pf1 join <race> <nick>        a player joins, before the start
//   pf1 go   <race>               the host starts it; this transaction's hash picks the riddles
//   pf1 done <race> <commit>      a player finishes: sha256 of the race, their address and their answers
//   pf1 show <race> <answers>     after the race, the answers, checked against the commitment and the riddles
import { shaHex, type Entry } from "./chain.js";

export const COUNTDOWN_MS = 6_000;      // from the start block to "go", so every screen starts together
export const LIMIT_MS = 8 * 60_000;     // finishes after this don't count
export const MAX_PLAYERS = 8;
export const RIDDLES_PER_RACE = 5;

export const norm = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
export const answerHash = (race: string, riddleId: string, answer: string) => shaHex(`pf1|${race}|${riddleId}|${norm(answer)}`);
export const commitment = (race: string, address: string, answers: string[]) => shaHex(`pf1|${race}|${address}|${answers.map(norm).join(",")}`);
export const cleanNick = (s: string) => s.replace(/[^A-Za-z0-9_\-.]/g, "").slice(0, 16) || "player";

export type Riddle = { id: string; text: string; hint: string; hashes: string[]; letters: number; kind?: "text" | "number" };

/** Four ways to race. The host picks one; it's written into the opening transaction. */
export type Mode = "riddles" | "unscramble" | "math" | "emoji";
export const MODES: Mode[] = ["riddles", "unscramble", "math", "emoji"];
export const MODE_INFO: Record<Mode, { name: string; noun: string; blurb: string }> = {
  riddles: { name: "Riddles", noun: "Riddle", blurb: "Five riddles from a bank nobody has seen." },
  unscramble: { name: "Unscramble", noun: "Word", blurb: "Five scrambled words. TBUQI is QUBIT." },
  math: { name: "Math sprint", noun: "Sum", blurb: "Five sums made from the start block's hash. No bank, nothing to leak." },
  emoji: { name: "Emoji", noun: "Emoji", blurb: "Five emoji pairs, one word each. 🧱⛓️ is BLOCKCHAIN." },
};

export type Player = {
  address: string; nick: string; joined: Entry; host: boolean;
  done?: Entry; commit?: string; ms?: number;
  show?: Entry; answers?: string[];
  /** undefined until the answers are shown; then whether they match the commitment and every riddle */
  verified?: boolean; why?: string;
};

export type Race = {
  id: string; entries: Entry[];
  open?: Entry; host?: string; players: Player[]; mode: Mode;
  go?: Entry; startAt?: number; closeAt?: number; ended: boolean; endAt?: number;
  ignored: { entry: Entry; why: string }[];
};

export function fold(id: string, entries: Entry[], riddles: Riddle[] | null, now = Date.now()): Race {
  const R: Race = { id, entries, players: [], ended: false, ignored: [], mode: "riddles" };
  const player = (a: string) => R.players.find((p) => p.address === a);
  const skip = (entry: Entry, why: string) => R.ignored.push({ entry, why });

  for (const e of entries) {
    switch (e.kind) {
      case "open":
        if (R.open) { skip(e, "the race was already open"); break; }
        R.open = e; R.host = e.sender; R.mode = MODES.includes(e.args[1] as Mode) ? (e.args[1] as Mode) : "riddles";
        R.players.push({ address: e.sender, nick: cleanNick(e.args[0] ?? ""), joined: e, host: true });
        break;
      case "join":
        if (!R.open) { skip(e, "joined before the race was open"); break; }
        if (R.go) { skip(e, "joined after the start"); break; }
        if (player(e.sender)) { skip(e, "already in the race"); break; }
        if (R.players.length >= MAX_PLAYERS) { skip(e, "the race was full"); break; }
        R.players.push({ address: e.sender, nick: cleanNick(e.args[0] ?? ""), joined: e, host: false });
        break;
      case "go":
        if (!R.open || e.sender !== R.host) { skip(e, "only the host can start"); break; }
        if (R.go) { skip(e, "already started"); break; }
        if (R.players.length < 2) { skip(e, "a race needs two players"); break; }
        R.go = e; R.startAt = e.time + COUNTDOWN_MS; R.closeAt = R.startAt + LIMIT_MS;
        break;
      case "done": {
        const p = player(e.sender);
        if (!R.go || !p) { skip(e, !R.go ? "finished before the start" : "not in the race"); break; }
        if (p.done) { skip(e, "already finished"); break; }
        if (e.time > R.closeAt!) { skip(e, "finished after the time limit"); break; }
        if (!/^[0-9a-f]{64}$/.test(e.args[0] ?? "")) { skip(e, "not a commitment"); break; }
        p.done = e; p.commit = e.args[0]; p.ms = Math.max(0, e.time - R.startAt!);
        break;
      }
      case "show": {
        const p = player(e.sender);
        if (!p?.done) { skip(e, "nothing to show"); break; }
        if (p.show) { skip(e, "already shown"); break; }
        const end = raceEnd(R, e.time);
        if (end === undefined || e.time < end) { skip(e, "answers shown before the race ended"); break; }
        p.show = e; p.answers = (e.args[0] ?? "").split(",");
        break;
      }
      default: skip(e, "unknown move");
    }
  }

  const finishers = R.players.filter((p) => p.done);
  if (R.go) {
    const allDone = finishers.length === R.players.length;
    R.endAt = allDone ? Math.max(...finishers.map((p) => p.done!.time)) : R.closeAt;
    R.ended = allDone || now > R.closeAt!;
  }
  // Check every shown answer set against its commitment and the riddles' answer hashes.
  if (riddles) for (const p of R.players) if (p.show && p.answers) {
    if (commitment(id, p.address, p.answers) !== p.commit) { p.verified = false; p.why = "doesn't match the sealed finish"; continue; }
    const bad = riddles.findIndex((r, i) => !r.hashes.includes(answerHash(id, r.id, p.answers![i] ?? "")));
    p.verified = bad < 0; if (bad >= 0) p.why = `riddle ${bad + 1} was wrong`;
  }
  return R;
}

/** When the race ended (all finished, or the time limit), judged at a given block time. */
function raceEnd(R: Race, at: number): number | undefined {
  if (!R.go) return undefined;
  const fin = R.players.filter((p) => p.done);
  if (fin.length === R.players.length) return Math.max(...fin.map((p) => p.done!.time));
  return at > R.closeAt! ? R.closeAt : Infinity;
}

/** Finishers in chain order: block, then position in the block. The photo finish. */
export const standings = (R: Race) => R.players.filter((p) => p.done).sort((a, b) => a.done!.height - b.done!.height || a.done!.index - b.done!.index);
