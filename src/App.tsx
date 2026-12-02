import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@qorechain/sdk";
import { REST, TAG, fetchEntries, newRaceId, short, txUrl, type Entry } from "./lib/chain";
import { COUNTDOWN_MS, LIMIT_MS, MAX_PLAYERS, MODES, MODE_INFO, RIDDLES_PER_RACE, answerHash, cleanNick, commitment, fold, norm, standings, type Mode, type Player, type Race, type Riddle } from "./lib/race";
import { connect, friendly, hasQorex, move } from "./lib/qorex";

// ---------- small helpers ----------
const store = {
  get: (k: string, d = "") => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
const fmt = (ms?: number) => (ms == null ? "" : `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}.${Math.floor((ms % 1000) / 100)}`);
const place = (n: number) => `${n}${n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th"}`;
const isBot = (p: Player) => /-bot$/i.test(p.nick);

function useRoute() {
  const read = () => { const m = location.hash.match(/^#\/r\/([0-9a-f]{8})/); return m ? m[1] : null; };
  const [race, setRace] = useState(read);
  useEffect(() => { const f = () => setRace(read()); addEventListener("hashchange", f); return () => removeEventListener("hashchange", f); }, []);
  return race;
}

/** The chain's clock, roughly: how far the latest block's time is from this device's clock. */
function useChainClock() {
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    fetch(`${REST}/cosmos/base/tendermint/v1beta1/blocks/latest`, { cache: "no-store" }).then((r) => r.json()).then((j) => {
      const t = Date.parse(j?.block?.header?.time ?? ""); if (t) setOffset(t + 1000 - Date.now());
    }).catch(() => {});
  }, []);
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((n) => n + 1), 100); return () => clearInterval(i); }, []);
  return Date.now() + offset;
}

// ---------- wallet ----------
function useWallet() {
  const [address, setAddress] = useState(store.get("pf:address"));
  const [err, setErr] = useState("");
  const doConnect = useCallback(async () => {
    setErr("");
    try { const a = await connect(); setAddress(a); store.set("pf:address", a); return a; } catch (e) { setErr(friendly(e)); return null; }
  }, []);
  return { address, connect: doConnect, err, setErr };
}

// ---------- race data ----------
function useRace(id: string) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [riddles, setRiddles] = useState<Riddle[] | null>(null);
  const [err, setErr] = useState("");
  const refresh = useCallback(async () => {
    try { setEntries(await fetchEntries(id)); setErr(""); } catch (e) { setErr(String((e as Error).message)); }
  }, [id]);
  useEffect(() => { refresh(); const i = setInterval(refresh, 1500); return () => clearInterval(i); }, [refresh]);
  const R = useMemo(() => (entries ? fold(id, entries, riddles) : null), [id, entries, riddles]);
  const goHash = R?.go?.hash;
  useEffect(() => {
    if (!goHash || riddles) return;
    let stop = false;
    const load = async () => {
      for (let i = 0; i < 20 && !stop; i++) {
        const r = await fetch(`/api/riddles?race=${id}&go=${goHash}`).catch(() => null);
        if (r?.ok) { setRiddles((await r.json()).riddles); return; }
        await new Promise((res) => setTimeout(res, 1500));
      }
    };
    load(); return () => { stop = true; };
  }, [id, goHash, riddles]);
  return { R, riddles, err, refresh };
}

// ---------- pages ----------
export function App() {
  const race = useRoute();
  const wallet = useWallet();
  return (
    <div className="app">
      <header className="top">
        <a className="brand" href="#/"><span className="flag" aria-hidden="true" />Photo Finish</a>
        <span className="net">diana testnet</span>
        {wallet.address
          ? <span className="who" title={wallet.address}><i />{short(wallet.address)}</span>
          : <button className="btn ghost sm" onClick={wallet.connect}>Connect QoreX</button>}
      </header>
      {race ? <RacePage key={race} id={race} wallet={wallet} /> : <Home wallet={wallet} />}
      <footer className="foot">Testnet only (qorechain-diana) · every move hybrid-signed with ML-DSA-87 · built with create-qorechain-dapp · <a href="https://github.com/frankclaw66-create/photo-finish" target="_blank" rel="noreferrer">source</a></footer>
    </div>
  );
}

function Home({ wallet }: { wallet: ReturnType<typeof useWallet> }) {
  const [nick, setNick] = useState(store.get("pf:nick"));
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState("");
  const [mode, setMode] = useState<Mode>((store.get("pf:mode", "riddles") as Mode));
  const host = async () => {
    const n = cleanNick(nick); store.set("pf:nick", n); setNick(n);
    const a = wallet.address || (await wallet.connect());
    if (!a) return;
    const id = newRaceId();
    setBusy("Confirm in QoreX…");
    try {
      store.set("pf:mode", mode);
      await move(a, id, `${TAG} open ${id} ${n} ${mode}`, () => setBusy("Opening the race on chain…"));
      location.hash = `#/r/${id}`;
    } catch (e) { wallet.setErr(friendly(e)); } finally { setBusy(""); }
  };
  return (
    <main className="home">
      <section className="hero">
        <p className="eyebrow">A puzzle race on QoreChain</p>
        <h1>Five puzzles.<br /><em>The chain calls the photo finish.</em></h1>
        <p className="lede">Race friends through five riddles, scrambled words, sums or emoji. Nobody, the host included, knows the puzzles until the start block. Your answers stay sealed while others are still racing, and the finishing order is the order of the blocks. No game server decides who won.</p>
        <div className="card start">
          <label>Your name<input value={nick} onChange={(e) => setNick(e.target.value)} placeholder="e.g. ada" maxLength={16} /></label>
          <div className="modes" role="radiogroup" aria-label="Game mode">
            {MODES.map((m) => <button key={m} type="button" role="radio" aria-checked={mode === m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}><b>{MODE_INFO[m].name}</b><span>{MODE_INFO[m].blurb}</span></button>)}
          </div>
          <button className="btn ink" onClick={host} disabled={!!busy}>{busy || "Host a race"}</button>
          <div className="or"><span>or join with a code</span></div>
          <div className="row">
            <input value={code} onChange={(e) => setCode(e.target.value.trim().toLowerCase())} placeholder="race code, e.g. 3fa9c1d2" maxLength={8} />
            <button className="btn ghost" disabled={!/^[0-9a-f]{8}$/.test(code)} onClick={() => { store.set("pf:nick", cleanNick(nick)); location.hash = `#/r/${code}`; }}>Join</button>
          </div>
          {wallet.err && <p className="err">{wallet.err}</p>}
          {!hasQorex() && <p className="fine">Open this page in the QoreX app's browser, on testnet, to host or join. You can watch any race without a wallet.</p>}
        </div>
      </section>
      <section className="how">
        <h2>How a race works</h2>
        <ol>
          <li><b>Host and share.</b> The host opens a race (one transaction) and shares the link. Players join with QoreX, each with a hybrid-signed transaction. Alone? Add two bots.</li>
          <li><b>The start block picks the puzzles.</b> When the host starts, that transaction's hash picks five puzzles in the host's mode (riddles, scrambled words or emoji from banks nobody has seen, or sums made from the hash itself). Every screen counts down from the same block.</li>
          <li><b>Race.</b> Each answer is checked in your browser. When you solve all five, one transaction seals your finish: a hash of your answers and your address. Nobody can read it, and nobody can copy it.</li>
          <li><b>Photo finish.</b> Places are the block order of the finishes, not anyone's clock. After the race, everyone's answers open and every screen checks them.</li>
        </ol>
      </section>
    </main>
  );
}

function RacePage({ id, wallet }: { id: string; wallet: ReturnType<typeof useWallet> }) {
  const { R, riddles, err, refresh } = useRace(id);
  const now = useChainClock();
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const me = R?.players.find((p) => p.address === wallet.address);
  const iAmHost = !!R && R.host === wallet.address;

  const act = async (label: string, memo: string) => {
    setMsg(""); const a = wallet.address || (await wallet.connect());
    if (!a) return;
    setBusy("Confirm in QoreX…");
    try { await move(a, id, memo, () => setBusy(label)); await refresh(); } catch (e) { setMsg(friendly(e)); } finally { setBusy(""); }
  };

  // The host's screen drives the bots: they join on request, finish at their own pace, show answers after.
  const bots = R?.players.some(isBot);
  const botBusy = useRef(false);
  const [botMsg, setBotMsg] = useState("");
  const botCall = useCallback(async (action: "join" | "tick") => {
    if (botBusy.current) return; botBusy.current = true;
    try {
      const r = await fetch(`/api/bots?race=${id}&action=${action}`, { method: "POST" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok && r.status !== 202) setBotMsg(j.error ?? `bots: ${r.status}`); else { setBotMsg(""); if (j.done?.length) refresh(); }
    } finally { botBusy.current = false; }
  }, [id, refresh]);
  // One steady timer (the race refreshes every 1.5 s; restarting the timer on each refresh would starve it).
  const latest = useRef(R); latest.current = R;
  const hasGo = !!R?.go;
  useEffect(() => {
    if (!iAmHost || !bots || !hasGo) return;
    const i = setInterval(() => {
      const r = latest.current;
      if (r?.players.some((p) => isBot(p) && (!p.done || (r.ended && !p.show)))) botCall("tick");
    }, 4000);
    return () => clearInterval(i);
  }, [iAmHost, bots, hasGo, botCall]);

  if (!R) return <main className="race"><p className="fine">{err || "Reading the race from the chain…"}</p></main>;
  if (!R.open) return <main className="race"><h1>Race {id}</h1><p className="fine">No race with this code on chain yet. If it was just opened, give it a few seconds.</p></main>;

  const started = !!R.go && R.startAt! <= now;
  const counting = !!R.go && !started;
  const link = `${location.origin}/#/r/${id}`;

  return (
    <main className="race">
      <div className="race-head">
        <div>
          <p className="eyebrow">Race {id} · {MODE_INFO[R.mode].name} · hosted by {R.players[0]?.nick}</p>
          <h1>{!R.go ? "Lobby" : counting ? "Get ready" : R.ended ? "Results" : "Racing"}</h1>
        </div>
        {!R.go && <button className="btn ghost sm" onClick={() => navigator.clipboard?.writeText(link).then(() => setMsg("Link copied. Send it to the other players."))}>Copy invite link</button>}
      </div>

      <div className="grid">
        <section className="main-col">
          {!R.go && <Lobby R={R} me={me} iAmHost={iAmHost} busy={busy} act={act} wallet={wallet} addBots={async () => { setBusy("Bots are joining…"); await botCall("join"); setBusy(""); refresh(); }} />}
          {counting && <Countdown ms={R.startAt! - now} mode={R.mode} />}
          {started && me && !me.done && !R.ended && riddles && <Track R={R} me={me} riddles={riddles} busy={busy} act={act} now={now} />}
          {started && me && !me.done && !R.ended && !riddles && <p className="fine">Fetching the puzzles this start block picked…</p>}
          {started && !me && !R.ended && <div className="card"><p><b>You're watching.</b> The board updates as each finish lands on chain.</p></div>}
          {me?.done && !R.ended && <div className="card done-card"><p className="big">You finished {place(standings(R).indexOf(me) + 1)}</p><p className="fine">{fmt(me.ms)} by the chain's clock. Your answers stay sealed until the race ends, so nobody still racing can copy them.</p></div>}
          {R.ended && <Results R={R} me={me} busy={busy} act={act} riddles={riddles} />}
          {(msg || botMsg) && <p className="err">{msg || botMsg}</p>}
        </section>
        <Board R={R} now={now} me={wallet.address} />
      </div>
    </main>
  );
}

function Lobby({ R, me, iAmHost, busy, act, wallet, addBots }: { R: Race; me?: Player; iAmHost: boolean; busy: string; act: (l: string, m: string) => void; wallet: ReturnType<typeof useWallet>; addBots: () => void }) {
  const [nick, setNick] = useState(store.get("pf:nick"));
  const [bal, setBal] = useState<string | null>(null);
  useEffect(() => {
    if (!wallet.address) return;
    const client = createClient({ network: "testnet", endpoints: { rest: REST } });
    client.rest.getAllBalances(wallet.address).then((r: any) => {
      const q = (r.balances ?? []).find((b: any) => b.denom === "uqor"); setBal(q ? (Number(q.amount) / 1e6).toFixed(2) : "0");
    }).catch(() => {});
  }, [wallet.address]);
  const full = R.players.length >= MAX_PLAYERS;
  return (
    <div className="card">
      {!me && (
        <>
          <p><b>Join this race.</b> Joining is one hybrid-signed transaction from QoreX. Have your wallet ready: the race starts when the host says so.</p>
          <div className="row">
            <input value={nick} onChange={(e) => setNick(e.target.value)} placeholder="your name" maxLength={16} />
            <button className="btn ink" disabled={!!busy || full} onClick={() => { const n = cleanNick(nick); store.set("pf:nick", n); act("Joining on chain…", `${TAG} join ${R.id} ${n}`); }}>{busy || (full ? "Race is full" : wallet.address ? "Join the race" : "Connect QoreX and join")}</button>
          </div>
        </>
      )}
      {me && !iAmHost && <p><b>You're in.</b> Waiting for {R.players[0]?.nick} to start. Keep this screen open: the countdown starts on every screen at the same block.</p>}
      {iAmHost && (
        <>
          <p><b>You're the host.</b> Share the invite link, then start when everyone's in. {R.players.length < 2 ? "A race needs at least two players." : `${R.players.length} players ready.`}</p>
          <div className="row">
            {!R.players.some(isBot) && <button className="btn ghost" disabled={!!busy} onClick={addBots}>Add two bots</button>}
            <button className="btn ink" disabled={!!busy || R.players.length < 2} onClick={() => act("Starting on chain…", `${TAG} go ${R.id}`)}>{busy || "Start the race"}</button>
          </div>
          <p className="fine">Mode: <b>{MODE_INFO[R.mode].name}</b>. The start transaction's hash picks the puzzles, so you don't know them either.</p>
        </>
      )}
      {wallet.address && bal !== null && <p className="fine">Your testnet balance: {bal} QOR (read with @qorechain/sdk). Each move costs a tiny fee.</p>}
    </div>
  );
}

function Countdown({ ms, mode }: { ms: number; mode: Mode }) {
  const n = Math.ceil(ms / 1000);
  return <div className="countdown" aria-live="assertive"><span key={n}>{n > 0 ? n : "Go"}</span><p className="fine">Started at the same block on every screen. {MODE_INFO[mode].name}: {RIDDLES_PER_RACE} puzzles, {LIMIT_MS / 60000} minutes.</p></div>;
}

function Track({ R, me, riddles, busy, act, now }: { R: Race; me: Player; riddles: Riddle[]; busy: string; act: (l: string, m: string) => void; now: number }) {
  const key = `pf:progress:${R.id}:${me.address}`;
  const [answers, setAnswers] = useState<string[]>(() => JSON.parse(store.get(key, "[]")));
  const [guess, setGuess] = useState("");
  const [wrong, setWrong] = useState(0);
  const [hint, setHint] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const i = answers.length;
  useEffect(() => { store.set(key, JSON.stringify(answers)); setHint(false); setGuess(""); input.current?.focus(); }, [answers, key]);
  const finished = i >= riddles.length;
  const sentRef = useRef(false);
  const finish = () => { sentRef.current = true; act("Sealing your finish on chain…", `${TAG} done ${R.id} ${commitment(R.id, me.address, answers)}`); };
  useEffect(() => { if (finished && !sentRef.current && !busy) finish(); }, [finished]); // eslint-disable-line react-hooks/exhaustive-deps

  if (finished) return (
    <div className="card done-card">
      <p className="big">All five solved</p>
      <p className="fine">Your finish is one transaction: a hash of your answers and your address. Approve it in QoreX: its block decides your place.</p>
      <button className="btn ink" disabled={!!busy} onClick={finish}>{busy || "Seal my finish"}</button>
    </div>
  );
  const r = riddles[i];
  const check = (e: React.FormEvent) => {
    e.preventDefault();
    if (!norm(guess)) return;
    if (r.hashes.includes(answerHash(R.id, r.id, guess))) setAnswers([...answers, norm(guess)]);
    else { setWrong((w) => w + 1); setGuess(""); }
  };
  return (
    <div className="card track">
      <div className="progress" aria-label={`${MODE_INFO[R.mode].noun} ${i + 1} of ${riddles.length}`}>{riddles.map((_, k) => <span key={k} className={k < i ? "ok" : k === i ? "now" : ""} />)}</div>
      <p className="r-k">{MODE_INFO[R.mode].noun} {i + 1} of {riddles.length} · {fmt(Math.max(0, now - R.startAt!))}</p>
      <p className={`riddle ${R.mode}`}>{R.mode === "unscramble" ? <>Unscramble: <span className="tiles">{r.text}</span></> : R.mode === "math" ? <span className="sum">{r.text} = ?</span> : r.text}</p>
      <form onSubmit={check} className={`answer ${wrong ? "shake" : ""}`} key={wrong}>
        <input ref={input} value={guess} onChange={(e) => setGuess(e.target.value)} placeholder={r.kind === "number" ? "the answer" : `${r.letters} letters`} inputMode={r.kind === "number" ? "numeric" : "text"} autoComplete="off" autoCapitalize="off" spellCheck={false} aria-label="Your answer" />
        <button className="btn ink">Check</button>
      </form>
      <div className="row between">
        {!r.hint ? <span className="fine">No hints in a sprint.</span> : hint ? <p className="hint">Hint: {r.hint}</p> : <button className="btn quiet sm" onClick={() => setHint(true)}>Show a hint</button>}
        {wrong > 0 && <span className="fine">Not that one. Checked in your browser; nothing was sent.</span>}
      </div>
    </div>
  );
}

function Results({ R, me, busy, act, riddles }: { R: Race; me?: Player; busy: string; act: (l: string, m: string) => void; riddles: Riddle[] | null }) {
  const answers: string[] = me ? JSON.parse(store.get(`pf:progress:${R.id}:${me.address}`, "[]")) : [];
  const needShow = me?.done && !me.show;
  const order = standings(R);
  const winner = order.find((p) => p.verified !== false);
  return (
    <div className="card">
      {winner ? <p className="big">{winner.nick} wins{winner.verified ? " ✓" : ""}</p> : <p className="big">Nobody finished</p>}
      <p className="fine">The race is over, so answers can open now. A place counts once its answers match the sealed finish and every riddle.</p>
      {needShow && (answers.length === RIDDLES_PER_RACE
        ? <button className="btn ink" disabled={!!busy} onClick={() => act("Showing your answers on chain…", `${TAG} show ${R.id} ${answers.map(norm).join(",")}`)}>{busy || "Show my answers to confirm my place"}</button>
        : <p className="err">This browser doesn't have your answers, so it can't confirm your place. Open the race on the device you raced on.</p>)}
      {riddles && (
        <details className="answers"><summary>The puzzles and answers</summary>
          <ol>{riddles.map((r, k) => <li key={r.id}>{r.text}<span>{order.find((p) => p.answers)?.answers?.[k] ?? "…"}</span></li>)}</ol>
        </details>
      )}
    </div>
  );
}

function Board({ R, now, me }: { R: Race; now: number; me: string }) {
  const order = standings(R);
  const rest = R.players.filter((p) => !p.done);
  const lane = (p: Player, k?: number) => (
    <li key={p.address} className={`${p.address === me ? "me" : ""} ${p.done ? "fin" : ""} ${p.verified === false ? "bad" : ""}`}>
      <span className="pos">{k != null ? place(k + 1) : "–"}</span>
      <span className="who-n">{p.nick}{p.host && <em> host</em>}{isBot(p) && <em> bot</em>}</span>
      <span className="t">{p.done ? fmt(p.ms) : R.go && now > (R.startAt ?? Infinity) && !R.ended ? "racing…" : R.go ? "–" : "ready"}</span>
      <span className="proof">
        {p.done ? <a href={txUrl(p.done.hash)} target="_blank" rel="noreferrer">block {p.done.height}{p.done.pq ? " · ML-DSA" : ""}</a> : <a href={txUrl(p.joined.hash)} target="_blank" rel="noreferrer">joined {p.joined.height}{p.joined.pq ? " · ML-DSA" : ""}</a>}
        {p.verified === true && <b className="ok"> ✓ answers check</b>}
        {p.verified === false && <b className="no"> ✕ {p.why}</b>}
        {p.done && p.verified === undefined && R.ended && <i> answers not shown yet</i>}
      </span>
    </li>
  );
  return (
    <aside className="board">
      <p className="b-k">The board · read from the chain</p>
      <ol>{order.map((p, k) => lane(p, k))}{rest.map((p) => lane(p))}</ol>
      <p className="fine">Places follow block order, then the order inside the block. {R.go && <>Started at <a href={txUrl(R.go.hash)} target="_blank" rel="noreferrer">block {R.go.height}</a>.</>} {R.ignored.length > 0 && `${R.ignored.length} move${R.ignored.length > 1 ? "s" : ""} ignored by the rules.`}</p>
    </aside>
  );
}

export default App;
// Countdown length is part of the rules; referenced so the import isn't pruned in type-only builds.
void COUNTDOWN_MS;
