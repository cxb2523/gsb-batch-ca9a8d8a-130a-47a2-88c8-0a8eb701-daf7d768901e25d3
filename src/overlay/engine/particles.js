// Struct-of-arrays particle system: falling flakes in three depth layers, clumps of settled snow,
// powder bursts, exhaust smoke and glitter. Zero allocations per frame.

export const T = {
  FAR: 0,      // tiny, slow, falls *behind* windows (only visible on the wallpaper)
  MID: 1,      // the flakes that land and pile up
  NEAR: 2,     // big, soft, out-of-focus flakes drifting past the "lens"
  CLUMP: 3,    // chunks of settled snow (spilled, shaken, plowed) – they land and re-deposit
  POWDER: 4,   // fine spray, purely visual
  SMOKE: 5,    // plow exhaust
  SPARK: 6,    // glitter (additive)
};

const GRAVITY = 1250;

export class Particles {
  constructor(cap) {
    this.cap = cap;
    this.n = 0;
    const F = () => new Float32Array(cap);
    this.x = F(); this.y = F(); this.vx = F(); this.vy = F();
    this.ex = F(); this.ey = F();
    this.size = F(); this.alpha = F(); this.rot = F(); this.vrot = F();
    this.life = F(); this.max = F(); this.mass = F(); this.seed = F(); this.z = F(); this.grow = F();
    this.type = new Uint8Array(cap);
    this.tex = new Uint8Array(cap);
    this.counts = new Int32Array(8);
  }

  spawn(type) {
    if (this.n >= this.cap) return -1;
    const i = this.n++;
    this.type[i] = type;
    this.x[i] = 0; this.y[i] = 0; this.vx[i] = 0; this.vy[i] = 0; this.ex[i] = 0; this.ey[i] = 0;
    this.size[i] = 2; this.alpha[i] = 1; this.rot[i] = 0; this.vrot[i] = 0;
    this.life[i] = 0; this.max[i] = 1e9; this.mass[i] = 0; this.seed[i] = Math.random() * 1000; this.z[i] = 0; this.grow[i] = 0;
    this.tex[i] = 0;
    this.counts[type]++;
    return i;
  }

  kill(i) {
    this.counts[this.type[i]]--;
    const j = --this.n;
    if (i === j) return;
    this.x[i] = this.x[j]; this.y[i] = this.y[j]; this.vx[i] = this.vx[j]; this.vy[i] = this.vy[j];
    this.ex[i] = this.ex[j]; this.ey[i] = this.ey[j];
    this.size[i] = this.size[j]; this.alpha[i] = this.alpha[j]; this.rot[i] = this.rot[j]; this.vrot[i] = this.vrot[j];
    this.life[i] = this.life[j]; this.max[i] = this.max[j]; this.mass[i] = this.mass[j]; this.seed[i] = this.seed[j];
    this.z[i] = this.z[j]; this.grow[i] = this.grow[j];
    this.type[i] = this.type[j]; this.tex[i] = this.tex[j];
  }

  clear() { this.n = 0; this.counts.fill(0); }

  // ------------------------------------------------------------------ emitters
  flake(type, x0, x1) {
    const i = this.spawn(type);
    if (i < 0) return;
    const r = Math.random();
    this.x[i] = x0 + Math.random() * (x1 - x0);
    this.y[i] = -12 - Math.random() * 40;
    if (type === T.FAR) {
      this.size[i] = 1.1 + r * 1.5;
      this.vy[i] = 26 + r * 22;
      this.alpha[i] = 0.35 + Math.random() * 0.35;
      this.z[i] = 0.995;
    } else if (type === T.MID) {
      const crystal = Math.random() < 0.05;
      this.tex[i] = crystal ? 1 + ((Math.random() * 3) | 0) : 0;
      this.size[i] = crystal ? 7 + r * 6 : 2.2 + r * 2.8;
      this.vy[i] = crystal ? 48 + r * 20 : 52 + r * 46;
      this.alpha[i] = crystal ? 0.95 : 0.78 + Math.random() * 0.22;
      this.vrot[i] = (Math.random() - 0.5) * 1.6;
      this.rot[i] = Math.random() * 6.28;
      this.mass[i] = crystal ? 3.2 : 0.6 + r * 1.2;
    } else {
      // NEAR – bokeh
      this.tex[i] = 4;
      this.size[i] = 12 + r * 20;
      this.vy[i] = 150 + r * 110;
      this.alpha[i] = 0.09 + Math.random() * 0.13;
      this.size[i] = 18 + r * 26;
      this.y[i] = -50 - Math.random() * 60;
    }
  }

  clump(x, y, vx, vy, mass, z = 0) {
    // split big masses into several chunks so it reads as crumbling snow
    if (this.counts[T.CLUMP] > 2600) return;
    let left = mass;
    let guard = 0;
    while (left > 0.4 && guard++ < 6) {
      const m = Math.min(left, 10 + Math.random() * 26);
      left -= m;
      const i = this.spawn(T.CLUMP);
      if (i < 0) return;
      this.x[i] = x + (Math.random() - 0.5) * 4;
      this.y[i] = y + (Math.random() - 0.5) * 3;
      this.vx[i] = vx + (Math.random() - 0.5) * 40;
      this.vy[i] = vy + (Math.random() - 0.5) * 30;
      this.mass[i] = m;
      this.size[i] = Math.min(10, Math.max(2.6, Math.sqrt(m) * 1.25));
      this.rot[i] = Math.random() * 6.28;
      this.vrot[i] = (Math.random() - 0.5) * 8;
      this.tex[i] = Math.random() < 0.5 ? 5 : 6;
      this.z[i] = z;
      this.alpha[i] = 1;
    }
  }

  powder(x, y, vx, vy, spread, count, z = 0, sizeMul = 1) {
    for (let k = 0; k < count; k++) {
      const i = this.spawn(T.POWDER);
      if (i < 0) return;
      const a = Math.random() * Math.PI * 2;
      const s = Math.random() * spread;
      this.x[i] = x; this.y[i] = y;
      this.vx[i] = vx + Math.cos(a) * s;
      this.vy[i] = vy + Math.sin(a) * s * 0.7 - Math.random() * spread * 0.4;
      this.size[i] = (1 + Math.random() * 2.4) * sizeMul;
      this.max[i] = 0.35 + Math.random() * 0.6;
      this.alpha[i] = 0.9;
      this.z[i] = z;
    }
  }

  smoke(x, y, vx, vy, size, z) {
    const i = this.spawn(T.SMOKE);
    if (i < 0) return;
    this.x[i] = x; this.y[i] = y; this.vx[i] = vx; this.vy[i] = vy;
    this.size[i] = size; this.grow[i] = size * 2.4;
    this.max[i] = 0.9 + Math.random() * 0.5;
    this.alpha[i] = 0.42;
    this.rot[i] = Math.random() * 6.28; this.vrot[i] = (Math.random() - 0.5) * 1.5;
    this.z[i] = z;
  }

  spark(x, y, vx, vy, size, life, z = 0) {
    const i = this.spawn(T.SPARK);
    if (i < 0) return;
    this.x[i] = x; this.y[i] = y; this.vx[i] = vx; this.vy[i] = vy;
    this.size[i] = size; this.max[i] = life; this.alpha[i] = 1;
    this.rot[i] = Math.random() * 0.8;
    this.z[i] = z;
  }

  // ------------------------------------------------------------------ simulation
  /**
   * env: { W, H, t, wind, ledges, cursor:{x,y,vx,vy}|null, cursorOn, depositMul, onLand(roof) }
   */
  step(dt, env) {
    const { W, H, t, wind, ledges } = env;
    const cur = env.cursorOn ? env.cursor : null;
    const R = 120, R2 = R * R;
    const drag = Math.exp(-2.4 * dt);
    for (let i = this.n - 1; i >= 0; i--) {
      const type = this.type[i];
      let x = this.x[i], y = this.y[i];
      this.life[i] += dt;

      if (type <= T.NEAR) {
        const seed = this.seed[i];
        const layer = type === T.FAR ? 0.45 : type === T.MID ? 1 : 1.7;
        const swayF = 0.6 + (seed % 7) * 0.11;
        const swayA = (type === T.NEAR ? 26 : 14) + (seed % 5) * 3;
        const sway = Math.cos(t * swayF + seed) * swayA * swayF;
        // cursor turbulence
        if (cur && type !== T.FAR) {
          const dx = x - cur.x, dy = y - cur.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < R2) {
            const d = Math.sqrt(d2) + 0.001;
            const f = (1 - d / R) * (1 - d / R);
            const push = 260 * f;
            this.ex[i] += (cur.vx * 0.85 * f + (dx / d) * push) * dt * 5;
            this.ey[i] += (cur.vy * 0.85 * f + (dy / d) * push) * dt * 5;
          }
        }
        this.ex[i] *= drag; this.ey[i] *= drag;
        const nx = x + (wind * layer + sway + this.ex[i]) * dt;
        const ny = y + (this.vy[i] + this.ey[i]) * dt;
        this.rot[i] += this.vrot[i] * dt;
        if (type === T.MID) {
          const hit = ledges.hit(nx, y, ny);
          if (hit) {
            hit.roof.deposit(hit.lx, this.mass[i] * env.depositMul, this.tex[i] ? 4 : 3);
            this.kill(i);
            continue;
          }
        }
        if (ny > H + 40 || nx < -W - 100 || nx > 2 * W + 100) { this.kill(i); continue; }
        this.x[i] = nx; this.y[i] = ny;
        continue;
      }

      if (type === T.CLUMP) {
        this.vy[i] += GRAVITY * dt;
        this.vx[i] *= Math.exp(-0.6 * dt);
        const nx = x + this.vx[i] * dt;
        const ny = y + this.vy[i] * dt;
        this.rot[i] += this.vrot[i] * dt;
        if (this.vy[i] > 0) {
          const hit = ledges.hit(nx, y, ny);
          if (hit) {
            hit.roof.deposit(hit.lx, this.mass[i], Math.max(4, this.size[i] * 1.2));
            const pz = hit.roof.kind === 'ground' ? 0 : hit.roof.depth;
            const visible = hit.roof.kind === 'ground' || !ledges.occluded(nx, hit.sy - 1, hit.roof.z);
            if (visible) this.powder(nx, hit.sy - 1, this.vx[i] * 0.15, -40, 60 + this.size[i] * 6, 2 + ((this.size[i] / 2) | 0), pz);
            this.kill(i);
            continue;
          }
        }
        if (ny > H + 40 || nx < -200 || nx > W + 200) { this.kill(i); continue; }
        this.x[i] = nx; this.y[i] = ny;
        continue;
      }

      const life = this.life[i];
      if (life >= this.max[i]) { this.kill(i); continue; }
      if (type === T.POWDER) {
        this.vy[i] += GRAVITY * 0.35 * dt;
        this.vx[i] *= Math.exp(-2.5 * dt);
        this.vy[i] *= Math.exp(-1.2 * dt);
      } else if (type === T.SMOKE) {
        this.vy[i] -= 18 * dt;
        this.vx[i] *= Math.exp(-1.2 * dt);
        this.vx[i] += wind * 0.35 * dt;
        this.rot[i] += this.vrot[i] * dt;
      } else if (type === T.SPARK) {
        this.vy[i] += 120 * dt;
        this.vx[i] *= Math.exp(-3 * dt);
        this.vy[i] *= Math.exp(-3 * dt);
      }
      this.x[i] = x + this.vx[i] * dt;
      this.y[i] = y + this.vy[i] * dt;
    }
  }
}
