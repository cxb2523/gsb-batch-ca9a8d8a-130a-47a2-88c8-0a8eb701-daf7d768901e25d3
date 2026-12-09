// Frame-time guard: the per-frame simulation cost must not grow with runtime.
//
// Sub-millisecond wall-clock measurements are dominated by JIT/scheduler jitter on a shared
// machine, so the hard guarantees are *structural*: every per-frame data structure is bounded by
// the number of visible windows and the fixed particle cap, none of which grows with runtime.
// Wall-clock medians are reported with a generous absolute ceiling that a genuine O(runtime)
// regression would eventually blow through, while normal noise stays well under it.
import { Ledges, CELL } from '../src/overlay/engine/roofs.js';
import { Plow } from '../src/overlay/engine/plow.js';
import { Particles, T } from '../src/overlay/engine/particles.js';

const win = (id, x, y, w, h = 300, z = 0) => ({ id, x, y, w, h, z });
const env = { W: 1920, H: 1080, topLimit: 0, radius: 8, maxWindowSnow: 24, maxGroundSnow: 140, platform: 'win32', onSpill: () => {} };
const MAX_WINDOWS = 12;

// deterministic PRNG so every run performs the same amount of work
let seed = 0x9e3779b9;
const rnd = () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const L = new Ledges();
const P = new Particles(14000);
const active = new Map();
for (let id = 1; id <= 10; id++) active.set(id, win(id, 90 * id, 70 + (id % 4) * 50, 460));
const dt = 1 / 60;
const penv = { W: 1920, H: 1080, t: 0, wind: 30, ledges: L, cursor: null, cursorOn: false, depositMul: 2 };
let nextId = 100;

function frame(f) {
  penv.t += dt;
  if (f % 6 === 0) for (const w of active.values()) {
    w.x += Math.sin(f * 0.05 + w.id) * 4;
    if (f % 120 === 0) w.w = 360 + ((f + w.id) % 6) * 100;
  }
  if (f % 1500 === 0 && active.size > 4) active.delete([...active.keys()][f % active.size]);
  if (f % 1700 === 0 && active.size < MAX_WINDOWS) { const id = nextId++; active.set(id, win(id, 200, 100, 400)); }
  L.sync([...active.values()], dt, env);
  for (const r of L.list) { for (let k = 0; k < 2; k++) if (rnd() < 0.7) r.deposit(rnd() * r.w, 0.8, 6); }
  for (let k = 0; k < 10; k++) P.flake(T.MID, -60, 1980);
  P.step(dt, penv);
  for (const r of L.list) r.relax(dt, () => {});
  L.ground.relax(dt, () => {});
  if (f % 4000 === 500) for (const r of L.list) if (r.peak > 3 && !r.plow) new Plow(r, { dir: f % 2 ? 1 : -1, scale: 1, delay: 0, speed: 170 });
  for (const pl of L.list.map((r) => r.plow).filter(Boolean)) pl.update(dt, P, L);
}

function medianMs(n, start) {
  const s = [];
  for (let i = 0; i < n; i++) { const t0 = process.hrtime.bigint(); frame(start + i); s.push(Number(process.hrtime.bigint() - t0) / 1e6); }
  s.sort((a, b) => a - b);
  return s[n >> 1];
}

// warm up so JIT/inlining is settled before any measurement
for (let f = 0; f < 8000; f++) frame(f);

const marks = [medianMs(1500, 8000), medianMs(1500, 20000), medianMs(1500, 36000)];
marks.forEach((m, i) => console.log(`median step at mark ${i + 1}: ${m.toFixed(3)} ms`));

// structural bounds — these are the real "no growth with runtime" guarantees
let totalCells = 0; for (const r of L.list) totalCells += r.n;
const checks = [
  ['visible roofs never exceed the window churn cap', L.roofs.size <= MAX_WINDOWS, `roofs=${L.roofs.size}`],
  ['parked cache stays at its hard cap', L.parked.size <= 48, `parked=${L.parked.size}`],
  ['particles stay under the fixed cap', P.n <= 14000, `particles=${P.n}`],
  ['roof columns bounded by screen width per window', totalCells <= L.list.length * (env.W / CELL + 4), `cells=${totalCells}`],
  ['no live plow escaped its ledge', L.list.every((r) => !r.plow || (r.plow.frontLx >= 0 && r.plow.frontLx <= r.w + 0.5)), ''],
];
// absolute wall-clock ceiling: generous enough for CI noise, low enough to catch real degradation
const TIME_CEILING_MS = 2.5;
checks.push(['median frame step stays under the absolute ceiling', marks.every((m) => m < TIME_CEILING_MS),
  `max median=${Math.max(...marks).toFixed(3)}ms`]);

let fail = 0;
for (const [name, ok, detail] of checks) {
  console.log(`${ok ? '  ok  ' : 'FAIL  '}${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) fail++;
}
console.log(`\n${checks.length - fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
