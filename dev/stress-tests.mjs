// Integration-style stress tests: simulate the full overlay loop on two independent display
// overlays, with window drag/resize/close churn, monitor unplug, repeated plows and blizzards.
import { Ledges, CELL } from '../src/overlay/engine/roofs.js';
import { Plow } from '../src/overlay/engine/plow.js';
import { Particles, T } from '../src/overlay/engine/particles.js';

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
};
const win = (id, x, y, w, h = 300, z = 0) => ({ id, x, y, w, h, z });
const makeEnv = (W, H, platform = 'win32') => ({
  W, H, topLimit: 0, radius: 8, maxWindowSnow: 24, maxGroundSnow: 140, platform, onSpill: () => {},
});

console.log('A. two displays: a window dragged off one screen must not leave snow on it');
{
  const L1 = new Ledges(), L2 = new Ledges();
  const e1 = makeEnv(1920, 1080), e2 = makeEnv(1920, 1080);
  // window 5 starts on display 1, accumulates snow
  L1.sync([win(5, 400, 200, 700)], 1 / 60, e1);
  const r = L1.roofs.get(5);
  r.maxH = 24;
  for (let k = 0; k < 900; k++) r.deposit(Math.random() * r.w, 1.5, 10);
  r.relax(0, () => {});
  check('snow on display 1 roof', r.peak > 2, `peak=${r.peak}`);

  // user drags it fully onto display 2 (preload filter excludes it from display 1's list)
  L2.sync([win(5, 200, 200, 700)], 1 / 60, e2);
  L1.sync([], 1 / 60, e1);
  check('display 1 dropped the roof', L1.roofs.size === 0 && L1.list.length === 0);
  check('display 1 holds no parked snow (win32 recycle)', L1.parked.size === 0);
  check('display 2 has its own fresh roof', L2.roofs.has(5) && (L2.roofs.get(5).peak || 0) < 0.01);

  // a different window reusing native id 5 later on display 1 must be clean
  L1.sync([win(5, 10, 10, 500)], 1 / 60, e1);
  check('reused id on display 1 is snow-free', (L1.roofs.get(5).peak || 0) < 0.01);
}

console.log('B. monitor unplug: overlay destroyed mid-plow, nothing lingers / throws');
{
  const L = new Ledges();
  const P = new Particles(2000);
  const e = makeEnv(1600, 900);
  L.sync([win(1, 0, 100, 800), win(2, 850, 100, 600)], 1 / 60, e);
  for (const id of [1, 2]) {
    const r = L.roofs.get(id);
    for (let k = 0; k < 400; k++) r.deposit(Math.random() * r.w, 1.5, 10);
    r.relax(0, () => {});
  }
  const plows = [new Plow(L.roofs.get(1), { dir: 1, scale: 1, delay: 0, speed: 150 }),
    new Plow(L.roofs.get(2), { dir: -1, scale: 1, delay: 0.1, speed: 150 })];
  for (let k = 0; k < 20; k++) for (const p of plows) p.update(1 / 60, P, L);
  // unplug → windows vanish, roofs recycled, plows aborted
  let threw = false;
  try {
    L.sync([], 1 / 60, e);
    for (const p of plows) for (let k = 0; k < 120 && !p.done; k++) p.update(1 / 60, P, L);
  } catch (err) { threw = true; console.log(err); }
  check('no exception during unplug teardown', !threw);
  check('both plows finished/aborted', plows.every((p) => p.done));
  check('all roofs recycled', L.roofs.size === 0 && L.parked.size === 0);
}

console.log('C. long-run stress: 30 simulated minutes of churn every frame');
{
  const L = new Ledges();
  const P = new Particles(14000);
  const e = makeEnv(1920, 1080);
  let nextId = 100;
  const active = new Map();
  for (let id = 1; id <= 6; id++) {
    const w = win(id, 100 * id, 80 + 40 * (id % 3), 500, 320, id);
    active.set(id, w);
  }
  const dt = 1 / 60;
  let maxParticles = 0, maxRoofCells = 0, maxParked = 0;
  const fakeEnv = { W: 1920, H: 1080, t: 0, wind: 30, ledges: L, cursor: null, cursorOn: false, depositMul: 2 };
  for (let frame = 0; frame < 60 * 1800; frame++) {
    fakeEnv.t += dt;
    // churn: move, resize, occasionally close/reopen, occasionally spawn a plow
    if (frame % 7 === 0) {
      for (const w of active.values()) {
        w.x += Math.sin(frame * 0.05 + w.id) * 6;
        w.y += Math.cos(frame * 0.04 + w.id) * 3;
        if (frame % 91 === 0 && w.id % 2 === 0) w.w = 380 + (frame % 5) * 120;
      }
    }
    if (frame % 1373 === 0 && active.size) {
      const id = [...active.keys()][frame % active.size];
      active.delete(id);
    }
    if (frame % 1999 === 0) { const id = nextId++; active.set(id, win(id, 200, 100, 400 + (id % 3) * 150)); }
    L.sync([...active.values()], dt, e);

    // snowfall: deposit directly like landing flakes
    for (const r of L.list) {
      for (let k = 0; k < 2; k++) if (Math.random() < 0.7) r.deposit(Math.random() * r.w, 0.8, 6);
      maxRoofCells = Math.max(maxRoofCells, r.n);
    }
    for (let k = 0; k < 6; k++) P.flake(T.MID, -60, 1980);
    P.step(dt, fakeEnv);
    for (const r of L.list) r.relax(dt, () => {});
    L.ground.relax(dt, () => {});

    if (frame % 3600 === 1200) {
      // periodic plow on whatever has snow
      for (const r of L.list) {
        if (r.peak > 3 && !r.plow) new Plow(r, { dir: frame % 2 ? 1 : -1, scale: 1, delay: 0, speed: 160 });
      }
    }
    for (const pl of [...L.list.map((r) => r.plow).filter(Boolean)]) pl.update(dt, P, L);
    maxParticles = Math.max(maxParticles, P.n);
    maxParked = Math.max(maxParked, L.parked.size);
  }
  check('particle count never exceeds the fixed cap', P.n <= 14000 && maxParticles <= 14000,
    `n=${P.n}, peak=${maxParticles}`);
  check('parked cache stays at hard cap', maxParked <= 48, `maxParked=${maxParked}`);
  check('roof cell count stays bounded (screen-width sized)', maxRoofCells < 1920 / CELL + 4,
    `maxCells=${maxRoofCells}`);
  // every plow still alive at the end must be on a valid, placed roof and within bounds
  let inBounds = true;
  for (const r of L.list) {
    if (!r.plow) continue;
    const p = r.plow;
    if (p.frontLx < -0.5 || p.frontLx > r.w + 0.5 || p.rearLx < -0.5 || p.rearLx > r.w + 0.5) inBounds = false;
  }
  check('all live plows are within their ledge bounds', inBounds);
  check('active roof count matches visible windows', L.roofs.size === active.size);
  console.log(`    [stats] particles=${P.n} (peak ${maxParticles}), roofs=${L.roofs.size}, parked=${L.parked.size}`);
}

console.log('D. plow then new snow then re-plow: each run ends at zero');
{
  const L = new Ledges();
  const P = new Particles(3000);
  const e = makeEnv(1400, 800);
  L.sync([win(1, 0, 100, 900)], 1 / 60, e);
  const r = L.roofs.get(1);
  for (let cycle = 0; cycle < 4; cycle++) {
    for (let k = 0; k < 500; k++) r.deposit(Math.random() * r.w, 1.2, 10);
    r.relax(0, () => {});
    const p = new Plow(r, { dir: cycle % 2 ? -1 : 1, scale: 1, delay: 0, speed: 200 });
    for (let k = 0; k < 1500 && !p.done; k++) p.update(1 / 60, P, L);
    let mx = 0; for (let i = 0; i < r.n; i++) mx = Math.max(mx, r.h[i]);
    check(`cycle ${cycle}: ledge zero after plow`, mx < 0.02, `mx=${mx}`);
    check(`cycle ${cycle}: plow released its roof ref`, r.plow === null);
  }
}

console.log('E. macOS parking semantics: hidden then returned window keeps its snow');
{
  const L = new Ledges();
  const e = makeEnv(1400, 800, 'darwin');
  L.sync([win(1, 0, 100, 700)], 1 / 60, e);
  const r = L.roofs.get(1);
  for (let k = 0; k < 300; k++) r.deposit(Math.random() * r.w, 1.2, 10);
  r.relax(0, () => {});
  const mass = r.mass;
  L.sync([], 1 / 60, e); // switch Space / minimize
  check('darwin: roof parked, not destroyed', L.parked.size === 1 && L.roofs.size === 0);
  L.sync([win(1, 0, 100, 700)], 1 / 60, e);
  const r2 = L.roofs.get(1);
  check('darwin: returned window reuses the same roof with its snow', r2 === r && Math.abs(r2.mass - mass) < 1e-4);
  check('darwin: parked entry removed on return', L.parked.size === 0);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
