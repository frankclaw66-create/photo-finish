// The race rules. Every reader folds the same transactions the same way, so nobody needs a server to agree on
// who joined, when it started, who finished first, or whether a finish was honest.
//
//   pf1 open <race> <nick> <mode> [opt]  the host opens the race and joins it; opt is word length or board size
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
export type Mode = "riddles" | "unscramble" | "math" | "emoji" | "words" | "slide";
export const QUICK: Mode[] = ["riddles", "unscramble", "math", "emoji"];
export const GAMES: Mode[] = ["words", "slide"];
export const MODES: Mode[] = [...QUICK, ...GAMES];
/** Each game has one option the host picks: word length, or board size. */
export const OPTIONS: Partial<Record<Mode, { label: string; values: number[]; def: number; name: (n: number) => string }>> = {
  words: { label: "Word length", values: [4, 5, 6], def: 5, name: (n) => `${n} letters` },
  slide: { label: "Board", values: [3, 4], def: 3, name: (n) => `${n} × ${n}` },
};
export const optFor = (mode: Mode, raw?: string) => { const o = OPTIONS[mode]; const n = Number(raw); return o ? (o.values.includes(n) ? n : o.def) : 0; };
/** How many puzzles a race has, and how long it may run. */
export const countFor = (mode: Mode) => (mode === "words" ? 3 : mode === "slide" ? 1 : RIDDLES_PER_RACE);
export const limitFor = (mode: Mode) => (GAMES.includes(mode) ? 10 * 60_000 : LIMIT_MS);
export const MODE_INFO: Record<Mode, { name: string; noun: string; blurb: string }> = {
  riddles: { name: "Riddles", noun: "Riddle", blurb: "Five riddles from a bank nobody has seen." },
  unscramble: { name: "Unscramble", noun: "Word", blurb: "Five scrambled words. TBUQI is QUBIT." },
  math: { name: "Math sprint", noun: "Sum", blurb: "Five sums made from the start block's hash. No bank, nothing to leak." },
  emoji: { name: "Emoji", noun: "Emoji", blurb: "Five emoji pairs, one word each. 🧱⛓️ is BLOCKCHAIN." },
  words: { name: "Word guess", noun: "Word", blurb: "Crack three hidden words. Every guess is a real word, and each letter tells you right spot, wrong spot, or not in it." },
  slide: { name: "Block puzzle", noun: "Board", blurb: "One sliding-block board, scrambled by the start block. Same board for everyone; first to put it in order wins." },
};

// ---------- block puzzle: a sliding board scrambled by the start transaction's hash ----------
// A board is the tiles in reading order, 0 the gap. Moves name the direction a tile slides into the gap.
export type Dir = "U" | "D" | "L" | "R";
export const solved = (n: number) => [...Array(n * n - 1).keys()].map((i) => i + 1).concat(0);
export function slide(board: number[], n: number, dir: Dir): number[] | null {
  const g = board.indexOf(0), r = Math.floor(g / n), c = g % n;
  // The tile that moves sits on the opposite side of the gap from where it slides to.
  const [tr, tc] = dir === "U" ? [r + 1, c] : dir === "D" ? [r - 1, c] : dir === "L" ? [r, c + 1] : [r, c - 1];
  if (tr < 0 || tc < 0 || tr >= n || tc >= n) return null;
  const b = board.slice(), t = tr * n + tc; b[g] = b[t]; b[t] = 0; return b;
}
const OPP: Record<Dir, Dir> = { U: "D", D: "U", L: "R", R: "L" };
/** The scramble every screen derives from the start hash: legal moves from the solved board, so it's always solvable. */
export function scramble(goHash: string, n: number) {
  let b = solved(n), seed = parseInt(goHash.slice(0, 12), 16) || 1, last: Dir | null = null;
  const moves: Dir[] = [], steps = n === 3 ? 40 : 90;
  while (moves.length < steps) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const d = (["U", "D", "L", "R"] as Dir[])[(seed >>> 16) % 4];
    if (last && OPP[last] === d) continue;
    const nb = slide(b, n, d); if (!nb) continue;
    b = nb; moves.push(d); last = d;
  }
  return { board: b, moves };
}
export const replaySolves = (start: number[], n: number, moves: string) => {
  let b = start;
  for (const d of moves) { const nb = slide(b, n, d as Dir); if (!nb) return false; b = nb; }
  return b.join(",") === solved(n).join(",");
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
  open?: Entry; host?: string; players: Player[]; mode: Mode; opt: number;
  go?: Entry; startAt?: number; closeAt?: number; ended: boolean; endAt?: number;
  ignored: { entry: Entry; why: string }[];
};

export function fold(id: string, entries: Entry[], riddles: Riddle[] | null, now = Date.now()): Race {
  const R: Race = { id, entries, players: [], ended: false, ignored: [], mode: "riddles", opt: 0 };
  const player = (a: string) => R.players.find((p) => p.address === a);
  const skip = (entry: Entry, why: string) => R.ignored.push({ entry, why });

  for (const e of entries) {
    switch (e.kind) {
      case "open":
        if (R.open) { skip(e, "the race was already open"); break; }
        R.open = e; R.host = e.sender; R.mode = MODES.includes(e.args[1] as Mode) ? (e.args[1] as Mode) : "riddles"; R.opt = optFor(R.mode, e.args[2]);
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
        R.go = e; R.startAt = e.time + COUNTDOWN_MS; R.closeAt = R.startAt + limitFor(R.mode);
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
  // Check every shown answer set against its sealed finish: block puzzles by replaying the moves, the rest by answer hashes.
  for (const p of R.players) {
    if (!p.show || !p.answers) continue;
    if (commitment(id, p.address, p.answers) !== p.commit) { p.verified = false; p.why = "doesn't match the sealed finish"; continue; }
    if (R.mode === "slide") {
      if (!R.go) continue;
      const ok = replaySolves(scramble(R.go.hash, R.opt).board, R.opt, decodeMoves(p.answers[0] ?? ""));
      p.verified = ok; if (!ok) p.why = "the moves don't solve the board";
    } else if (riddles) {
      const bad = riddles.findIndex((r, i) => !r.hashes.includes(answerHash(id, r.id, p.answers![i] ?? "")));
      p.verified = bad < 0; if (bad >= 0) p.why = `${R.mode === "words" ? "word" : "puzzle"} ${bad + 1} was wrong`;
    }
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

/** Moves travel in memos as 2 bits each, base-36 chunked after a 3-character length, so a long solve still fits in 256 characters and survives answer normalisation (letters and digits only). */
const DIRS: Dir[] = ["U", "D", "L", "R"];
export function encodeMoves(moves: string) {
  let out = moves.length.toString(36).padStart(3, "0");
  for (let i = 0; i < moves.length; i += 12) {
    let v = 0; for (let j = 0; j < 12; j++) v = v * 4 + Math.max(0, DIRS.indexOf((moves[i + j] ?? "U") as Dir));
    out += v.toString(36).padStart(5, "0");
  }
  return out;
}
export function decodeMoves(code: string) {
  const len = parseInt(code.slice(0, 3), 36), body = code.slice(3); if (!(len >= 0) || len > 2000) return "";
  let out = "";
  for (let i = 0; i < body.length; i += 5) {
    let v = parseInt(body.slice(i, i + 5), 36); const chunk: string[] = [];
    for (let j = 0; j < 12; j++) { chunk.unshift(DIRS[v % 4]); v = Math.floor(v / 4); }
    out += chunk.join("");
  }
  return out.slice(0, len);
}
