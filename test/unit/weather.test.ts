import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  WeatherSystem,
  WEATHER_KINDS,
  type WeatherKind,
} from '../../src/game/weather.ts';

/** Run `n` frames of `dt` real seconds, clock paused. */
function run(w: WeatherSystem, seconds: number, dt = 1 / 60) {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) w.update(dt, 0);
}

void test('roads soak while it rains and dry again after it stops', () => {
  const w = new WeatherSystem();
  w.set('sunny', true);
  assert.equal(w.state.wetness, 0);

  w.set('rain');
  run(w, 2);
  assert.ok(w.state.rain > 0.15, `rain ramps up, got ${w.state.rain}`);
  assert.ok(w.state.wetness > 0.25, 'wetness builds quickly');

  run(w, 15);
  assert.ok(w.state.wetness > 0.75, `soaked in ~15 s, got ${w.state.wetness}`);
  const soaked = w.state.wetness;

  w.set('sunny');
  run(w, 10);
  assert.ok(
    w.state.wetness < soaked - 0.35,
    `dries noticeably within 10 s, got ${w.state.wetness}`,
  );
  run(w, 35);
  assert.ok(
    w.state.wetness < 0.02,
    `fully dry within ~45 s, got ${w.state.wetness}`,
  );
});

void test('drying is bounded to well under a minute with the clock paused', () => {
  const w = new WeatherSystem();
  w.set('storm', true);
  assert.ok(w.state.wetness > 0.9);
  w.set('sunny');
  // Clock paused (hours = 0): real time must dry the road on its own.
  run(w, 45);
  assert.ok(
    w.state.wetness < 0.02,
    `paused-clock drying stuck at ${w.state.wetness}`,
  );
});

void test('rapid sunny/rain toggles leave no residue or runaway wetness', () => {
  const w = new WeatherSystem();
  w.set('sunny', true);
  for (let i = 0; i < 40; i++) {
    w.set(i % 2 === 0 ? 'rain' : 'sunny');
    run(w, 0.5);
  }
  assert.ok(
    w.state.wetness <= 1,
    `wetness must stay in range, got ${w.state.wetness}`,
  );
  // Finish on sunny: it must converge to dry, not hover wet forever.
  w.set('sunny');
  run(w, 45);
  assert.ok(
    w.state.wetness < 0.02,
    `residual wetness after toggles: ${w.state.wetness}`,
  );
});

void test('the rain phase bumps a revision exactly on each transition', () => {
  const w = new WeatherSystem();
  w.set('sunny', true);
  const rev0 = w.weatherRevision;

  w.set('rain');
  assert.equal(w.weatherRevision, rev0 + 1, 'selecting rain bumps once');
  // Steady rain never bumps again.
  run(w, 15);
  assert.equal(w.weatherRevision, rev0 + 1);

  w.set('sunny');
  assert.equal(w.weatherRevision, rev0 + 2, 'selecting sun bumps once');
  run(w, 15);
  assert.equal(w.weatherRevision, rev0 + 2, 'dry weather stays quiet');
});

void test('immediate sets bump the revision when the phase flips', () => {
  const w = new WeatherSystem();
  w.set('sunny', true);
  const dry = w.weatherRevision;
  w.set('rain', true);
  assert.equal(w.weatherRevision, dry + 1);
  w.set('storm', true);
  assert.equal(w.weatherRevision, dry + 1, 'rain -> storm stays wet');
  w.set('sunny', true);
  assert.equal(w.weatherRevision, dry + 2);
  w.set('cloudy', true);
  assert.equal(w.weatherRevision, dry + 2, 'sunny -> cloudy stays dry');
});

void test('wetness is frame-rate independent', () => {
  const make = (dt: number) => {
    const w = new WeatherSystem();
    w.set('rain', true);
    w.state.wetness = 0;
    w.set('rain');
    run(w, 10, dt);
    return w.state.wetness;
  };
  const a = make(1 / 30);
  const b = make(1 / 120);
  assert.ok(Math.abs(a - b) < 0.02, `30 fps ${a} vs 120 fps ${b} should match`);
});

void test('every weather kind is a valid retarget with values in range', () => {
  const w = new WeatherSystem();
  for (const kind of WEATHER_KINDS as WeatherKind[]) {
    w.set(kind);
    run(w, 5);
    for (const key of ['cloud', 'rain', 'fog', 'wetness'] as const) {
      const v = w.state[key];
      assert.ok(v >= 0 && v <= 1, `${kind}.${key}=${v} out of range`);
    }
  }
});

void test('a fast-forwarded clock dries and soaks in game hours', () => {
  const w = new WeatherSystem();
  w.set('storm', true);
  w.set('sunny');
  // One big clock skip (e.g. the T key) must dry most of the surface.
  w.update(0, 2);
  assert.ok(
    w.state.wetness < 0.05,
    `clock skip should dry, got ${w.state.wetness}`,
  );

  const d = new WeatherSystem();
  d.set('sunny', true);
  d.set('rain');
  d.update(0, 1);
  assert.ok(
    d.state.wetness > 0.85,
    `clock skip should soak, got ${d.state.wetness}`,
  );
});
