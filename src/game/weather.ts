// Weather states with smooth transitions, surface wetness that builds up in
// rain and dries afterwards, and lightning during storms.

import {Rng} from '../math/random.ts';
import {lerp} from '../math/vec.ts';
import type {Weather} from '../render/renderer.ts';

export type WeatherKind = 'sunny' | 'cloudy' | 'rain' | 'storm';
export const WEATHER_KINDS: WeatherKind[] = [
  'sunny',
  'cloudy',
  'rain',
  'storm',
];

const TARGETS: Record<
  WeatherKind,
  {cloud: number; rain: number; fog: number; wind: number}
> = {
  sunny: {cloud: 0.42, rain: 0, fog: 0.0, wind: 0.4},
  cloudy: {cloud: 0.78, rain: 0, fog: 0.12, wind: 0.7},
  rain: {cloud: 0.92, rain: 0.65, fog: 0.42, wind: 0.9},
  storm: {cloud: 1.0, rain: 1.0, fog: 0.65, wind: 1.6},
};

/** Real seconds for dry ground to mostly soak under steady rain. */
const SOAK_SECONDS = 12;
/** Real seconds for soaked ground to mostly dry once the rain has stopped. */
const DRY_SECONDS = 30;
/** Clock hours an active rain state takes to mostly soak the ground. */
const SOAK_HOURS = 0.25;
/** Clock hours a soaked surface takes to mostly dry once the rain stops. */
const DRY_HOURS = 1.0;

export class WeatherSystem {
  kind: WeatherKind = 'sunny';
  cycle = false;
  state: Weather = {
    cloud: 0.42,
    rain: 0,
    wetness: 0,
    fog: 0,
    lightning: 0,
    wind: [0.8, 0.3],
  };
  private rng = new Rng(55);
  private nextFlash = 5;
  private flash = 0;
  private cycleTimer = 0;
  /**
   * Bumped whenever the rain phase starts or stops. Renderers use it to drop
   * temporal histories (TAA, SSR previous-frame colour, cloud accumulation)
   * so reflections can never linger from the old weather.
   */
  weatherRevision = 0;
  /** Whether the selected weather kind is a rainy one (authoritative phase). */
  private targetRaining = false;

  set(kind: WeatherKind, immediate = false) {
    this.kind = kind;
    const t = TARGETS[kind];
    if (immediate) {
      this.state.cloud = t.cloud;
      this.state.rain = t.rain;
      this.state.fog = t.fog;
      this.state.wetness = t.rain > 0 ? 0.9 + t.rain * 0.1 : 0;
    }
    const nowRaining = t.rain > 0;
    if (nowRaining !== this.targetRaining) {
      this.targetRaining = nowRaining;
      this.weatherRevision++;
    }
    // A non-immediate set only retargets the smoothed levels; the rain level
    // ramps over a few frames, matching what is on screen.
  }

  /**
   * Advance by `dt` real seconds, `hours` of which passed on the clock (dt x
   * time speed, plus any skip). Wetness mostly builds within SOAK_SECONDS /
   * SOAK_HOURS while the weather is rainy and mostly clears within
   * DRY_SECONDS / DRY_HOURS once it stops; real time always applies so the
   * roads dry with the clock paused too, and a pure clock skip (dt = 0)
   * still moves wetness by the hours skipped.
   */
  update(dt: number, hours = 0) {
    if (this.cycle) {
      this.cycleTimer += dt;
      if (this.cycleTimer > 90) {
        this.cycleTimer = 0;
        const i = WEATHER_KINDS.indexOf(this.kind);
        this.kind =
          WEATHER_KINDS[
            (i + (this.rng.chance(0.7) ? 1 : 3)) % WEATHER_KINDS.length
          ];
        const nowRaining = TARGETS[this.kind].rain > 0;
        if (nowRaining !== this.targetRaining) {
          this.targetRaining = nowRaining;
          this.weatherRevision++;
        }
      }
    }
    const t = TARGETS[this.kind];
    const k = 1 - Math.exp(-dt * 0.15);
    const s = this.state;
    s.cloud = lerp(s.cloud, t.cloud, k);
    s.rain = lerp(s.rain, t.rain, k * 1.5);
    s.fog = lerp(s.fog, t.fog, k);
    // Wetness: a frame-rate independent approach toward a rain-dependent
    // target, driven by the selected weather phase rather than the smoothed
    // rain level, so a clock-only skip still soaks/dries. Always bounded, so
    // rapid toggles can neither accumulate wetness nor hold it for minutes.
    const h = Math.max(0, hours);
    if (this.targetRaining) {
      const target = Math.min(1, 0.25 + t.rain);
      const rate =
        1 - Math.exp(-dt * (3 / SOAK_SECONDS) - h * (3 / SOAK_HOURS));
      s.wetness += (target - s.wetness) * rate;
    } else {
      const rate = 1 - Math.exp(-dt * (3 / DRY_SECONDS) - h * (3 / DRY_HOURS));
      s.wetness -= s.wetness * rate;
      if (s.wetness < 0.001) s.wetness = 0;
    }
    const w = lerp(Math.hypot(s.wind[0], s.wind[1]), t.wind, k);
    s.wind = [0.94 * w, 0.34 * w];
    // Lightning.
    if (this.kind === 'storm') {
      this.nextFlash -= dt;
      if (this.nextFlash <= 0) {
        this.flash = 1;
        this.nextFlash = this.rng.range(3, 12);
      }
    }
    this.flash = Math.max(0, this.flash - dt * 4);
    const flicker =
      this.flash > 0 ? this.flash * (0.6 + 0.4 * Math.sin(this.flash * 60)) : 0;
    s.lightning = flicker;
  }
}
