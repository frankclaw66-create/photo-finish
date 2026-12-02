// Photo Finish, in the Slit-scan design: the board is a photo-finish strip (time runs left to right from the
// start block, one lane per player), and the one accent, vermilion, marks only what is in a block.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createClient } from "@qorechain/sdk";
import { REST, TAG, fetchEntries, mailbox, newRaceId, short, txUrl, type Entry } from "./lib/chain";
import { GAMES, MAX_PLAYERS, MODE_INFO, OPTIONS, QUICK, answerHash, cleanNick, commitment, countFor, encodeMoves, fold, limitFor, norm, scramble, slide, solved, standings, type Dir, type Mode, type Player, type Race, type Riddle } from "./lib/race";
import { connect, explain, hasQorex, move } from "./lib/qorex";
import { setSound, sfx, soundOn } from "./lib/sfx";

// ---------- small helpers ----------
const store = {
  get: (k: string, d = "") => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
const fmt = (ms?: number) => (ms == null ? "" : `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`);
const place = (n: number) => `${n}${n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th"}`;
const isBot = (p: Player) => /-bot$/i.test(p.nick);
const DEMO_RACE = "39c1aea9"; // a real race on testnet, replayed on the landing page

// Players get a colour and an initial, in join order. Never vermilion: that stays "in a block".
const PALETTE = ["#2F5FD0", "#237032", "#7048E8", "#0B7285", "#C2255C", "#8B5A2B", "#364FC7", "#495057"];
const colorOf = (R: Race, addr: string) => PALETTE[Math.max(0, R.players.findIndex((p) => p.address === addr)) % PALETTE.length];
function Badge({ R, p, size = 28, cls = "" }: { R: Race; p: Player; size?: number; cls?: string }) {
  return <span className={`badge ${cls}`} style={{ background: colorOf(R, p.address), width: size, height: size, fontSize: size * 0.45 }} aria-hidden="true">{(p.nick[0] ?? "?").toUpperCase()}</span>;
}

function SoundToggle() {
  const [on, setOn] = useState(soundOn());
  return <button className="btn btn-quiet btn-sm" type="button" aria-pressed={on} onClick={() => { setSound(!on); setOn(!on); if (!on) sfx.correct(); }}>{on ? "Sound on" : "Sound off"}</button>;
}

const Check = () => <svg className="ic" viewBox="0 0 16 16" aria-hidden="true" style={{ width: 10, height: 10 }}><path d="M3.5 8.5l3 3 6-7" /></svg>;
const Close = () => <svg className="ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>;

function useRoute() {
  const read = () => { const m = location.hash.match(/^#\/r\/([0-9a-f]{8})/); return m ? m[1] : null; };
  const [race, setRace] = useState(read);
  useEffect(() => { const f = () => { setRace(read()); scrollTo(0, 0); }; addEventListener("hashchange", f); return () => removeEventListener("hashchange", f); }, []);
  return race;
}

/** The chain's clock, roughly: the latest block's time against this device's clock. Ticks every 100 ms. */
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

// ---------- wallet and the transaction lifecycle ----------
type Wallet = { address: string; connect: () => Promise<string | null>; ensure: () => Promise<string>; err: string };
function useWallet(): Wallet {
  const [address, setAddress] = useState(store.get("pf:address"));
  const [err, setErr] = useState("");
  const doConnect = useCallback(async () => {
    setErr("");
    try { const a = await connect(); setAddress(a); store.set("pf:address", a); return a; } catch (e) { const x = explain(e, false); setErr(`${x.title} ${x.body}`); return null; }
  }, []);
  /** Connect if needed and return the address; throws, so the transaction steps can explain why. */
  const ensure = useCallback(async () => { if (address) return address; const a = await connect(); setAddress(a); store.set("pf:address", a); return a; }, [address]);
  return { address, connect: doConnect, ensure, err };
}

type TxState = { kind: string; phase: "idle" | "confirm" | "submitted" | "block" | "error"; block?: number; title?: string; body?: string; from?: boolean };
function useTx(wallet: Wallet, race: string, after?: () => void) {
  const [t, setT] = useState<TxState>({ kind: "", phase: "idle" });
  const last = useRef<{ kind: string; memo: string; race: string } | null>(null);
  const run = useCallback(async (kind: string, memo: string, raceId = race) => {
    last.current = { kind, memo, race: raceId };
    let a: string;
    try { a = await wallet.ensure(); } catch (e) { setT({ kind, phase: "error", ...explain(e, false) }); return null; }
    setT({ kind, phase: "confirm" });
    let submitted = false;
    try {
      const r = await move(a, raceId, memo, () => { submitted = true; setT({ kind, phase: "submitted" }); });
      setT({ kind, phase: "block", block: r.height }); after?.(); return r;
    } catch (e) { setT({ kind, phase: "error", ...explain(e, submitted) }); return null; }
  }, [wallet, race, after]);
  const retry = useCallback(() => { if (last.current) run(last.current.kind, last.current.memo, last.current.race); }, [run]);
  const busy = t.phase === "confirm" || t.phase === "submitted";
  return { t, run, retry, busy };
}

function TxSteps({ tx, kind, retry, extra }: { tx: TxState; kind: string; retry: () => void; extra?: string }) {
  if (tx.kind !== kind || tx.phase === "idle") return null;
  const p = tx.phase, from = p === "error" && tx.from;
  const s1 = p === "confirm" ? "is-now" : p === "submitted" || p === "block" || from ? "is-done" : "";
  const s2 = p === "submitted" ? "is-now" : p === "block" || from ? "is-done" : "";
  return (
    <div className="tx" aria-live="polite">
      <ol className="tx-steps">
        <li className={`tx-step ${s1}`}><span className="tx-bar" /><b>Confirm in QoreX</b><span className="sub">{p === "confirm" ? "Waiting for you in QoreX" : p === "error" && !tx.from ? "Not signed" : "Signed, hybrid ML-DSA-87"}</span></li>
        <li className={`tx-step ${s2}`}><span className="tx-bar" /><b>Submitted</b><span className="sub">{p === "submitted" ? "Waiting for a block" : from ? "Not seen in a block" : p === "block" ? "Accepted" : ""}</span></li>
        <li className={`tx-step ${p === "block" ? "is-block" : ""}`}><span className="tx-bar" /><b>In a block</b><span className="num">{p === "block" ? `block ${tx.block}` : ""}</span></li>
      </ol>
      {p === "error" && (
        <div className="tx-error" role="alert"><span className="mark-err" aria-hidden="true">×</span>
          <div className="grow"><b>{tx.title}</b><span className="muted">{tx.body}{extra ? ` ${extra}` : ""}</span></div>
          <button className="btn btn-primary btn-sm" type="button" onClick={retry}>Try again</button>
        </div>
      )}
    </div>
  );
}

// ---------- race data ----------
type Load = "loading" | "ok" | "missing" | "error";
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
    (async () => {
      for (let i = 0; i < 20 && !stop; i++) {
        const r = await fetch(`/api/riddles?race=${id}&go=${goHash}`).catch(() => null);
        if (r?.ok) { setRiddles((await r.json()).riddles); return; }
        await new Promise((res) => setTimeout(res, 1500));
      }
    })();
    return () => { stop = true; };
  }, [id, goHash, riddles]);
  const load: Load = !entries ? (err ? "error" : "loading") : !R?.open ? "missing" : "ok";
  return { R, riddles, err, refresh, load };
}

// ---------- the photo: a slit-scan strip ----------
/** Time at a block, from the moves seen: the latest move time at or before it. */
const timeAt = (R: Race, block: number) => Math.max(...R.entries.filter((e) => e.height <= block).map((e) => e.time), R.go?.time ?? 0);
const scaleFor = (ms: number) => [60000, 120000, 240000, 480000, 600000].find((v) => v >= ms * 1.08) || 600000;

function Strip({ R, now, me, scrub, sweepTo }: { R: Race; now: number; me?: string; scrub?: number | null; sweepTo?: string | null }) {
  const lobby = !R.go;
  const order = standings(R);
  const vis = (p: Player) => (p.done && (scrub == null || p.done.height <= scrub) ? p.done : null);
  const showVis = (p: Player) => !!p.show && (scrub == null || p.show.height <= scrub);
  const racing = !lobby && !R.ended && now >= (R.startAt ?? Infinity);
  const ms = lobby ? 0 : Math.max(0, now - R.startAt!);
  const endMs = Math.max(0, ...order.map((p) => p.ms ?? 0));
  const S = scaleFor(lobby ? 0 : R.ended ? endMs : ms);
  const pct = (x: number) => `${Math.max(0, Math.min(100, (x / S) * 100)).toFixed(2)}%`;
  const scrubMs = scrub == null ? null : Math.max(0, timeAt(R, scrub) - R.startAt!);
  const seen = order.filter((p) => vis(p));
  const lanes = [...seen, ...R.players.filter((p) => !seen.includes(p))];
  const runTo = R.ended ? (scrubMs ?? S) : ms;
  const ticks = lobby ? [] : [0, 0.25, 0.5, 0.75, 1];
  return (
    <div className="strip strip-race">
      <div className="strip-axis num"><span className="axis-b">{R.go ? <a className="in-block" href={txUrl(R.go.hash)} target="_blank" rel="noreferrer">start · block {R.go.height}</a> : null}</span><div className="axis">
        {lobby && <span className="axis-t first" style={{ left: 0 }}>The clock starts at the start block</span>}
        {ticks.map((f, i) => <span key={f} className={`axis-t ${i === 0 ? "first" : i === 4 ? "last" : ""}`} style={{ left: `${f * 100}%` }}>{fmt(S * f)}</span>)}
      </div><span /></div>
      <div className="strip-body">
        {lanes.map((p) => {
          const d = vis(p), sv = showVis(p);
          const cls = `${d ? "is-fin" : ""} ${p.address === me ? "is-me" : ""} ${sv && p.verified === false ? "is-struck" : ""}`;
          return (
            <div key={p.address} className={`lane ${cls}`}>
              <div className="lane-name"><span className="lane-place">{d ? seen.indexOf(p) + 1 : "–"}</span><Badge R={R} p={p} size={24} /><span className="lane-who">{p.nick}</span><span className="lane-tag">{p.host ? "host" : isBot(p) ? "bot" : ""}</span></div>
              <div className="lane-track">
                {lobby ? <span className="lane-line is-ready" style={{ width: "100%" }} /> : <span className="lane-line" style={{ width: d ? pct(p.ms!) : pct(runTo), background: colorOf(R, p.address) }} />}
                {d && <span className="lane-mark" style={{ left: pct(p.ms!) }} />}
                {!lobby && (d || racing) && <span className={`racer ${d ? "landed" : "running"}`} style={{ left: d ? pct(p.ms!) : pct(runTo), background: colorOf(R, p.address) }} aria-hidden="true">{(p.nick[0] ?? "?").toUpperCase()}</span>}
              </div>
              <div className="lane-tail">
                <span className="num">{lobby ? "ready" : d ? <>{fmt(p.ms)} · <a className="in-block" href={txUrl(d.hash)} target="_blank" rel="noreferrer">block {d.height}</a></> : racing ? "racing" : scrub != null && p.done ? "not yet" : R.go && now < (R.startAt ?? 0) ? "on the line" : "didn't finish"}</span>
                <span className="micro faint lane-t2">
                  {d && sv && p.verified && <span className="mark-ok" style={{ margin: 0, width: 14, height: 14 }}><Check /></span>}
                  {lobby || (!d && racing) ? <a href={txUrl(p.joined.hash)} target="_blank" rel="noreferrer">joined {p.joined.height}{p.joined.pq ? " · ML-DSA" : ""}</a>
                    : d && sv ? (p.verified ? "answers check" : p.verified === false ? p.why ?? "doesn't match the sealed finish" : "answers shown")
                    : d && R.ended ? "answers not shown yet" : d ? `sealed ${p.commit!.slice(0, 8)}…${d.pq ? " · ML-DSA" : ""}` : ""}
                </span>
              </div>
            </div>
          );
        })}
        <div className="sweep-col" aria-hidden="true">
          {sweepTo && <span className="sweep" style={{ left: sweepTo }} />}
          {!lobby && S >= limitFor(R.mode) && <span className="strip-limit" style={{ left: "100%" }} />}
        </div>
      </div>
    </div>
  );
}

/** Replay by block: drag through the blocks to watch the finishes land. */
function Replay({ R, value, onChange }: { R: Race; value: number; onChange: (n: number) => void }) {
  const min = R.go!.height, max = R.entries.at(-1)!.height;
  const seen = standings(R).filter((p) => p.done!.height <= value).length;
  const fill = max > min ? ((value - min) / (max - min)) * 100 : 100;
  return (
    <div className="field" style={{ paddingTop: 4 }}>
      <label className="field-label" htmlFor="r-scrub"><span>Replay by block</span><span className="num in-block">block {value}</span></label>
      <input id="r-scrub" className="slider" type="range" min={min} max={max} step={1} value={value} onChange={(e) => onChange(Number(e.target.value))} aria-valuetext={`block ${value}`} style={{ ["--fill" as any]: `${fill}%` }} />
      <p className="small muted" aria-live="polite">{value === min ? "The start block. Nobody has finished." : `${seen} of ${R.players.length} finished by block ${value}.`}</p>
    </div>
  );
}

// ---------- the app ----------
export function App() {
  const race = useRoute();
  const wallet = useWallet();
  return (
    <div className="pf rx">
      <div className="pf-app">
        <header className="rx-top">
          <a className="rx-brand" href="#/"><span className="mark" aria-hidden="true" />Photo Finish</a>
          {race && <span className="chip num">{race}</span>}
          <span className="rx-net small faint">diana testnet</span>
          <span style={{ flex: 1 }} />
          {race && <SoundToggle />}
          {wallet.address
            ? <span className="chip num" title={wallet.address}><span className="dot" style={{ color: "var(--ink)" }} />{short(wallet.address)}</span>
            : <button className="btn btn-quiet btn-sm" type="button" onClick={wallet.connect}>Connect QoreX</button>}
        </header>
        {race ? <RacePage key={race} id={race} wallet={wallet} /> : <Landing wallet={wallet} />}
        <footer className="rx-foot micro faint">Testnet only (qorechain-diana) · every move hybrid-signed with ML-DSA-87 · built with create-qorechain-dapp · <a href="https://github.com/frankclaw66-create/photo-finish" target="_blank" rel="noreferrer">source</a></footer>
      </div>
    </div>
  );
}

const MODE_ICON: Record<Mode, ReactNode> = { riddles: "?", unscramble: "A↻Z", math: "+×", emoji: "◕‿◕", words: "▦", slide: "⊞" };
const modeName = (mode: Mode, opt: number) => `${MODE_INFO[mode].name}${OPTIONS[mode] ? ` · ${OPTIONS[mode]!.name(opt)}` : ""}`;

function Seg<T extends string | number>({ label, id, values, value, set, name }: { label: string; id: string; values: T[]; value: T; set: (v: T) => void; name: (v: T) => string }) {
  const i = values.indexOf(value);
  return (
    <div className="field">
      <span className="field-label" id={id}>{label}</span>
      <div className="seg seg-lg" role="radiogroup" aria-labelledby={id}>
        <span className="seg-ind" style={{ width: `calc((100% - 8px) / ${values.length})`, transform: `translateX(${i * 100}%)` }} />
        {values.map((v) => <button key={String(v)} type="button" role="radio" aria-checked={value === v} className="seg-opt" onClick={() => set(v)}>{name(v)}</button>)}
      </div>
    </div>
  );
}

function ModePicker({ mode, setMode, opt, setOpt }: { mode: Mode; setMode: (m: Mode) => void; opt: number; setOpt: (n: number) => void }) {
  const section = GAMES.includes(mode) ? "games" : "quick";
  const o = OPTIONS[mode];
  return (
    <div style={{ display: "grid", gap: 14 }}>
      <Seg label="Section" id="sec-l" values={["quick", "games"] as const as unknown as string[]} value={section} set={(v) => { const m = v === "games" ? GAMES[0] : QUICK[0]; setMode(m); setOpt(OPTIONS[m]?.def ?? 0); }} name={(v) => (v === "games" ? "Games" : "Quick puzzles")} />
      <div className="field"><span className="field-label" id="mode-l">Mode</span>
        <div className={`mode-tiles ${section}`} role="radiogroup" aria-labelledby="mode-l">
          {(section === "games" ? GAMES : QUICK).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} aria-label={MODE_INFO[m].name} className={`mtile m-${m}`} onClick={() => { setMode(m); setOpt(OPTIONS[m]?.def ?? 0); }}>
              <span className="mtile-ic" aria-hidden="true">{MODE_ICON[m]}</span><b>{MODE_INFO[m].name}</b>{mode === m && <span className="mtile-check" aria-hidden="true">✓</span>}
            </button>))}
        </div></div>
      {o && <Seg label={o.label} id="opt-l" values={o.values} value={opt} set={setOpt} name={o.name} />}
      <p className="small muted mode-blurb">{MODE_INFO[mode].blurb}</p>
    </div>
  );
}

/** The landing's attract loop: four racers and a finish line (a preview), beside the testnet's real latest block. */
function LiveTrack() {
  const [b, setB] = useState<number | null>(null);
  useEffect(() => {
    const read = () => fetch(`${REST}/cosmos/base/tendermint/v1beta1/blocks/latest`, { cache: "no-store" }).then((r) => r.json()).then((j) => { const h = Number(j?.block?.header?.height); if (h) setB(h); }).catch(() => {});
    read(); const i = setInterval(read, 3000); return () => clearInterval(i);
  }, []);
  const racers = [["A", 0], ["K", 1], ["M", 2], ["T", 3]] as const;
  return (
    <div className="live" aria-hidden="true">
      <div className="live-top"><span className="live-dot" />A race, previewed{b ? <span className="num in-block">testnet is at block {b.toLocaleString("en-US")}</span> : null}</div>
      {racers.map(([n, k]) => (
        <div key={k} className="live-lane"><span className="live-run" style={{ background: PALETTE[k], animationDuration: `${[5.2, 6.1, 5.6, 6.8][k]}s`, animationDelay: `${[0, .3, .15, .45][k]}s` }}>{n}</span></div>
      ))}
      <span className="live-finish" />
    </div>
  );
}

function Landing({ wallet }: { wallet: Wallet }) {
  const [nick, setNick] = useState(store.get("pf:nick"));
  const [mode, setMode] = useState<Mode>((store.get("pf:mode", "riddles") as Mode) in MODE_INFO ? (store.get("pf:mode", "riddles") as Mode) : "riddles");
  const [opt, setOpt] = useState<number>(OPTIONS[mode]?.def ?? 0);
  const [code, setCode] = useState("");
  const [codeTouched, setCodeTouched] = useState(false);
  const [opening, setOpening] = useState("");
  const tx = useTx(wallet, opening || "00000000");
  const host = async () => {
    const n = cleanNick(nick); store.set("pf:nick", n); store.set("pf:mode", mode); setNick(n);
    const id = newRaceId(); setOpening(id);
    const r = await tx.run("open", `${TAG} open ${id} ${n} ${mode}${OPTIONS[mode] ? ` ${opt}` : ""}`, id);
    if (r) setTimeout(() => { location.hash = `#/r/${id}`; }, 700);
  };
  const codeOk = /^[0-9a-f]{8}$/.test(code);
  const demo = useRace(DEMO_RACE);
  const now = useChainClock();
  const [scrub, setScrub] = useState<number | null>(null);
  const D = demo.R;
  const demoReady = !!(D?.go && D.ended);
  const scrubV = scrub ?? (demoReady ? D!.entries.at(-1)!.height : 0);
  return (
    <main className="rx-main" style={{ gap: 64, paddingTop: 48 }}>
      <section className="ld-hero">
        <div style={{ display: "grid", gap: 20 }}>
          <p className="small muted">A puzzle race on QoreChain</p>
          <h1 className="ld-h1">Race your friends. <em>The chain calls the photo finish.</em></h1>
          <LiveTrack />
          <p className="ld-lede">Race friends through quick puzzles (riddles, scrambled words, sums, emoji) or a real game: word guess or a sliding block puzzle. Nobody, the host included, knows the puzzles until the start block, and the finishing order is the order of the blocks.</p>
        </div>
        <div className="ld-card">
          <div className="field"><label className="field-label" htmlFor="l-name">Your name</label>
            <div className="control"><input id="l-name" className="input" value={nick} onChange={(e) => setNick(e.target.value)} placeholder="e.g. ada" maxLength={16} autoComplete="nickname" /></div></div>
          <ModePicker mode={mode} setMode={setMode} opt={opt} setOpt={setOpt} />
          <button className="btn btn-primary btn-block btn-play" type="button" onClick={host} disabled={tx.busy} aria-busy={tx.busy}>Host a race <span aria-hidden="true">▶</span></button>
          <p className="micro faint">Opening a race is one hybrid-signed transaction. Alone? Add two bots in the lobby.</p>
          <TxSteps tx={tx.t} kind="open" retry={tx.retry} />
          {tx.t.phase === "block" && <p className="msg" role="status"><span className="mark-ok" aria-hidden="true"><Check /></span><span>Race <span className="num">{opening}</span> is open. Taking you to the lobby…</span></p>}
          {!hasQorex() && <p className="small muted">Open this page in the QoreX app's browser, on testnet, to host or join. You can watch any race without a wallet.</p>}
          <form className="field" style={{ borderTop: "1px solid var(--rule)", paddingTop: 20 }} onSubmit={(e) => { e.preventDefault(); setCodeTouched(true); if (codeOk) { store.set("pf:nick", cleanNick(nick)); location.hash = `#/r/${code}`; } }}>
            <label className="field-label" htmlFor="l-code">Have a code?</label>
            <div className="control" style={{ gap: 8 }}><input id="l-code" className="input input-mono" value={code} onChange={(e) => setCode(e.target.value.trim().toLowerCase())} onBlur={() => setCodeTouched(true)} placeholder="3fa9c1d2" maxLength={8} autoComplete="off" autoCapitalize="off" spellCheck={false} aria-invalid={codeTouched && !!code && !codeOk} style={{ paddingRight: 16 }} /><button className="btn btn-secondary" type="submit">Open</button></div>
            {codeTouched && code && !codeOk && <p className="msg msg-error"><span className="mark-err" aria-hidden="true">×</span><span>A race code is 8 characters, 0–9 and a–f.</span></p>}
          </form>
        </div>
      </section>

      <section className="ld-sec" aria-labelledby="l-replay">
        <div className="board-head"><div style={{ display: "grid", gap: 6 }}>
          <h2 id="l-replay">Race <span className="num">{DEMO_RACE}</span>, as the chain saw it</h2>
          <p className="muted">Every place is a block. Drag through the blocks to watch the finishes land. Nobody's clock was asked.</p></div>
          <a className="btn btn-secondary btn-sm" href={`#/r/${DEMO_RACE}`}>Open the race</a></div>
        {demoReady ? <><Strip R={D!} now={now} scrub={scrubV} /><Replay R={D!} value={scrubV} onChange={setScrub} /></>
          : <div style={{ display: "grid" }}><span className="skel" style={{ height: 59, marginBottom: 1, opacity: .7 }} /><span className="skel" style={{ height: 59, marginBottom: 1, opacity: .5 }} /><span className="skel" style={{ height: 59, opacity: .3 }} /></div>}
      </section>

      <section className="ld-sec" aria-labelledby="l-how">
        <div style={{ display: "grid", gap: 6 }}><h2 id="l-how">How a race works</h2><p className="muted" style={{ maxWidth: "48em" }}>No game server decides who won. Every move is a tiny transfer to the race's mailbox with a memo, and every screen reads them in block order with the same rules.</p></div>
        <ol className="ld-steps">
          <li><span className="num faint">1</span><b>Host and share.</b><span className="small muted">The host opens a race (one transaction) and shares the link. Players join with QoreX, each with a hybrid-signed transaction. Alone? Add two bots.</span><code>pf1 open &lt;race&gt; &lt;name&gt; &lt;mode&gt;</code><code>pf1 join &lt;race&gt; &lt;name&gt;</code></li>
          <li><span className="num faint">2</span><b>The start block picks the puzzles.</b><span className="small muted">When the host starts, that transaction's hash picks the puzzles in the host's mode (or scrambles the board). Every screen counts down from the same block.</span><code>pf1 go &lt;race&gt;</code></li>
          <li><span className="num faint">3</span><b>Race.</b><span className="small muted">Each answer is checked in your browser. When you solve all five, one transaction seals your finish: a hash of your answers and your address. Nobody can read it, and nobody can copy it.</span><code>pf1 done &lt;race&gt; &lt;commit&gt;</code></li>
          <li><span className="num faint">4</span><b>Photo finish.</b><span className="small muted">Places are the block order of the finishes, not anyone's clock. After the race, everyone's answers open and every screen checks them.</span><code>pf1 show &lt;race&gt; &lt;answers&gt;</code></li>
        </ol>
      </section>

      <section className="ld-sec" aria-labelledby="l-modes">
        <div style={{ display: "grid", gap: 6 }}><h2 id="l-modes">Quick puzzles</h2><p className="muted">Five short puzzles each. Fast, and fair to everyone in the room.</p></div>
        <div className="ld-modes">
          <div className="ld-mode"><b>Riddles</b><span className="ex">What has hands but can't clap?</span><span className="small muted">A server-side bank of 40, picked by the start hash.</span></div>
          <div className="ld-mode"><b>Unscramble</b><span className="ex num">T B U Q I → QUBIT</span><span className="small muted">40 words, letters shuffled by the start hash.</span></div>
          <div className="ld-mode"><b>Math sprint</b><span className="ex num">47 × 6 + 13</span><span className="small muted">Made from the start hash itself: no bank, nothing to leak.</span></div>
          <div className="ld-mode"><b>Emoji</b><span className="ex">🧱⛓️ → BLOCKCHAIN</span><span className="small muted">A bank of 30 emoji pairs.</span></div>
        </div>
      </section>

      <section className="ld-sec" aria-labelledby="l-games">
        <div style={{ display: "grid", gap: 6 }}><h2 id="l-games">Games</h2><p className="muted">Longer races with a real game in them. Same rules: the start block deals, finishes are sealed, block order decides.</p></div>
        <div className="ld-modes ld-games">
          <div className="ld-mode"><b>Word guess</b><span className="ex"><span className="tiles-demo" aria-label="C right spot, H wrong spot, A not in the word, I right spot, N right spot"><i className="g">C</i><i className="y">H</i><i className="x">A</i><i className="g">I</i><i className="g">N</i></span></span><span className="small muted">Three hidden words, 4, 5 or 6 letters (the host picks). Every guess must be a real word; each letter says right spot, wrong spot or not in it. The answers stay on the server, so nobody can read them out of the page.</span></div>
          <div className="ld-mode"><b>Block puzzle</b><span className="ex"><span className="board-demo" aria-hidden="true">{[1, 2, 3, 4, 5, 6, 7, 0, 8].map((t) => <i key={t} className={t ? "" : "gap"}>{t || ""}</i>)}</span></span><span className="small muted">One sliding board, 3 × 3 or 4 × 4, scrambled by the start block's hash: everyone gets the same one. Your finish seals your moves; afterwards every screen replays them and checks they solve the board. No server involved.</span></div>
        </div>
      </section>

      <section className="ld-sec" aria-labelledby="l-lim">
        <h2 id="l-lim">Limits, honestly</h2>
        <ul className="ld-limits">
          <li>Riddle answers are checked in the browser against salted hashes, so a determined player could brute-force a one-word answer instead of solving it. It would rarely be faster than thinking.</li>
          <li>The countdown uses the start block's time and your device's clock. Places never do.</li>
          <li>Over many races the bank's answers become public through shown answers. The bank is meant to grow.</li>
          <li>The board updates per finish, not per riddle: a per-riddle transaction would mean a wallet prompt mid-race.</li>
        </ul>
      </section>

      <section className="ld-end"><p>Race your friends. One block decides.</p>
        <div className="row"><a className="btn btn-secondary" href={`#/r/${DEMO_RACE}`}>Watch a race</a><button className="btn btn-primary" type="button" onClick={() => { scrollTo({ top: 0, behavior: "smooth" }); setTimeout(() => document.getElementById("l-name")?.focus(), 400); }}>Host a race</button></div>
      </section>
    </main>
  );
}

function RacePage({ id, wallet }: { id: string; wallet: Wallet }) {
  const { R, riddles, err, refresh, load } = useRace(id);
  const now = useChainClock();
  const tx = useTx(wallet, id, refresh);
  const me = R?.players.find((p) => p.address === wallet.address);
  const iAmHost = !!R && R.host === wallet.address;
  const modal = useRef<HTMLDialogElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false);
  const [scrub, setScrub] = useState<number | null>(null);

  // The host's screen drives the bots: they join on request, finish at their own pace, show answers after.
  const bots = R?.players.some(isBot);
  const botBusy = useRef(false);
  const [botMsg, setBotMsg] = useState("");
  const [botsJoining, setBotsJoining] = useState(false);
  const botCall = useCallback(async (action: "join" | "tick") => {
    if (botBusy.current) return; botBusy.current = true;
    try {
      const r = await fetch(`/api/bots?race=${id}&action=${action}`, { method: "POST" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok && r.status !== 202) setBotMsg(j.error ?? `bots: ${r.status}`); else { setBotMsg(""); if (j.done?.length) refresh(); }
    } finally { botBusy.current = false; }
  }, [id, refresh]);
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

  // The sweep: when your finish lands while you watch, the reading line travels from the start block to your mark.
  const [sweep, setSweep] = useState<string | null>(null);
  const [flash, setFlash] = useState(false);
  // Countdown ticks, the start, and a soft knock whenever someone else's finish lands.
  const secLeft = R?.go ? Math.ceil((R.startAt! - now) / 1000) : null;
  const lastSec = useRef<number | null>(null);
  useEffect(() => {
    if (secLeft == null || secLeft === lastSec.current) return;
    if (lastSec.current != null) { if (secLeft > 0 && secLeft <= 3) sfx.tick(); if (secLeft === 0) sfx.go(); }
    lastSec.current = secLeft;
  }, [secLeft]);
  const finCount = R ? R.players.filter((p) => p.done).length : 0;
  const lastFin = useRef(finCount);
  useEffect(() => { if (finCount > lastFin.current && !(me?.done && lastFin.current === finCount - 1 && me.done.hash === R?.players.filter((p) => p.done).sort((a, b) => b.done!.height - a.done!.height)[0]?.done?.hash)) sfx.land(); lastFin.current = finCount; }, [finCount]); // eslint-disable-line react-hooks/exhaustive-deps
  const sweptRef = useRef(false);
  const myDone = me?.done?.hash;
  useEffect(() => {
    if (!myDone || sweptRef.current || !R?.startAt) return;
    sweptRef.current = true;
    setSweep("0%"); setFlash(true); sfx.finish(); setTimeout(() => setFlash(false), 700);
    const S = scaleFor(Math.max(me!.ms ?? 0, now - R.startAt));
    requestAnimationFrame(() => requestAnimationFrame(() => setSweep(`${Math.min(100, ((me!.ms ?? 0) / S) * 100).toFixed(2)}%`)));
    const t = setTimeout(() => setSweep(null), 1600);
    return () => clearTimeout(t);
  }, [myDone]); // eslint-disable-line react-hooks/exhaustive-deps

  if (load === "loading") return (
    <main className="rx-main" aria-busy="true">
      <div className="rx-head"><div style={{ display: "grid", gap: 12 }}><span className="skel" style={{ width: 280, height: 16 }} /><span className="skel" style={{ width: 160, height: 40 }} /></div><span className="skel" style={{ width: 120, height: 40 }} /></div>
      <div className="track"><div className="track-in"><span className="skel" style={{ width: "70%", height: 28 }} /><span className="skel" style={{ height: 56 }} /></div></div>
      <p className="small muted" role="status">Reading the race from the chain…</p>
    </main>
  );
  if (load === "error") return (
    <main className="rx-main"><div className="track"><div className="track-in">
      <p className="small muted">Race <span className="num">{id}</span></p>
      <h1 className="track-title">Can't reach the testnet API.</h1>
      <p className="muted">{err}. Every move is on chain, so nothing is lost. This page picks up where it left off when the API answers.</p>
      <div className="row"><button className="btn btn-primary" type="button" onClick={refresh}>Try again</button><span className="num small faint">api-testnet.qore.host</span></div>
    </div></div></main>
  );
  if (load === "missing" || !R) return <Missing id={id} refresh={refresh} />;

  const started = !!R.go && R.startAt! <= now;
  const counting = !!R.go && !started;
  const raceMs = R.go ? now - R.startAt! : 0;
  const order = standings(R);
  const stateWord = !R.go ? "Lobby" : counting ? "Get ready" : R.ended ? "Results" : "Racing";
  const clock = !R.go ? "0:00" : counting ? `−0:0${Math.ceil(-raceMs / 1000)}` : R.ended ? fmt(R.endAt! - R.startAt!) : fmt(Math.max(0, raceMs));
  const link = `${location.origin}/#/r/${id}`;
  const lastH = R.entries.at(-1)!.height;
  const scrubV = R.ended && R.go ? (scrub ?? lastH) : null;
  const myAnswers: string[] = me ? JSON.parse(store.get(`pf:progress:${R.id}:${me.address}`, "[]")) : [];
  const winner = order.find((p) => p.verified !== false);

  return (
    <main className="rx-main">
      <div className="rx-head">
        <div style={{ display: "grid", gap: 6 }}>
          <p className="small muted">Race <span className="num">{id}</span> · {modeName(R.mode, R.opt)} · hosted by {R.players[0]?.nick} · {R.players.length} player{R.players.length > 1 ? "s" : ""}</p>
          <h1 className="rx-h1">{stateWord}</h1>
        </div>
        <div className="rx-clock"><span className="num rx-time" role="timer" aria-label="Race clock">{clock}</span><span className="num small faint">{R.go ? <span className="in-block">start block {R.go.height}</span> : "not started"} · limit {fmt(limitFor(R.mode))}</span></div>
      </div>

      <section className="track" aria-label="Your race">
        {!R.go && (
          <div className="track-in">
            {iAmHost ? <>
              <h2 className="track-title">Share the invite link, then start when everyone's in.</h2>
              <p className="muted">You're the host. {R.players.length < 2 ? "A race needs at least two players." : `${R.players.length} players ready.`}</p>
              <div className="field"><label className="field-label" htmlFor="r-invite">Invite link</label>
                <div className="control" style={{ gap: 8 }}><input id="r-invite" className="input input-mono" value={link} readOnly onFocus={(e) => e.target.select()} style={{ paddingRight: 16 }} /><button className="btn btn-secondary" type="button" onClick={() => navigator.clipboard?.writeText(link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); })}>{copied ? "Copied" : "Copy"}</button></div></div>
              <div className="row">
                {!bots && <button className="btn btn-secondary" type="button" aria-busy={botsJoining} disabled={botsJoining} onClick={async () => { setBotsJoining(true); await botCall("join"); setBotsJoining(false); refresh(); }}>{botsJoining ? "Bots are joining…" : "Add two bots"}</button>}
                <button className="btn btn-primary" type="button" disabled={R.players.length < 2 || tx.busy} aria-busy={tx.busy} onClick={() => modal.current?.showModal()}>Start the race</button>
              </div>
              <TxSteps tx={tx.t} kind="go" retry={tx.retry} />
              <p className="micro faint">Mode: {modeName(R.mode, R.opt)}. The start transaction's hash {R.mode === "slide" ? "scrambles the board" : "picks the puzzles"}, so you don't know {R.mode === "slide" ? "it" : "them"} either.</p>
            </> : me ? <>
              <h2 className="track-title">You're in.</h2>
              <p className="muted">Waiting for {R.players[0]?.nick} to start. Keep this screen open: the countdown starts on every screen at the same block.</p>
            </> : <JoinForm R={R} tx={tx} wallet={wallet} />}
          </div>
        )}
        {counting && (
          <div className="track-in" style={{ justifyItems: "start" }}>
            <span className="count-wrap"><span className="num count-n pulse" aria-live="assertive" key={Math.ceil(-raceMs / 1000)}>{Math.max(1, Math.ceil(-raceMs / 1000))}</span></span>
            <p className="muted">Started at <span className="num in-block">block {R.go!.height}</span> on every screen. {modeName(R.mode, R.opt)}: {R.mode === "slide" ? "one board" : R.mode === "words" ? "three words" : "five puzzles"}, {limitFor(R.mode) / 60000} minutes.</p>
          </div>
        )}
        {started && !R.ended && raceMs < 1200 && <div className="go-splash" aria-hidden="true">GO</div>}
        {started && !R.ended && me && !me.done && (R.mode === "slide" ? <SlideTrack R={R} me={me} now={now} tx={tx} />
          : riddles ? (R.mode === "words" ? <WordTrack R={R} me={me} riddles={riddles} now={now} tx={tx} /> : <Track R={R} me={me} riddles={riddles} now={now} tx={tx} />)
          : <div className="track-in"><span className="skel" style={{ width: "70%", height: 28 }} /><p className="small muted">Fetching the puzzles this start block picked…</p></div>)}
        {started && !R.ended && me?.done && (
          <div className="track-in rise" role="status">
            <p className="small muted">You finished</p>
            <p className="num place place-in">{place(order.indexOf(me) + 1)}{order.indexOf(me) === 0 ? "!" : ""}</p>
            <p className="num"><b>{fmt(me.ms)}</b> · <a className="in-block" href={txUrl(me.done.hash)} target="_blank" rel="noreferrer">block {me.done.height}</a></p>
            <p className="muted">Your answers stay sealed until the race ends, so nobody still racing can copy them.</p>
            <p className="small faint">{R.players.filter((p) => !p.done).length} still racing.</p>
          </div>
        )}
        {started && !R.ended && !me && (
          <div className="track-in">
            <h2 className="track-title">You're watching.</h2>
            <p className="muted">The board updates as each finish lands on chain. You can watch any race without a wallet.</p>
            {riddles && QUICK.includes(R.mode) && <div style={{ display: "grid", gap: 8 }}><p className="small muted">The start block picked these five</p><ol className="pz-list">{riddles.map((r, k) => <li key={r.id}><span className="num faint">{k + 1}</span><span>{r.text}</span><span /></li>)}</ol></div>}
          </div>
        )}
        {R.ended && (
          <div className="track-in">
            {order.length > 0 && <Podium R={R} order={order} />}
            <div className="row" style={{ gap: 12 }}><h2 className="track-title">{winner ? `${winner.nick} wins` : "Nobody finished"}</h2>{winner?.verified && <span className="chip"><span className="mark-ok" style={{ margin: 0, width: 14, height: 14 }}><Check /></span>answers check</span>}</div>
            <p className="muted">The race is over, so answers can open now. A place counts once its answers match the sealed finish and every {MODE_INFO[R.mode].noun.toLowerCase()}.</p>
            {me?.done && !me.show && (myAnswers.length === countFor(R.mode)
              ? <div><button className="btn btn-primary" type="button" disabled={tx.busy} aria-busy={tx.busy} onClick={() => tx.run("show", `${TAG} show ${R.id} ${myAnswers.map(norm).join(",")}`)}>Show my answers to confirm my place</button></div>
              : <p className="msg msg-error"><span className="mark-err" aria-hidden="true">×</span><span>This browser doesn't have your answers, so it can't confirm your place. Open the race on the device you raced on.</span></p>)}
            <TxSteps tx={tx.t} kind="show" retry={tx.retry} />
            {me?.verified && <p className="msg" role="status" style={{ color: "var(--ink)" }}><span className="mark-ok" aria-hidden="true"><Check /></span><span>Your answers check. {place(order.indexOf(me) + 1)} place stands.</span></p>}
            {me && !me.done && <p className="msg msg-error"><span className="mark-err" aria-hidden="true">×</span><span>The time limit passed before you sealed a finish. Finishes after {fmt(limitFor(R.mode))} don't count.</span></p>}
            {scrubV != null && <Replay R={R} value={scrubV} onChange={setScrub} />}
            {riddles && R.mode !== "slide" && <details className="pz-details"><summary>The puzzles and answers</summary><ol className="pz-list">{riddles.map((r, k) => <li key={r.id}><span className="num faint">{k + 1}</span><span>{r.text || `Word ${k + 1}`}</span><span className="num">{order.find((p) => p.answers && p.verified)?.answers?.[k]?.toUpperCase() ?? "…"}</span></li>)}</ol></details>}
          </div>
        )}
        {botMsg && <p className="msg msg-error" style={{ marginTop: 12 }}><span className="mark-err" aria-hidden="true">×</span><span>{botMsg}</span></p>}
      </section>

      <section className="board" aria-labelledby="b-h">
        <div className="board-head"><div style={{ display: "grid", gap: 4 }}><h2 id="b-h" style={{ fontSize: 22, lineHeight: "28px", fontWeight: 600 }}>The board</h2><p className="small muted">Read from the chain. Places follow block order, then the order inside the block.</p></div>
          <button className="btn btn-secondary btn-sm" type="button" onClick={() => drawer.current?.showModal()}>Moves on chain</button></div>
        <Strip R={R} now={now} me={wallet.address} scrub={scrubV} sweepTo={sweep} />
      </section>

      {flash && <div className="flash" aria-hidden="true" />}
      <dialog className="modal" ref={modal} aria-labelledby="rm-title" onClick={(e) => { if (e.target === modal.current) modal.current?.close(); }}>
        <div className="modal-body"><h2 className="modal-title" id="rm-title">Start the race?</h2>
          <p className="muted">Players can't join after the start. The start transaction's hash {R.mode === "slide" ? "scrambles the board" : "picks the puzzles"}, so you don't know {R.mode === "slide" ? "it" : "them"} either.</p>
          <p className="small num faint">{modeName(R.mode, R.opt)} · {limitFor(R.mode) / 60000} minutes · {R.players.length} players</p></div>
        <div className="modal-actions"><button className="btn btn-secondary" type="button" onClick={() => modal.current?.close()}>Not yet</button>
          <button className="btn btn-primary" type="button" autoFocus onClick={() => { modal.current?.close(); tx.run("go", `${TAG} go ${R.id}`); }}>Start the race</button></div>
      </dialog>

      <dialog className="drawer" ref={drawer} aria-labelledby="md-title" onClick={(e) => { if (e.target === drawer.current) drawer.current?.close(); }}>
        <div className="drawer-head"><div style={{ display: "grid", gap: 2 }}><h2 id="md-title" style={{ fontSize: 22, lineHeight: "28px", fontWeight: 600 }}>Moves on chain</h2><p className="micro faint num">race {id} · mailbox {short(mailbox(id))}</p></div>
          <button className="icon-btn" type="button" aria-label="Close" onClick={() => drawer.current?.close()}><Close /></button></div>
        <div className="drawer-body">
          <p className="small muted">Every move is a 1 uqor transfer to the race's mailbox with a memo. Every screen reads them in block order with the same rules.</p>
          <ol className="moves">{R.entries.map((e) => {
            const who = R.players.find((p) => p.address === e.sender)?.nick ?? short(e.sender);
            const memo = `${TAG} ${e.kind} ${id} ${e.args.join(" ")}`;
            return <li key={e.hash}><span className="k">{e.kind}</span><span><b>{who}</b> · <a className="num in-block" href={txUrl(e.hash)} target="_blank" rel="noreferrer">block {e.height}</a>{e.pq ? <span className="faint"> · ML-DSA-87</span> : null}<br /><span className="memo">{memo.length > 48 ? `${memo.slice(0, 48)}…` : memo}</span></span></li>;
          })}</ol>
          <div style={{ display: "grid", gap: 8 }}><b>Ignored moves</b>{R.ignored.length ? <ol className="moves ign">{R.ignored.map(({ entry, why }) => <li key={entry.hash}><span><span className="num">{entry.kind}</span> at block {entry.height}: {why}</span></li>)}</ol>
            : <p className="small muted">Every move in this race followed the rules. A move out of turn, like joining after the start, would be listed here with the reason.</p>}</div>
        </div>
      </dialog>
    </main>
  );
}

function Missing({ id, refresh }: { id: string; refresh: () => void }) {
  const [code, setCode] = useState("");
  const ok = /^[0-9a-f]{8}$/.test(code);
  return (
    <main className="rx-main"><div className="track"><div className="track-in">
      <p className="small muted">Race <span className="num">{id}</span></p>
      <h1 className="track-title">No race with this code on chain yet.</h1>
      <p className="muted">If it was just opened, give it a few seconds. Races live on chain, so a code from another device works here too.</p>
      <div className="row"><button className="btn btn-primary" type="button" onClick={refresh}>Check again</button><a className="btn btn-quiet" href="#/">Host a race instead</a></div>
      <form className="field" style={{ borderTop: "1px solid var(--rule)", paddingTop: 20 }} onSubmit={(e) => { e.preventDefault(); if (ok) location.hash = `#/r/${code}`; }}>
        <label className="field-label" htmlFor="nf-code">Try another code</label>
        <div className="control" style={{ gap: 8 }}><input id="nf-code" className="input input-mono" value={code} onChange={(e) => setCode(e.target.value.trim().toLowerCase())} placeholder="3fa9c1d2" maxLength={8} autoComplete="off" spellCheck={false} style={{ paddingRight: 16 }} /><button className="btn btn-secondary" type="submit" disabled={!ok}>Open</button></div>
      </form>
    </div></div></main>
  );
}

function JoinForm({ R, tx, wallet }: { R: Race; tx: ReturnType<typeof useTx>; wallet: Wallet }) {
  const [nick, setNick] = useState(store.get("pf:nick"));
  const [bal, setBal] = useState<string | null>(null);
  useEffect(() => {
    if (!wallet.address) return;
    createClient({ network: "testnet", endpoints: { rest: REST } }).rest.getAllBalances(wallet.address).then((r: any) => {
      const q = (r.balances ?? []).find((b: any) => b.denom === "uqor"); setBal(q ? (Number(q.amount) / 1e6).toFixed(2) : "0");
    }).catch(() => {});
  }, [wallet.address]);
  const full = R.players.length >= MAX_PLAYERS;
  return <>
    <h2 className="track-title">Join this race.</h2>
    <p className="muted">Joining is one hybrid-signed transaction from QoreX. Have your wallet ready: the race starts when {R.players[0]?.nick} says so.</p>
    <form className="field" onSubmit={(e) => { e.preventDefault(); const n = cleanNick(nick); store.set("pf:nick", n); tx.run("join", `${TAG} join ${R.id} ${n}`); }}>
      <label className="field-label" htmlFor="j-name">Your name</label>
      <div className="control" style={{ gap: 8 }}><input id="j-name" className="input" value={nick} onChange={(e) => setNick(e.target.value)} placeholder="e.g. ada" maxLength={16} style={{ paddingRight: 16 }} />
        <button className="btn btn-primary" type="submit" disabled={full || tx.busy} aria-busy={tx.busy}>{full ? "Race is full" : wallet.address ? "Join the race" : "Connect QoreX and join"}</button></div>
    </form>
    <TxSteps tx={tx.t} kind="join" retry={tx.retry} />
    {wallet.address && bal !== null && <p className="micro faint">Your testnet balance: <span className="num">{bal}</span> QOR (read with @qorechain/sdk). Each move costs a tiny fee.</p>}
  </>;
}

function Track({ R, me, riddles, now, tx }: { R: Race; me: Player; riddles: Riddle[]; now: number; tx: ReturnType<typeof useTx> }) {
  const key = `pf:progress:${R.id}:${me.address}`;
  const [answers, setAnswers] = useState<string[]>(() => JSON.parse(store.get(key, "[]")));
  const [guess, setGuess] = useState("");
  const [wrong, setWrong] = useState(0);
  const [hint, setHint] = useState(false);
  const [pop, setPop] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const i = answers.length;
  useEffect(() => { store.set(key, JSON.stringify(answers)); setHint(false); setGuess(""); setWrong(0); input.current?.focus(); }, [answers, key]);
  const finished = i >= riddles.length;
  const noun = MODE_INFO[R.mode].noun;

  if (finished) return <Seal R={R} me={me} answers={answers} tx={tx} lead="All five solved" bars={riddles.length} />;
  const r = riddles[i];
  const check = (e: React.FormEvent) => {
    e.preventDefault();
    if (!norm(guess)) return;
    if (r.hashes.includes(answerHash(R.id, r.id, guess))) { sfx.correct(); setPop((n) => n + 1); setAnswers([...answers, norm(guess)]); }
    else { sfx.wrong(); setWrong((w) => w + 1); setGuess(""); }
  };
  let text: ReactNode = r.text;
  if (R.mode === "unscramble") text = <>Unscramble <span className="num" style={{ letterSpacing: ".14em" }}>{r.text}</span></>;
  if (R.mode === "math") text = <span className="num">{r.text} = ?</span>;
  if (R.mode === "emoji") text = <span style={{ fontSize: 56, lineHeight: "64px" }}>{r.text}</span>;
  return (
    <div className="track-in">
      <div className="five" aria-hidden="true">{riddles.map((x, k) => <span key={x.id} className={k < i ? `is-ok ${k === i - 1 ? "seg-pop" : ""}` : k === i ? "is-now" : ""} />)}</div>
      <p className="small muted">{noun} {i + 1} of {riddles.length} · <span className="num">{fmt(Math.max(0, now - R.startAt!))}</span></p>
      {pop > 0 && <span className="correct-pop" key={`p${pop}`} aria-hidden="true">✓ Correct</span>}
      <p className="puzzle slide-in" key={r.id} id="r-pt">{text}</p>
      <form className="answer" onSubmit={check}>
        <label className="vh" htmlFor="r-ans">Your answer</label>
        <input id="r-ans" ref={input} className={`input input-lg ${wrong ? "nudge" : ""}`} key={`w${wrong}`} value={guess} onChange={(e) => setGuess(e.target.value)} placeholder={r.kind === "number" ? "the answer" : `${r.letters} letters`} inputMode={r.kind === "number" ? "numeric" : "text"} autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="go" aria-invalid={wrong > 0} aria-describedby="r-pt r-msg" autoFocus />
        <button className="btn btn-primary" type="submit">Check</button>
      </form>
      <div className="row-between" id="r-msg" aria-live="polite">
        {!r.hint ? <span className="small faint">No hints in a sprint.</span> : hint ? <p className="small"><b>Hint.</b> {r.hint}</p> : <button className="btn btn-quiet btn-sm" type="button" onClick={() => setHint(true)}>Show a hint</button>}
        {wrong > 0 && <p className="msg msg-error"><span className="mark-err" aria-hidden="true">×</span><span>Not that one. Checked in your browser; nothing was sent.</span></p>}
      </div>
    </div>
  );
}

function Podium({ R, order }: { R: Race; order: Player[] }) {
  const top = order.slice(0, 3), arrange = [top[1], top[0], top[2]];
  return (
    <div className="podium" aria-label="Podium">
      {arrange.map((p, k) => p ? (
        <div key={p.address} className={`pod pod-${[2, 1, 3][k]}`} style={{ animationDelay: `${[0.15, 0, 0.3][k]}s` }}>
          <Badge R={R} p={p} size={[40, 52, 36][k]} />
          <b>{p.nick}</b>
          <span className="num small">{fmt(p.ms)}{p.verified ? " ✓" : ""}</span>
          <span className="pod-step num">{[2, 1, 3][k]}</span>
        </div>
      ) : <div key={k} />)}
    </div>
  );
}

/** The finish: one transaction carrying a hash of your answers and your address. Sent as soon as you're done. */
function Seal({ R, me, answers, tx, lead, bars }: { R: Race; me: Player; answers: string[]; tx: ReturnType<typeof useTx>; lead: string; bars: number }) {
  const commit = commitment(R.id, me.address, answers);
  const sent = useRef(false);
  const seal = () => { sent.current = true; tx.run("done", `${TAG} done ${R.id} ${commit}`); };
  useEffect(() => { if (!sent.current && !tx.busy) seal(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="track-in">
      <div className="five" aria-hidden="true" style={{ gridTemplateColumns: `repeat(${bars}, minmax(0, 1fr))` }}>{Array.from({ length: bars }, (_, k) => <span key={k} className="is-ok" />)}</div>
      <h2 className="track-title">{lead}</h2>
      <p className="muted">Your finish is one transaction: a hash of your answers and your address. Approve it in QoreX: its block decides your place.</p>
      <p className="num small faint">sha256 {commit.slice(0, 12)}…{commit.slice(-8)}</p>
      {tx.t.kind !== "done" || tx.t.phase === "idle" ? <div><button className="btn btn-primary" type="button" onClick={seal}>Seal my finish</button></div> : null}
      <TxSteps tx={tx.t} kind="done" retry={tx.retry} extra="Your answers are saved on this device." />
    </div>
  );
}

type Row = { g: string; marks: string };
const KEYS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];

/** Word guess: three hidden words. The server marks each guess; the answers never reach this page. */
function WordTrack({ R, me, riddles, now, tx }: { R: Race; me: Player; riddles: Riddle[]; now: number; tx: ReturnType<typeof useTx> }) {
  const key = `pf:progress:${R.id}:${me.address}`, rowsKey = `pf:rows:${R.id}:${me.address}`;
  const [answers, setAnswers] = useState<string[]>(() => JSON.parse(store.get(key, "[]")));
  const [rows, setRows] = useState<Row[]>(() => JSON.parse(store.get(rowsKey, "[]")));
  const [guess, setGuess] = useState("");
  const [msg, setMsg] = useState("");
  const [nudge, setNudge] = useState(0);
  const [busy, setBusy] = useState(false);
  const [winning, setWinning] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const i = answers.length, n = R.opt;
  useEffect(() => { store.set(key, JSON.stringify(answers)); }, [answers, key]);
  useEffect(() => { store.set(rowsKey, JSON.stringify(rows)); }, [rows, rowsKey]);
  useEffect(() => { input.current?.focus(); }, [i]);
  if (i >= riddles.length) return <Seal R={R} me={me} answers={answers} tx={tx} lead="All three words cracked" bars={riddles.length} />;
  const letters: Record<string, string> = {};
  for (const r of rows) [...r.g].forEach((ch, k) => { const m = r.marks[k]; if (m === "g" || (m === "y" && letters[ch] !== "g") || !letters[ch]) letters[ch] = m; });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (winning || busy) return;
    const g = norm(guess);
    if (g.length !== n) { setMsg(`${n} letters, please.`); setNudge((x) => x + 1); return; }
    setBusy(true); setMsg("");
    try {
      const r = await fetch(`/api/guess?race=${R.id}&go=${R.go!.hash}&i=${i}&g=${g}`);
      const j = await r.json();
      if (!r.ok) { setMsg(j.error ?? "Couldn't check that guess."); return; }
      if (!j.ok) { sfx.wrong(); setMsg(`${j.why}.`); setNudge((x) => x + 1); return; }
      setGuess("");
      setRows([...rows, { g, marks: j.marks }]);
      if (j.marks === "g".repeat(n) && riddles[i].hashes.includes(answerHash(R.id, riddles[i].id, g))) {
        sfx.correct(); setMsg(""); setWinning(true);
        setTimeout(() => { setRows([]); setAnswers((a) => [...a, g]); setWinning(false); }, 160 * n + 600); // let the tiles flip first
      } else sfx.tick();
    } catch { setMsg("Couldn't reach the server. Try again."); } finally { setBusy(false); input.current?.focus(); }
  };
  const shown = rows.slice(-6);
  return (
    <div className="track-in">
      <div className="five" aria-hidden="true" style={{ gridTemplateColumns: `repeat(${riddles.length}, minmax(0, 1fr))` }}>{riddles.map((x, k) => <span key={x.id} className={k < i ? "is-ok" : k === i ? "is-now" : ""} />)}</div>
      <p className="small muted">Word {i + 1} of {riddles.length} · {n} letters · {rows.length} guess{rows.length === 1 ? "" : "es"} · <span className="num">{fmt(Math.max(0, now - R.startAt!))}</span></p>
      <div className="wg" style={{ ["--n" as any]: n }} role="list" aria-label="Your guesses">
        {shown.map((r, k) => <div key={rows.length - shown.length + k} className={`wg-row ${r.marks === "g".repeat(n) ? "win" : ""}`} role="listitem" aria-label={`${r.g}: ${[...r.marks].map((m, j) => `${r.g[j]} ${m === "g" ? "right spot" : m === "y" ? "wrong spot" : "not in it"}`).join(", ")}`}>{[...r.g].map((ch, j) => <span key={j} className={`wg-t flip ${r.marks[j]}`} style={{ animationDelay: `${j * 160}ms` }}>{ch}</span>)}</div>)}
        <div className="wg-row" aria-hidden="true">{Array.from({ length: n }, (_, j) => <span key={j} className="wg-t cur">{norm(guess)[j] ?? ""}</span>)}</div>
      </div>
      <form className="answer" onSubmit={submit}>
        <label className="vh" htmlFor="r-ans">Your guess</label>
        <input id="r-ans" ref={input} key={`n${nudge}`} className={`input input-lg input-mono ${nudge ? "nudge" : ""}`} value={guess} onChange={(e) => setGuess(e.target.value.replace(/[^a-z]/gi, "").slice(0, n))} placeholder={`a ${n}-letter word`} autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="go" aria-describedby="r-msg" autoFocus maxLength={n} />
        <button className="btn btn-primary" type="submit" disabled={busy || winning} aria-busy={busy}>{winning ? "Cracked!" : "Guess"}</button>
      </form>
      <div className="kb" aria-hidden="true">{KEYS.map((row) => <div key={row}>{[...row].map((ch) => <span key={ch} className={`kb-k ${letters[ch] ?? ""}`}>{ch}</span>)}</div>)}</div>
      <div className="row-between" id="r-msg" aria-live="polite">
        <p className="micro faint"><span className="wg-t g sm">a</span> right spot <span className="wg-t y sm">b</span> wrong spot <span className="wg-t x sm">c</span> not in the word</p>
        {msg && <p className="msg msg-error"><span className="mark-err" aria-hidden="true">×</span><span>{msg}</span></p>}
      </div>
    </div>
  );
}

/** Block puzzle: the start hash scrambles one board for everyone. Slide tiles into order; your moves are your answer. */
function SlideTrack({ R, me, now, tx }: { R: Race; me: Player; now: number; tx: ReturnType<typeof useTx> }) {
  const n = R.opt, start = useMemo(() => scramble(R.go!.hash, n).board, [R.go, n]);
  const key = `pf:moves:${R.id}:${me.address}`;
  const [moves, setMoves] = useState(() => store.get(key, ""));
  const board = useMemo(() => { let b = start; for (const d of moves) b = slide(b, n, d as Dir) ?? b; return b; }, [start, moves, n]);
  useEffect(() => { store.set(key, moves); }, [moves, key]);
  const done = board.join(",") === solved(n).join(",");
  const answers = done ? [encodeMoves(moves)] : [];
  useEffect(() => { if (done) store.set(`pf:progress:${R.id}:${me.address}`, JSON.stringify(answers)); }, [done]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = useCallback((d: Dir) => { if (slide(board, n, d)) { sfx.slide(); setMoves((m) => m + d); } }, [board, n]);
  useEffect(() => {
    const f = (e: KeyboardEvent) => { const d = ({ ArrowUp: "U", ArrowDown: "D", ArrowLeft: "L", ArrowRight: "R" } as Record<string, Dir>)[e.key]; if (d && !done) { e.preventDefault(); go(d); } };
    addEventListener("keydown", f); return () => removeEventListener("keydown", f);
  }, [go, done]);
  if (done) return <Seal R={R} me={me} answers={answers} tx={tx} lead={`Solved in ${moves.length} moves`} bars={1} />;
  const gap = board.indexOf(0);
  const dirFor = (t: number): Dir | null => (t === gap + n ? "U" : t === gap - n ? "D" : t === gap + 1 && t % n !== 0 ? "L" : t === gap - 1 && gap % n !== 0 ? "R" : null);
  const inPlace = board.filter((v, k) => v && v === k + 1).length;
  return (
    <div className="track-in">
      <p className="small muted">Board {n} × {n} · {moves.length} moves · {inPlace} of {n * n - 1} in place · <span className="num">{fmt(Math.max(0, now - R.startAt!))}</span></p>
      <div className="sb" style={{ ["--n" as any]: n }} role="grid" aria-label={`Sliding board, ${n} by ${n}`}>
        {board.map((v, t) => {
          const d = dirFor(t);
          const pos = { left: `calc(6px + (100% - 12px) * ${(t % n) / n})`, top: `calc(6px + (100% - 12px) * ${Math.floor(t / n) / n})` };
          return v ? <button key={v} type="button" className={`sb-t ${v === t + 1 ? "ok" : ""}`} style={pos} disabled={!d} onClick={() => d && go(d)} aria-label={`Tile ${v}${d ? ", can slide" : ""}`}>{v}</button> : null;
        })}
      </div>
      <div className="row-between"><p className="small muted">Tap a tile next to the gap, or use the arrow keys. Put them in order, 1 to {n * n - 1}, gap last.</p>
        {moves && <button className="btn btn-quiet btn-sm" type="button" onClick={() => setMoves((m) => m.slice(0, -1))}>Undo</button>}</div>
    </div>
  );
}

export default App;
