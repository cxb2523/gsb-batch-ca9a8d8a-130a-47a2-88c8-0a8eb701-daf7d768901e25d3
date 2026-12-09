/* Weather/state consistency check: pause continuity, teleport alignment,
 * tier-cycle stability, determinism and memory growth.
 *
 * Drives the live page through the operations the contract cares about and
 * reads the weather clock (`_atmo._diag.wind`), the grain phase
 * (`_post._diag.grain`) and `info()` back after each one. Run:
 *
 *   node tools/_wxcheck.mjs
 *
 * SwiftShader frames are tens of seconds; the whole script is a handful of
 * renders and about fifteen loop frames, so expect it to take minutes. */
import { run } from './harness.mjs';

let failures = 0;
function check(name, ok, detail) {
  if (!ok) failures++;
  console.log(`${ok ? '✓' : '✗'} ${name}${detail !== undefined ? '  — ' + detail : ''}`);
}

await run({ width: 480, height: 270, waitReady: false }, async ({ page }) => {
  /* The harness's own ready-wait is 120 s, which a cold boot on a busy box can
     exceed — every texel is written in JS before __game exists. Wait here
     instead, where the timeout is ours to choose. */
  await page.waitForFunction(() => !!window.__game, null, { timeout: 15 * 60 * 1000 });
  await page.evaluate(() => window.__game.begin());
  const state = () => page.evaluate(() => {
    const g = window.__game;
    return {
      clock: g._atmo._diag.wind.clock,
      frozen: g._atmo._diag.wind.frozen,
      grain: g._post._diag.grain.phase,
      grainFrozen: g._post._diag.grain.frozen,
      cap: g._atmo._diag.capWindow,
    };
  });
  const info = () => page.evaluate(() => window.__game.info());
  const stats = () => page.evaluate(() => window.__game.perf.stats());
  const capTimeOf = (cap, d) => {
    const span = cap[1] - cap[0];
    let u = d % span; if (u < 0) u += span;
    return cap[0] + u;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  /* Wait until the weather clock has advanced at least `delta` past `from`. */
  async function waitClock(from, delta, timeoutMs = 8 * 60 * 1000) {
    const t0 = Date.now();
    for (;;) {
      const s = await state();
      if (s.clock - from >= delta) return s;
      if (Date.now() - t0 > timeoutMs) {
        throw new Error(`clock stuck: wanted +${delta} from ${from}, at ${s.clock}`);
      }
      await sleep(2000);
    }
  }

  /* ── A: same distance, same weather, every time ─────────────────────── */
  await page.evaluate(() => window.__game.walkTo(46));
  const a1 = await state();
  await page.evaluate(() => window.__game.walkTo(120));
  await page.evaluate(() => window.__game.walkTo(46));
  const a2 = await state();
  check('A1 walkTo(46) twice → same weather clock', a1.clock === a2.clock,
    `${a1.clock} vs ${a2.clock}`);
  check('A2 walkTo(46) twice → same grain phase', a1.grain === a2.grain,
    `${a1.grain} vs ${a2.grain}`);
  check('A3 clock is the distance-mapped capture time',
    Math.abs(a1.clock - capTimeOf(a1.cap, 46)) < 1e-9,
    `clock ${a1.clock}, want ${capTimeOf(a1.cap, 46)}`);
  check('A4 frozen after walkTo', a1.frozen && a2.frozen && a1.grainFrozen);

  const p1 = await page.evaluate(() => window.__game.probe());
  const p2 = await page.evaluate(() => window.__game.probe());
  check('A5 probe() twice at one viewpoint → identical histogram',
    JSON.stringify(p1) === JSON.stringify(p2),
    JSON.stringify(p1) === JSON.stringify(p2) ? 'identical' : `${JSON.stringify(p1)} vs ${JSON.stringify(p2)}`);

  /* ── B: pause holds the weather; resume continues from where it was ── */
  await page.keyboard.down('KeyW');           // walk, so the clock unfreezes
  await waitClock(a2.clock, 0.1);             // a couple of frames
  const b1 = await state();
  await page.evaluate(() => window.__game.setPaused(true));
  await sleep(8000);                          // wall-clock pause
  const b2 = await state();
  check('B1 no advance while paused', b2.clock === b1.clock,
    `${b1.clock} → ${b2.clock} over an 8 s pause`);
  await page.evaluate(() => window.__game.setPaused(false));
  const b3 = await waitClock(b1.clock, 0.1);
  const bAdv = b3.clock - b1.clock;
  /* The pause lasted 8 s of wall time. A wall-clock-driven weather would
     resume several seconds ahead of where it paused; a dt-driven one is
     ahead only by the frames it has actually rendered since resuming. */
  check('B2 resume continues from the pause point (no jump)',
    bAdv > 0 && bAdv < 1.0, `advanced ${bAdv.toFixed(3)} s of weather after an 8 s pause`);
  check('B3 grain did not jump either',
    b3.grain - b1.grain >= 0 && b3.grain - b1.grain < 48,
    `${b1.grain} → ${b3.grain}`);
  await page.keyboard.up('KeyW');

  /* ── C: digit-key teleports align the weather to the distance ──────── */
  for (const [key, d] of [['Digit5', 120], ['Digit2', 46], ['Digit9', 320], ['Digit0', 0]]) {
    await page.keyboard.press(key);
    const s = await state();
    const want = capTimeOf(s.cap, d);
    check(`C ${key} → d=${d} aligns weather immediately`,
      Math.abs(s.clock - want) < 1e-9 && s.frozen,
      `clock ${s.clock}, want ${want}, frozen ${s.frozen}`);
  }

  /* ── D: teleport while walking stays aligned ────────────────────────── */
  await page.keyboard.down('KeyW');
  const d0 = await state();
  await waitClock(d0.clock, 0.05);            // walking, clock live
  await page.keyboard.press('Digit3');        // d = 62, mid-stride
  const d1 = await state();
  const dWant = capTimeOf(d1.cap, 62);
  /* W is still held, so a frame or two may legitimately have advanced the
     clock past the teleport point before this read — what it must not be is
     the wall clock. */
  const dOff = d1.clock - dWant;
  check('D1 teleport mid-walk lands on the distance weather',
    dOff >= 0 && dOff < 0.5, `clock ${d1.clock}, want ${dWant} (+${dOff.toFixed(3)})`);
  const d2 = await waitClock(d1.clock, 0.1);  // keep walking a few frames
  const dAdv = d2.clock - dWant;
  check('D2 walking on from a teleport continues, no snap to wall clock',
    dAdv > 0 && dAdv < 1.0, `advanced ${dAdv.toFixed(3)} s from the teleport point`);
  await page.keyboard.up('KeyW');

  /* ── E: tier downshift/recovery leaves weather and memory alone ────── */
  await page.evaluate(() => window.__game.walkTo(46));
  const e0 = await state();
  await page.evaluate(() => {
    window.__game.setPaused(true);
    window.__game.probe();      // the mask target exists from here on
  });
  const base = await info();
  const baseG = (await stats()).geometries;
  const mems = [], geos = [];
  for (let round = 0; round < 2; round++) {
    await page.evaluate(() => window.__game.perf.setRung(8));   // potato, 0.50 scale
    await page.evaluate(() => window.__game.renderOnce());
    await page.evaluate(() => window.__game.probe());           // exercises the mask target
    await page.evaluate(() => window.__game.perf.setRung(0));   // back to the top
    await page.evaluate(() => window.__game.renderOnce());
    await page.evaluate(() => window.__game.probe());
    mems.push(await info());
    geos.push((await stats()).geometries);
  }
  await page.evaluate(() => window.__game.setPaused(false));
  const e1 = await state();
  check('E1 weather clock unmoved by tier cycling', e1.clock === e0.clock && e1.grain === e0.grain,
    `clock ${e0.clock} → ${e1.clock}, grain ${e0.grain} → ${e1.grain}`);
  for (let i = 0; i < mems.length; i++) {
    check(`E2 round ${i + 1}: textures stable after downshift+restore`,
      mems[i].textures === base.textures, `baseline ${base.textures}, round ${mems[i].textures}`);
    check(`E3 round ${i + 1}: geometries stable`,
      geos[i] === baseG, `baseline ${baseG}, round ${geos[i]}`);
  }
  check('E4 programs not growing across rounds',
    mems.length < 2 || mems[1].programs <= mems[0].programs,
    mems.map((m) => m.programs).join(' → '));

  /* ── F: the same viewpoint still reproduces after everything ───────── */
  await page.evaluate(() => window.__game.walkTo(46));
  const f1 = await page.evaluate(() => window.__game.probe());
  check('F viewpoint reproduces after pause/teleport/tier rounds',
    JSON.stringify(f1) === JSON.stringify(p1),
    JSON.stringify(f1) === JSON.stringify(p1) ? 'identical to the first capture' : 'DIFFERS');

  console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
  if (failures) process.exitCode = 1;
});
