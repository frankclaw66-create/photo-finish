// Small synthesised sounds (no files): countdown ticks, go, correct, wrong, finish. Off until the player turns them on.
let ctx: AudioContext | null = null;
let on = (() => { try { return localStorage.getItem("pf:sound") === "on"; } catch { return false; } })();
export const soundOn = () => on;
export function setSound(v: boolean) {
  on = v;
  try { localStorage.setItem("pf:sound", v ? "on" : "off"); } catch { /* private mode */ }
  if (v) { ctx ??= new AudioContext(); ctx.resume(); }
}
function tone(freq: number, at: number, dur: number, type: OscillatorType = "sine", gain = 0.08) {
  if (!on) return;
  ctx ??= new AudioContext();
  const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
  o.type = type; o.frequency.setValueAtTime(freq, t);
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + dur + 0.02);
}
export const sfx = {
  tick: () => tone(660, 0, 0.12, "triangle"),
  go: () => { tone(880, 0, 0.18, "triangle", 0.1); tone(1320, 0.05, 0.25, "sine", 0.06); },
  correct: () => { tone(784, 0, 0.1, "triangle"); tone(1175, 0.07, 0.16, "triangle"); },
  wrong: () => tone(196, 0, 0.18, "square", 0.04),
  slide: () => tone(420, 0, 0.05, "triangle", 0.03),
  finish: () => { [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.09, 0.4, "triangle", 0.08)); },
  land: () => tone(330, 0, 0.12, "sine", 0.05),
};
