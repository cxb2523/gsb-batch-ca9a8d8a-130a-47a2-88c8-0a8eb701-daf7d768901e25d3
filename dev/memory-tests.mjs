// Memory-growth guard: run the same heavy churn workload in three waves and assert that heap
// usage does not climb wave over wave (typed arrays are pooled/capped, roofs are recycled).
import { Ledges } from '../src/overlay/engine/roofs.js';
import { Plow } from '../src/overlay/engine/plow.js';
import { Particles, T } from '../src/overlay/engine/particles.js';

const win = (id, x, y, w, h = 300, z = 0) => ({ id, x, y, w, h, z });
const env = { W: 1920, H: 1080, topLimit: 0, radius: 8, maxWindowSnow: 24, maxGroundSnow: 140, platform: 'win32', onSpill: () => {} };

function wave(frames) {
  const L = new Ledges();
  const P = new Particles(14000);
  const active = new Map();
  for (let id = 1; id <= 8; id++) active.set(id, win(id, 100 * id, 80, 500));
  const dt = 1 / 60;
  const penv = { W: 1920, H: 1080, t: 0, wind: 30, ledges: L, cursor: null, cursorOn: false, depositMul: 2 };
  let nextId = 100;
  for (let f = 0; f < frames; f++) {
    penv.t += dt;
    if (f % 5 === 0) for (const w of active.values()) { w.x += Math.sin(f * 0.05 + w.id) * 5; if (f % 80 === 0) w.w = 380 + (f % 5) * 120; }
    if (f % 900 === 0 && active.size) active.delete([...active.keys()][f % active.size]);
    if (f % 1100 === 0) { const id = nextId++; active.set(id, win(id, 200, 100, 420)); }
    L.sync([...active.values()], dt, env);
    for (const r of L.list) { for (let k = 0; k < 2; k++) if (Math.random() < 0.7) r.deposit(Math.random() * r.w, 0.8, 6); }
    for (let k = 0; k < 8; k++) P.flake(T.MID, -60, 1980);
    P.step(dt, penv);
    for (const r of L.list) r.relax(dt, () => {});
    L.ground.relax(dt, () => {});
    if (f % 3000 === 1000) for (const r of L.list) if (r.peak > 3 && !r.plow) new Plow(r, { dir: f % 2 ? 1 : -1, scale: 1, delay: 0, speed: 170 });
    for (const pl of L.list.map((r) => r.plow).filter(Boolean)) pl.update(dt, P, L);
  }
  return { roofs: L.roofs.size, parked: L.parked.size, particles: P.n };
}

if (typeof global.gc !== 'function') {
  console.log('SKIP: run with --expose-gc to measure heap growth');
  process.exit(0);
}
const FRAMES = 20000;
const samples = [];
for (let i = 0; i < 3; i++) {
  global.gc();
  const before = process.memoryUsage().heapUsed;
  const stats = wave(FRAMES);
  global.gc();
  const after = process.memoryUsage().heapUsed;
  samples.push({ before, after, stats });
  console.log(`wave ${i + 1}: heap ${(before / 1048576).toFixed(1)}MB -> ${(after / 1048576).toFixed(1)}MB, ` +
    `roofs=${stats.roofs} parked=${stats.parked} particles=${stats.particles}`);
}
// Heap after each full wave must not grow by more than ~15 % between the first and last wave.
const growth = (samples[2].after - samples[0].after) / samples[0].after;
const ok = growth < 0.15 && samples.every((s) => s.stats.parked <= 48 && s.stats.particles <= 14000);
console.log(ok ? `\nok  heap stable across waves (drift ${(growth * 100).toFixed(1)}%)`
  : `\nFAIL heap drift ${(growth * 100).toFixed(1)}% or a cap was exceeded`);
process.exit(ok ? 0 : 1);
