// Weather switching validation (headless-CI safe: simulated time is driven
// synchronously instead of relying on wall-clock frame rates):
//  - wetness builds in rain and dries within a bounded time after it stops,
//  - rapid sunny/rain toggles converge to the correct final state,
//  - every rain-phase flip bumps the weather revision and invalidates the
//    renderer's temporal histories exactly once, without GPU allocations,
//  - no WebGPU/page errors and frame times do not degrade across toggling.
import {sleep, withPage, withServer} from './harness.mjs';

const failures = [];
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`);
  if (!cond) failures.push(msg);
};

/** Drive `seconds` of simulation at a fixed 60 fps, clock paused. */
const simulate = (g, seconds) => {
  for (let i = 0; i < Math.round(seconds * 60); i++)
    g.weather.update(1 / 60, 0);
};

await withServer(async base => {
  await withPage(
    `${base}/index.html?timespeed=0&director=0&cam=chase`,
    async page => {
      await sleep(2000);

      // ---- Wetness soaks in rain and dries again (deterministic sim time).
      const soak = await page.evaluate(() => {
        const g = window.__game;
        g.weather.set('sunny', true);
        g.weather.set('rain');
        simulate(g, 12);
        return {rain: g.weather.state.rain, wet: g.weather.state.wetness};

        function simulate(g, seconds) {
          for (let i = 0; i < Math.round(seconds * 60); i++)
            g.weather.update(1 / 60, 0);
        }
      });
      check(
        soak.rain > 0.5 && soak.wet > 0.75,
        `roads soak in rain (rain ${soak.rain.toFixed(
          2,
        )}, wetness ${soak.wet.toFixed(2)} after 12 sim s)`,
      );

      const dry = await page.evaluate(() => {
        const g = window.__game;
        g.weather.set('sunny');
        for (let i = 0; i < 45 * 60; i++) g.weather.update(1 / 60, 0);
        return g.weather.state.wetness;
      });
      check(
        dry < 0.02,
        `roads dry within 45 sim s of the rain stopping (wetness ${dry.toFixed(
          4,
        )})`,
      );

      // ---- Each rain-phase flip bumps the revision (relative to baseline).
      const revs = await page.evaluate(() => {
        const g = window.__game;
        const base = g.weather.weatherRevision;
        const out = [{kind: 'base', rev: base}];
        for (const kind of ['rain', 'sunny', 'storm', 'cloudy']) {
          g.weather.set(kind);
          out.push({kind, rev: g.weather.weatherRevision});
        }
        return out;
      });
      const [base, ...rest] = revs;
      const expected = [1, 2, 3, 4].map(d => base.rev + d);
      check(
        rest.every((r, i) => r.rev === expected[i]),
        `each phase flip bumps the weather revision once (${revs
          .map(r => `${r.kind}:${r.rev}`)
          .join(' ')})`,
      );

      // ---- Renderer history invalidation: one reset per new revision.
      const renderer = await page.evaluate(() => {
        const r = window.__game.renderer;
        const before = r.historyResets;
        r.setWeatherRevision(100000);
        const once = r.historyResets;
        r.setWeatherRevision(100000);
        const twice = r.historyResets;
        return {before, once, twice};
      });
      check(
        renderer.once === renderer.before + 1 &&
          renderer.twice === renderer.once,
        `a new weather revision resets history exactly once (${renderer.before} -> ${renderer.once} -> ${renderer.twice})`,
      );

      // ---- End-to-end: live frames apply the revision from the game loop.
      const applied = await page.evaluate(
        () =>
          new Promise(res => {
            const g = window.__game;
            const before = g.renderer.historyResets;
            g.weather.set('rain');
            const t0 = performance.now();
            const poll = () => {
              if (g.renderer.historyResets > before) res(true);
              else if (performance.now() - t0 > 3000) res(false);
              else requestAnimationFrame(poll);
            };
            requestAnimationFrame(poll);
          }),
      );
      check(applied, 'game frames apply weather revisions to the renderer');

      // ---- Rapid toggling: correct final state, no GPU memory growth.
      const memBefore = await page.evaluate(() => window.__gpuMem?.().total);
      await page.evaluate(() => {
        const g = window.__game;
        for (let n = 0; n < 60; n++)
          g.weather.set(n % 2 === 0 ? 'storm' : 'sunny');
        // End on sunny and simulate 45 s of drying at a fixed step.
        g.weather.set('sunny');
        for (let i = 0; i < 45 * 60; i++) g.weather.update(1 / 60, 0);
      });
      const finalState = await page.evaluate(() => ({
        rain: window.__game.weather.state.rain,
        wet: window.__game.weather.state.wetness,
      }));
      check(
        finalState.rain < 0.02 && finalState.wet < 0.02,
        `final sunny state is dry after 60 toggles (rain ${finalState.rain.toFixed(
          3,
        )}, wetness ${finalState.wet.toFixed(3)})`,
      );
      const memAfter = await page.evaluate(() => window.__gpuMem?.().total);
      check(
        memAfter === memBefore,
        `GPU memory unchanged across toggles (${(memBefore / 1048576).toFixed(
          1,
        )} MB -> ${(memAfter / 1048576).toFixed(1)} MB)`,
      );

      // ---- Frame times do not progressively degrade while toggling.
      const trend = await page.evaluate(
        () =>
          new Promise(res => {
            const g = window.__game;
            const windows = [[], [], []];
            let n = 0;
            let last = performance.now();
            const f = now => {
              const dt = now - last;
              last = now;
              const wi = Math.min(2, Math.floor(n / 60));
              windows[wi].push(dt);
              // Toggle every other frame throughout windows 1 and 2.
              if (n >= 60 && n < 180)
                g.weather.set(n % 2 === 0 ? 'storm' : 'sunny');
              if (++n < 180) requestAnimationFrame(f);
              else {
                const med = a => {
                  const s = [...a].sort((x, y) => x - y);
                  return s[Math.floor(s.length / 2)];
                };
                res({
                  base: med(windows[0]),
                  during: med(windows[1]),
                  after: med(windows[2]),
                });
              }
            };
            requestAnimationFrame(f);
          }),
      );
      check(
        trend.after <= trend.base * 1.5 && trend.during <= trend.base * 2,
        `frame times stay stable across toggles (median ms base ${trend.base.toFixed(
          1,
        )}, during ${trend.during.toFixed(1)}, after ${trend.after.toFixed(1)})`,
      );

      // ---- No WebGPU or page errors at all.
      const errors = await page.evaluate(() => window.__errors || []);
      check(errors.length === 0, `no runtime/WebGPU errors (${errors.length})`);
    },
    {timeout: 180000},
  );
});

process.exit(failures.length ? 1 : 0);
