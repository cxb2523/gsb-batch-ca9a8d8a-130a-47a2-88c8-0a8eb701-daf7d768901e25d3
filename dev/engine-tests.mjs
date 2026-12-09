// Headless engine tests for window/screen tracking, recycling and plow robustness.
// Run: node dev/engine-tests.mjs
import { Ledges, Roof, CELL } from '../src/overlay/engine/roofs.js';
import { Plow } from '../src/overlay/engine/plow.js';

// Minimal particle stub: records emitted clump mass instead of drawing.
class FakeP {
  constructor() { this.clumpMass = 0; this.clumpCount = 0; this.n = 0; }
  clump(x, y, vx, vy, mass) { this.clumpMass += mass; this.clumpCount++; }
  powder() {} smoke() {} spark() {}
}

let pass = 0, fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function approx(a, b, eps = 1e-6) { return Math.abs(a - b) <= eps; }

const env = (W = 1600, H = 900, extra = {}) => ({
  W, H, topLimit: 0, radius: 8, maxWindowSnow: 24, maxGroundSnow: 120,
  platform: 'win32', onSpill: () => {}, ...extra,
});
const win = (id, x, y, w, h = 300, z = 0) => ({ id, x, y, w, h, z });
function buildSnow(ledges, id, amount = 400) {
  const r = ledges.roofs.get(id);
  for (let k = 0; k < amount; k++) r.deposit(Math.random() * r.w, 2, 10);
  r.relax(0, () => {});
  return r;
}

console.log('1. window tracking & recycling');
{
  const L = new Ledges();
  L.sync([win(1, 100, 100, 500)], 1 / 60, env());
  buildSnow(L, 1);
  const r = L.roofs.get(1);
  check('roof created with snow', r && r.mass > 0, `mass=${r?.mass}`);

  // move: roof follows, keeps identity and snow
  L.sync([win(1, 250, 140, 500)], 1 / 60, env());
  check('roof follows moved window', L.roofs.get(1) === r && r.x === 250 && r.y === 140);
  check('snow survived the move', approx(r.mass, r.mass) && r.peak > 1);

  // close: must be removed from active roofs and recycled (no lingering snow on screen)
  L.sync([], 1 / 60, env());
  check('closed window leaves no active roof', L.roofs.size === 0 && L.list.length === 0);
  check('closed window snow is not rendered', L.list.every((q) => q.id !== 1));

  // HWND id reuse: a brand new window reusing id 1 must start empty
  L.sync([win(1, 300, 300, 400)], 1 / 60, env());
  const r2 = L.roofs.get(1);
  check('reused window id starts snow-free', (r2.peak || 0) < 0.01 && (r2.mass || 0) < 0.01,
    `peak=${r2.peak}, mass=${r2.mass}`);
}

console.log('2. resize while a plow is running');
{
  const L = new Ledges();
  const P = new FakeP();
  L.sync([win(7, 50, 100, 700)], 1 / 60, env());
  const r = buildSnow(L, 7, 800);
  const plow = new Plow(r, { dir: 1, scale: 1, delay: 0, speed: 160 });
  // run until actively driving
  for (let k = 0; k < 60; k++) plow.update(1 / 60, P, L);
  check('plow reached drive state', plow.state === 'drive', plow.state);
  const frontBefore = plow.frontLx;

  // shrink the window under the plow, then keep driving
  L.sync([win(7, 50, 100, 420)], 1 / 60, env());
  let sane = true;
  for (let k = 0; k < 600 && !plow.done; k++) {
    plow.update(1 / 60, P, L);
    if (plow.frontLx < 0 || plow.frontLx > r.w + 1 || plow.rearLx < -1 || plow.rearLx > r.w + 1) sane = false;
  }
  check('plow blade always stays on the resized ledge', sane,
    `front=${plow.frontLx}, rear=${plow.rearLx}, w=${r.w}`);
  check('plow finishes', plow.done, plow.state);
  let leftover = 0;
  for (let i = 0; i < r.n; i++) leftover = Math.max(leftover, r.h[i]);
  check('ledge snow is zero after plow', leftover < 0.02, `max h=${leftover}`);

  // widen mid-drive on a fresh run
  L.sync([win(7, 50, 100, 700)], 1 / 60, env());
  buildSnow(L, 7, 800);
  const plow2 = new Plow(r, { dir: 1, scale: 1, delay: 0, speed: 160 });
  for (let k = 0; k < 40; k++) plow2.update(1 / 60, P, L);
  L.sync([win(7, 50, 100, 900)], 1 / 60, env());
  for (let k = 0; k < 900 && !plow2.done; k++) plow2.update(1 / 60, P, L);
  check('plow after widening still finishes', plow2.done, plow2.state);
  leftover = 0;
  for (let i = 0; i < r.n; i++) leftover = Math.max(leftover, r.h[i]);
  check('widened ledge fully cleared (no snow left at new section)', leftover < 0.02, `max h=${leftover}`);
}

console.log('3. window moves while plowing: interaction stays attached');
{
  const L = new Ledges();
  const P = new FakeP();
  L.sync([win(9, 0, 100, 600)], 1 / 60, env());
  const r = buildSnow(L, 9, 700);
  const plow = new Plow(r, { dir: -1, scale: 1, delay: 0, speed: 150 });
  for (let k = 0; k < 30; k++) plow.update(1 / 60, P, L);
  // drag the window around every few frames
  for (let k = 0; k < 900 && !plow.done; k++) {
    if (k % 5 === 0) L.sync([win(9, 40 + (k % 7) * 30, 80 + (k % 5) * 25, 600)], 1 / 60, env());
    plow.update(1 / 60, P, L);
  }
  check('plow completes despite continuous dragging', plow.done, plow.state);
  let leftover = 0;
  for (let i = 0; i < r.n; i++) leftover = Math.max(leftover, r.h[i]);
  check('dragged ledge fully cleared', leftover < 0.02, `max h=${leftover}`);
}

console.log('4. window closed mid-plow');
{
  const L = new Ledges();
  const P = new FakeP();
  L.sync([win(11, 0, 100, 600)], 1 / 60, env());
  const r = buildSnow(L, 11, 700);
  const plow = new Plow(r, { dir: 1, scale: 1, delay: 0, speed: 150 });
  for (let k = 0; k < 30; k++) plow.update(1 / 60, P, L);
  L.sync([], 1 / 60, env());
  check('plow aborted when its window vanished', plow.abort === true);
  for (let k = 0; k < 120 && !plow.done; k++) plow.update(1 / 60, P, L);
  check('aborted plow terminates', plow.done);
}

console.log('5. parked roofs do not leak across identities and stay bounded');
{
  const L = new Ledges();
  for (let id = 1; id <= 200; id++) {
    L.sync([win(id, 10, 10, 400)], 1 / 60, env());
    buildSnow(L, id, 60);
    L.sync([], 1 / 60, env()); // close each one
  }
  check('parked roof cache is bounded', L.parked.size <= 72, `parked=${L.parked.size}`);
  check('no active roofs after all closed', L.roofs.size === 0 && L.list.length === 0);
}

console.log('6. repeated geometry churn: mass conservation & no growth');
{
  const L = new Ledges();
  const P = new FakeP();
  L.sync([win(3, 0, 100, 500)], 1 / 60, env());
  const r = buildSnow(L, 3, 500);
  const mass0 = r.mass;
  for (let k = 0; k < 2000; k++) {
    const w = 300 + (k % 9) * 60;
    L.sync([win(3, (k % 11) * 23, 100 + (k % 7) * 17, w)], 1 / 60, env());
    r.relax(1 / 60, () => {});
  }
  // repeated same-size resizes must not allocate new arrays each time
  check('snow mass stays bounded after churn (no creation)', r.mass <= mass0 + 1,
    `mass0=${mass0.toFixed(1)}, mass=${r.mass.toFixed(1)}`);
}

console.log('7. full plow always zeroes a ledge (manual/scheduled/post-blizzard path)');
{
  const L = new Ledges();
  const P = new FakeP();
  for (const dir of [-1, 1]) {
    L.sync([win(21, 0, 100, 560)], 1 / 60, env());
    const r = buildSnow(L, 21, 1200);
    const before = r.mass;
    const plow = new Plow(r, { dir, scale: 1.1, delay: 0, speed: 140 });
    for (let k = 0; k < 1200 && !plow.done; k++) plow.update(1 / 60, P, L);
    let mx = 0; for (let i = 0; i < r.n; i++) mx = Math.max(mx, r.h[i]);
    check(`dir=${dir}: cleared, snow exited as clumps`, plow.done && mx < 0.02 && P.clumpMass > before * 0.5,
      `mx=${mx}, clumpMass=${P.clumpMass.toFixed(0)}, before=${before.toFixed(0)}`);
    L.sync([], 1 / 60, env());
  }
}

console.log('8. extreme shrink while plowing (window narrower than the truck)');
{
  const L = new Ledges();
  const P = new FakeP();
  L.sync([win(31, 0, 100, 800)], 1 / 60, env());
  const r = buildSnow(L, 31, 800);
  const plow = new Plow(r, { dir: 1, scale: 1.3, delay: 0, speed: 160 });
  for (let k = 0; k < 45; k++) plow.update(1 / 60, P, L);
  // shrink to a sliver, narrower than the truck length (~78 DIP at scale 1.3)
  let threw = false;
  try {
    L.sync([win(31, 0, 100, 60)], 1 / 60, env());
    for (let k = 0; k < 600 && !plow.done; k++) plow.update(1 / 60, P, L);
  } catch (e) { threw = true; }
  check('no out-of-array access on a sliver ledge', !threw);
  check('blade stays inside the sliver (rear may visually overhang)',
    plow.frontLx >= 0 && plow.frontLx <= r.w + 1e-6,
    `front=${plow.frontLx}, rear=${plow.rearLx}, w=${r.w}`);
  check('sliver plow still terminates cleanly', plow.done, plow.state);
}

console.log('9. resize while the plow is still waiting/entering');
{
  const L = new Ledges();
  const P = new FakeP();
  L.sync([win(41, 0, 100, 700)], 1 / 60, env());
  buildSnow(L, 41, 600);
  const r = L.roofs.get(41);
  const plow = new Plow(r, { dir: -1, scale: 1, delay: 2, speed: 150 });
  plow.update(1 / 60, P, L); // still in 'wait'
  L.sync([win(41, 0, 100, 900)], 1 / 60, env()); // widen before it starts
  check('reanchor during wait keeps it on the new wider ledge',
    plow.roofW === 900 && plow.frontLx <= 900 && plow.frontLx > 700,
    `roofW=${plow.roofW}, front=${plow.frontLx}`);
  for (let k = 0; k < 1500 && !plow.done; k++) plow.update(1 / 60, P, L);
  let mx = 0; for (let i = 0; i < r.n; i++) mx = Math.max(mx, r.h[i]);
  check('pre-start resize still ends with zero snow', plow.done && mx < 0.02, `mx=${mx}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
