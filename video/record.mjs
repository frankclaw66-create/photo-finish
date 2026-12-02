// Records the demo video: a real race on testnet, driven in a browser, with captions, a cursor
// and title cards drawn into the page. Long waits for blocks are cut out (a chip says so). Then ffmpeg encodes it.
//   CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node video/record.mjs
// With ELEVENLABS_API_KEY set, every caption and card is also narrated (voice VOICE, default Brian) and mixed in.
// Clips are cached in video/vo/ by their text, so a re-take only pays for lines that changed.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const URL = process.env.URL ?? "https://photo-finish-neon.vercel.app/";
const OUT = new globalThis.URL("./", import.meta.url).pathname;
// Frames are big and disposable, so they live in the system temp folder, never in the project (or a deploy).
const FR = `${(await import("node:os")).tmpdir()}/photo-finish-frames/`;
rmSync(FR, { recursive: true, force: true }); mkdirSync(FR, { recursive: true });

const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ["--force-color-profile=srgb"] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.2, colorScheme: "dark" });
const page = await ctx.newPage();
await page.addInitScript({ content: OVERLAY() });
// A test wallet stands in for the QoreX app (labelled on screen): same signAndBroadcast call, hybrid-signed in Node.
const { submit, walletFromMnemonic } = await import("./.tx.mjs");
const me = walletFromMnemonic(JSON.parse(readFileSync(new globalThis.URL("../.keys/player.json", import.meta.url), "utf8")).mnemonic);
await page.exposeFunction("__sign", async (memo, msgs) => {
  const r = await submit(me, msgs.map((m) => ({ typeUrl: m.typeUrl, value: Uint8Array.from(m.value) })), { memo });
  return { txHash: r.txHash, code: 0 };
});
await page.addInitScript({ content: `window.qorex = { native: { enable: async () => {}, getKey: async () => ({ bech32Address: ${JSON.stringify(me.address)} }),
  signAndBroadcast: (req) => window.__sign(req.memo, req.messages.map((m) => ({ typeUrl: m.typeUrl, value: Array.from(m.value) }))) } };` });
const bank = JSON.parse(readFileSync(new globalThis.URL("../server/bank.json", import.meta.url), "utf8"));

// ---- capture: CDP screencast, frames timed on receipt, paused stretches removed from the timeline
const cdp = await ctx.newCDPSession(page);
const frames = []; let paused = false, offset = 0, pausedAt = 0, n = 0;
const now = () => Date.now() / 1000;
cdp.on("Page.screencastFrame", async (f) => {
  cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  if (paused) return;
  const file = `${FR}${String(n++).padStart(6, "0")}.jpg`;
  writeFileSync(file, Buffer.from(f.data, "base64"));
  frames.push({ file, t: now() - offset });
});
const pause = () => { if (!paused) { paused = true; pausedAt = now(); } };
const resume = () => { if (paused) { offset += now() - pausedAt; paused = false; } };

// ---- helpers
const wait = (ms) => page.waitForTimeout(ms);
const ov = (fn, ...a) => page.evaluate(([fn, a]) => window.__v[fn](...a), [fn, a]);
// ---- narration: one clip per caption, never overlapping; fetching a clip is cut from the timeline
const KEY = process.env.ELEVENLABS_API_KEY, VO = `${OUT}vo/`, voices = [];
let voiceEnd = 0, voiceId = process.env.VOICE_ID ?? null;
mkdirSync(VO, { recursive: true });
const spoken = (t) => t.replace(/ML-KEM-1024/g, "ML-KEM ten twenty-four").replace(/ML-DSA-87/g, "ML-DSA eighty-seven").replace(/SHA-256/g, "SHA two fifty-six")
  .replace(/secp256k1/g, "sec-p two five six k one").replace(/1 uqor/g, "one micro-QOR").replace(/#(\d)/g, "number $1").replace(/ · /g, ", ");
const probe = (f) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).toString());
async function tts(text) {
  const f = `${VO}${createHash("sha1").update(text).digest("hex").slice(0, 16)}.mp3`;
  if (!existsSync(f)) {
    const H = { "xi-api-key": KEY, "content-type": "application/json" };
    if (!voiceId) {
      const want = (process.env.VOICE ?? "Brian").toLowerCase();
      const { voices: vs } = await (await fetch("https://api.elevenlabs.io/v1/voices", { headers: H })).json();
      voiceId = (vs.find((v) => v.name.toLowerCase() === want) ?? vs.find((v) => v.name.toLowerCase().startsWith(want)))?.voice_id;
      if (!voiceId) throw new Error(`no voice ${want} on the ElevenLabs account`);
    }
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`, { method: "POST", headers: H,
      body: JSON.stringify({ text, model_id: "eleven_multilingual_v2", voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0.15, use_speaker_boost: true, speed: 1.05 } }) });
    if (!r.ok) throw new Error(`ElevenLabs ${r.status}: ${await r.text()}`);
    writeFileSync(f, Buffer.from(await r.arrayBuffer()));
  }
  return { f, dur: probe(f) };
}
async function voice(say) {
  if (!KEY || !say) return null;
  const gap = voiceEnd + 0.3 - (now() - offset);
  if (gap > 0) await wait(gap * 1000);
  pause(); const v = await tts(spoken(say)); resume();
  return v;
}
function start(v) { if (!v) return; const at = now() - offset; voices.push({ file: v.f, at }); voiceEnd = at + v.dur; }
/** Let the line being spoken finish, so the picture never moves on ahead of the voice. */
const quiet = async (pad = 0.25) => { const gap = voiceEnd + pad - (now() - offset); if (gap > 0) await wait(gap * 1000); };
const cap = async (kicker, text, hold = 0, say = text) => { const v = text ? await voice(say) : null; await ov("caption", kicker, text); start(v); if (hold) await wait(hold); };
const card = async (html, ms, stay = false, say) => {
  const v = await voice(say); await ov("card", html); start(v);
  await wait(Math.max(ms, v ? (v.dur + 0.9) * 1000 : 0));
  if (!stay) { await ov("card", null); await wait(500); }
};
async function aim(loc, ms = 700) {
  await loc.scrollIntoViewIfNeeded().catch(() => {});
  const b = await loc.boundingBox();
  if (!b) return null;
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await ov("cursor", x, y, ms); await wait(ms + 80);
  return { x, y };
}
async function click(loc, ms) { const p = await aim(loc, ms); await ov("ripple"); if (p) await page.mouse.click(p.x, p.y); else await loc.click(); await wait(250); }
/** Wait for something slow (a block), keeping the first moment and cutting the rest. */
async function compressed(promise, keep = 1200) {
  await wait(keep); await ov("chip", true); await wait(500); pause();
  await promise; await wait(600); resume(); await wait(350); await ov("chip", false);
}
const nextText = () => page.locator(".playbar .next").innerText();
const cueDone = (prev) => page.waitForFunction((prev) => {
  const n = document.querySelector(".playbar .next"), b = [...document.querySelectorAll(".playbar button")].find((x) => x.textContent.includes("Play this cue"));
  return n && n.textContent !== prev && ((b && !b.disabled) || /complete/.test(n.textContent));
}, prev, { timeout: 180000 });
async function playCue(kicker, text, keep) {
  const prev = await nextText();
  await cap(kicker, text);
  await click(page.getByRole("button", { name: "Play this cue" }));
  await compressed(cueDone(prev), keep);
}
const view = (label) => click(page.locator(".viewer .chip").filter({ hasText: new RegExp(`^\\s*${label}`) }).first(), 500);
const pick = (i) => click(page.locator(".qlist .qi").nth(i), 500);

// ---- the film (under 3 minutes: the fest's video limit)
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
await page.goto(URL); await page.waitForSelector("h1"); await wait(600);

await ov("card", "<div></div>"); await wait(700); const startT = now() - offset;
await card(`<div class="logo"></div><h1>Photo Finish</h1><p class="lead">Race your friends. The chain calls the photo finish.</p><p class="meta">A puzzle race on QoreChain · every move ML-DSA-87 signed</p>`, 3200, true, "Photo Finish. A puzzle race, refereed by QoreChain.");
await card(`<p class="k">The idea</p><h2>Multiplayer games trust a server.</h2><ul><li>To start everyone together.</li><li>To keep the clock.</li><li>To say who won.</li></ul><p class="lead s">Photo Finish hands all three to the chain.</p>`, 5000, false, "Multiplayer games trust a server to start everyone together, keep the clock, and say who won. Photo Finish hands all three to the chain.");
await ov("wallet", true);

// host
await cap("Four modes", "Quick puzzles: riddles, scrambled words, math sprints or emoji.", 200);
for (const m of ["Unscramble", "Math sprint", "Emoji"]) { await click(page.getByRole("radio", { name: m, exact: true }), 380); await wait(450); }
await cap("Games", "Or a real game: word guess with four, five or six letters, or a sliding block puzzle.", 200);
await click(page.getByRole("radio", { name: "Games", exact: true }), 380); await wait(500);
for (const m of ["6 letters", "4 letters"]) { await click(page.getByRole("radio", { name: m, exact: true }), 350); await wait(400); }
await click(page.getByRole("radio", { name: "Block puzzle", exact: true }), 380); await wait(500);
await click(page.getByRole("radio", { name: "4 × 4", exact: true }), 350); await wait(600);
await click(page.getByRole("radio", { name: "Quick puzzles", exact: true }), 380); await wait(300);
await cap("Host a race", "Pick a name and host a race. Every move is a hybrid-signed transaction.", 300);
await click(page.getByLabel("Your name"), 600); await page.keyboard.type("ada", { delay: 110 });
await click(page.getByRole("button", { name: "Host a race" }).first());
await compressed(page.waitForURL(/#\/r\/[0-9a-f]{8}/, { timeout: 120000 }).then(() => page.getByText("You're the host").waitFor({ timeout: 60000 })), 1200);
const id = page.url().split("/r/")[1];
await aim(page.locator(".strip").first(), 700);
await cap("The lobby", "The race is a mailbox on chain. Share the link, and each player joins with one transaction.", 600);
await cap("Add bots", "Racing alone? Add two bots. Their moves are hybrid-signed too.");
await click(page.getByRole("button", { name: "Add two bots" }));
await compressed(page.waitForFunction(() => document.querySelectorAll(".lane").length >= 3, null, { timeout: 180000 }), 1200);

// start
await cap("The start", "The start transaction's hash picks five riddles nobody has seen, not even the host.");
await click(page.getByRole("button", { name: "Start the race" }).first()); await wait(700); await click(page.getByRole("dialog").getByRole("button", { name: "Start the race" }), 450);
await compressed(page.locator(".count-n").waitFor({ timeout: 90000 }), 900);
await cap("Same block, every screen", "Every screen counts down from the start block.");
await page.locator(".puzzle").waitFor({ timeout: 60000 });

// race
for (let k = 0; k < 5; k++) {
  const text = await page.locator(".puzzle").innerText();
  const item = bank.riddles.find((x) => x.text === text);
  const input = page.getByLabel("Your answer");
  if (k === 0) {
    await wait(1400); await click(input, 500); await page.keyboard.type("password", { delay: 80 }); await page.keyboard.press("Enter");
    await cap("Racing", "Each answer is checked in the browser. Nothing is sent mid-race.", 500);
  } else await wait(1100);
  if (k === 2) { await click(page.getByRole("button", { name: "Show a hint" }), 450); await wait(1200); }
  await input.click(); await page.keyboard.type(item.answers[0], { delay: 85 }); await page.keyboard.press("Enter"); await wait(450);
}
await cap("The finish", "Solve all five, and one transaction seals your finish: a hash of your answers and your address. Nobody can read it, or copy it.");
await compressed(page.locator(".place").waitFor({ timeout: 120000 }), 1200);
await aim(page.locator(".strip").first(), 700);
await cap("Photo finish", "The board reads the chain. Places are block order, not anyone's clock.", 600);

// the bots come in
await compressed(page.waitForFunction(() => document.querySelectorAll(".lane.is-fin").length >= 2, null, { timeout: 240000 }), 600);
await cap("Live", "A bot crosses the line, and every screen sees it a block later.", 1200);
await compressed(page.getByRole("button", { name: /Show my answers/ }).waitFor({ timeout: 300000 }), 600);

// results
await cap("Results", "The race is over, so answers can open. Every screen checks them against the sealed finishes.");
await click(page.getByRole("button", { name: /Show my answers/ }));
await compressed(page.waitForFunction(() => document.querySelectorAll(".lane-t2 .mark-ok").length >= 3, null, { timeout: 240000 }), 900);
await aim(page.locator(".strip").first(), 700);
await cap("Every place checks", "Three finishers, three sealed finishes, every answer checked, every move ML-DSA-87 signed.", 1800);
await ov("caption", null); await quiet();
await ov("wallet", false);

await card(`<p class="k">On QoreChain</p><table><tr><td>Scaffold</td><td>create-qorechain-dapp</td></tr><tr><td>Every move</td><td>QoreX · secp256k1 + ML-DSA-87 hybrid</td></tr><tr><td>Puzzles</td><td>picked by the start block's hash</td></tr><tr><td>Finishes</td><td>sealed SHA-256 commitments, block order</td></tr></table>`, 3500, true, "Scaffolded with create-qorechain-dapp, every move hybrid-signed, and refereed by QoreChain.");
await card(`<div class="logo"></div><h1>Photo Finish</h1><p class="lead">Race your friends. The chain calls the photo finish.</p><p class="meta">photo-finish-neon.vercel.app · open it in QoreX</p>`, 3200, true, "Photo Finish. Host a race at photo finish neon dot vercel dot app.");

{ const left = voiceEnd + 0.8 - (now() - offset); if (left > 0) await wait(left * 1000); }
const stopT = now() - offset;
await cdp.send("Page.stopScreencast");
await wait(300);
console.log(`race ${URL}#/r/${id}, ${frames.length} frames`);
await browser.close();

// ---- encode
while (frames.length > 1 && frames[1].t <= startT) frames.shift();
frames[0].t = startT;
const end = stopT;
const list = frames.map((f, i) => `file '${f.file}'\nduration ${((frames[i + 1]?.t ?? end) - f.t).toFixed(4)}`).join("\n") + `\nfile '${frames.at(-1).file}'\n`;
writeFileSync(`${OUT}frames.txt`, "ffconcat version 1.0\n" + list);
const total = end - startT;
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", `${OUT}frames.txt`,
  "-vf", `scale=1920:1080:flags=lanczos,fps=30,fade=t=in:st=0:d=0.6,fade=t=out:st=${(total - 0.8).toFixed(2)}:d=0.8,format=yuv420p`,
  "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-movflags", "+faststart", `${OUT}photo-finish-demo.mp4`], { stdio: "inherit" });
writeFileSync(`${OUT}voices.json`, JSON.stringify(voices.map((v) => ({ file: v.file, at: +(v.at - startT).toFixed(3) })), null, 1));
if (voices.length) {
  const silent = `${OUT}silent.mp4`;
  execFileSync("mv", [`${OUT}photo-finish-demo.mp4`, silent]);
  const ins = voices.flatMap((v) => ["-i", v.file]);
  const f = voices.map((v, i) => `[${i + 1}:a]adelay=${Math.max(0, Math.round((v.at - startT) * 1000))}:all=1[a${i}]`).join(";")
    + `;${voices.map((_, i) => `[a${i}]`).join("")}amix=inputs=${voices.length}:normalize=0:duration=longest,loudnorm=I=-16:TP=-1.5,apad[aout]`;
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", silent, ...ins, "-filter_complex", f, "-map", "0:v", "-map", "[aout]",
    "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-t", total.toFixed(2), "-movflags", "+faststart", `${OUT}photo-finish-demo.mp4`], { stdio: "inherit" });
  rmSync(silent);
}
console.log(`wrote ${OUT}photo-finish-demo.mp4 (${total.toFixed(1)} s, ${voices.length} voice lines)`);

// ---- the overlay: captions, cursor, title cards, the "sped up" chip
function OVERLAY() {
  return `(() => {
  const css = \`
  body .toast-dock{display:none!important}
  #__v{position:fixed;inset:0;pointer-events:none;z-index:2147483647;font-family:Geist,ui-sans-serif,system-ui,sans-serif;color:#EDEDEF}
  #__v .cap{position:absolute;left:50%;bottom:28px;transform:translate(-50%,16px);max-width:980px;width:max-content;padding:14px 22px 16px;border-radius:14px;
    background:rgba(17,17,20,.86);backdrop-filter:blur(14px) saturate(1.2);border:1px solid rgba(255,255,255,.09);box-shadow:0 18px 50px rgba(0,0,0,.5);
    opacity:0;transition:opacity .35s ease,transform .45s cubic-bezier(.2,.8,.2,1)}
  #__v .cap.on{opacity:1;transform:translate(-50%,0)}
  #__v .cap b{display:block;font:500 12px/1 'Geist Mono',ui-monospace,monospace;letter-spacing:.08em;text-transform:uppercase;color:#d4ff3a;margin-bottom:8px}
  #__v .cap span{font-size:21px;line-height:1.4;letter-spacing:-.005em}
  #__v .cur{position:absolute;left:0;top:0;width:22px;height:22px;transform:translate(800px,450px);transition-property:transform;transition-timing-function:cubic-bezier(.45,.05,.2,1);opacity:0}
  #__v .cur.on{opacity:1}
  #__v .cur svg{filter:drop-shadow(0 2px 6px rgba(0,0,0,.6))}
  #__v .cur.press svg{transform:scale(.85);transition:transform .2s}
  #__v .rip{position:absolute;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;border:2px solid #EDEDEF;animation:rip .55s ease-out forwards}
  @keyframes rip{from{transform:scale(.3);opacity:.9}to{transform:scale(1.4);opacity:0}}
  #__v .chip{position:absolute;right:24px;top:72px;padding:8px 14px;border-radius:999px;background:rgba(23,23,27,.92);border:1px solid rgba(255,255,255,.1);
    font:500 13px/1 'Geist Mono',ui-monospace,monospace;color:#A1A1AA;opacity:0;transition:opacity .3s}
  #__v .chip.on{opacity:1}
  #__v .wal{position:absolute;left:24px;bottom:24px;padding:7px 12px;border-radius:999px;background:rgba(23,23,27,.92);border:1px solid rgba(255,255,255,.1);font:500 12px/1 'Geist Mono',ui-monospace,monospace;color:#A1A1AA;opacity:0;transition:opacity .3s}
  #__v .wal.on{opacity:1}
  #__v .chip i{display:inline-block;width:7px;height:7px;border-radius:50%;background:#7AB4FF;margin-right:8px;animation:pulse 1s infinite}
  @keyframes pulse{50%{opacity:.25}}
  #__v .card{position:absolute;inset:0;display:grid;place-items:center;background:radial-gradient(1200px 600px at 50% 40%,#17171B,#0B0B0D 70%);opacity:0;transition:opacity .5s}
  #__v .card.on{opacity:1}
  #__v .card .in{max-width:1000px;text-align:left}
  #__v .card .in>*{opacity:0;transform:translateY(14px);filter:blur(6px);animation:rise .8s cubic-bezier(.2,.8,.2,1) forwards}
  #__v .card .in>*:nth-child(2){animation-delay:.15s}#__v .card .in>*:nth-child(3){animation-delay:.35s}#__v .card .in>*:nth-child(4){animation-delay:.6s}#__v .card .in>*:nth-child(5){animation-delay:.9s}
  @keyframes rise{to{opacity:1;transform:none;filter:none}}
  #__v .card h1{font-size:96px;font-weight:600;letter-spacing:-.04em;margin:18px 0 8px}
  #__v .card h2{font-size:56px;font-weight:600;letter-spacing:-.03em;line-height:1.08;margin:12px 0 26px}
  #__v .card .lead{font-size:32px;color:#EDEDEF;margin:0 0 22px;line-height:1.35}
  #__v .card .lead.s{font-size:26px;color:#A1A1AA}
  #__v .card .meta,#__v .card .k{font:500 16px/1.4 'Geist Mono',ui-monospace,monospace;color:#8B8B94;letter-spacing:.04em}
  #__v .card .k{color:#d4ff3a;text-transform:uppercase;letter-spacing:.1em;margin:0}
  #__v .card ul{list-style:none;padding:0;margin:0 0 30px;font-size:28px;line-height:1.7;color:#A1A1AA}
  #__v .card ul li::before{content:"—  ";color:#FF8A8A}
  #__v .card table{border-collapse:collapse;font-size:26px;margin-top:22px}
  #__v .card td{padding:16px 36px 16px 0;border-bottom:1px solid #28282E}
  #__v .card td:first-child{color:#8B8B94}
  #__v .card td:last-child{font-family:'Geist Mono',ui-monospace,monospace;font-size:22px}
  #__v .card .logo{width:72px;height:72px;border-radius:50%;border:3px solid #EDEDEF;border-radius:10px!important;background:conic-gradient(#EDEDEF 25%,transparent 0 50%,#EDEDEF 0 75%,transparent 0) 0 0/24px 24px;
    animation:spin 1.4s cubic-bezier(.2,.8,.2,1) forwards!important;filter:none!important}
  @keyframes spin{from{opacity:0;transform:rotate(-180deg) scale(.6)}to{opacity:1;transform:none}}
  \`;
  const boot = () => {
    if (document.getElementById("__v")) return;
    const s = document.createElement("style"); s.textContent = css; document.head.appendChild(s);
    const r = document.createElement("div"); r.id = "__v";
    r.innerHTML = '<div class="card"></div><div class="cap"><b></b><span></span></div><div class="chip"><i></i>Waiting for testnet blocks · cut for time</div><div class="wal">Signing with a test wallet in place of the QoreX app</div><div class="cur"><svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l16 9.5-7 1.6-3.6 6.9z" fill="#EDEDEF" stroke="#0B0B0D" stroke-width="1.4" stroke-linejoin="round"/></svg></div>';
    document.body.appendChild(r);
  };
  let cx = 800, cy = 450;
  const $ = (q) => (boot(), document.querySelector("#__v " + q));
  window.__v = {
    caption(k, t) {
      const c = $(".cap");
      if (!t) { c.classList.remove("on"); return; }
      const swap = () => { c.querySelector("b").textContent = k; c.querySelector("span").textContent = t; c.classList.add("on"); };
      if (c.classList.contains("on")) { c.classList.remove("on"); setTimeout(swap, 300); } else swap();
    },
    cursor(x, y, ms) { const c = $(".cur"); c.classList.add("on"); c.style.transitionDuration = ms + "ms"; c.style.transform = "translate(" + (x - 4) + "px," + (y - 2) + "px)"; cx = x; cy = y; },
    ripple() { const d = document.createElement("div"); d.className = "rip"; d.style.left = cx + "px"; d.style.top = cy + "px"; $("").appendChild(d); setTimeout(() => d.remove(), 700); },
    press(on) { $(".cur").classList.toggle("press", on); },
    chip(on) { $(".chip").classList.toggle("on", on); },
    wallet(on) { $(".wal").classList.toggle("on", on); },
    card(html) {
      const c = $(".card");
      if (!html) { c.classList.remove("on"); return; }
      const put = () => { c.innerHTML = '<div class="in">' + html + '</div>'; c.classList.add("on"); };
      if (c.classList.contains("on")) { c.querySelector(".in").style.transition = "opacity .35s"; c.querySelector(".in").style.opacity = 0; setTimeout(put, 380); } else put();
    },
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();`;
}
