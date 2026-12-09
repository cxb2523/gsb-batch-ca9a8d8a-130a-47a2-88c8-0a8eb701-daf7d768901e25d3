// Snow ledges ("roofs"): one height-field per window top edge, plus one for the ground (screen bottom).
// Heights are in DIP. Snow behaves like a cohesive granular material: it settles to an angle of repose,
// slides off rounded window corners, spills over the ends in clumps and flies off when a window is jerked.

export const CELL = 2.5;          // DIP per column
const SLOPE = 1.2;                // max stable surface slope (rise / run)
const EDGE_HOLD = 1.8;            // how much snow clings at the very end of a ledge
const MAX_PARKED = 48;            // hard cap on hidden-window roof cache (LRU beyond this is freed)

let lumpSeed = 1;
function makeLumps(n, seed) {
  const a = seed * 1.7, b = seed * 3.1, c = seed * 0.7;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = 0.11 * Math.sin(i * 0.061 + a) + 0.075 * Math.sin(i * 0.167 + b) + 0.04 * Math.sin(i * 0.43 + c) + 0.022 * Math.sin(i * 1.13 + a * 2.0);
  }
  return out;
}

// Scalloped overhang profile: rounded lobes of snow hanging over the front of the ledge.
function makeDrips(n, seed) {
  const out = new Float32Array(n);
  let i = 0;
  let k = seed * 13.7;
  while (i < n) {
    k = (k * 9301 + 49297) % 233280;
    const r = k / 233280;
    const len = 7 + Math.floor(r * 9);              // lobe width in columns (≈ 17–40 DIP)
    const depth = 0.45 + 0.55 * ((k * 7) % 1000) / 1000;
    for (let j = 0; j < len && i < n; j++, i++) {
      const u = (j + 0.5) / len;
      out[i] = depth * Math.sqrt(Math.max(0, Math.sin(u * Math.PI)));
    }
  }
  return out;
}

export class Roof {
  constructor(id, kind) {
    this.id = id;
    this.kind = kind;           // 'window' | 'ground'
    this.x = 0; this.y = 0; this.w = 0; this.winH = 0;
    this.z = 0;                 // front-to-back index (0 = frontmost)
    this.depth = 0.5;
    this.radius = 0;
    this.n = 0;
    this.h = new Float32Array(0);
    this.drop = new Float32Array(0);
    this.lumps = new Float32Array(0);
    this.drips = new Float32Array(0);
    this.cap = null;
    this.flux = new Float32Array(0);
    this.seed = (lumpSeed = (lumpSeed * 16807) % 2147483647) % 1000 / 37;
    this.maxH = 26;
    this.slope = kind === 'ground' ? 0.5 : SLOPE;
    this.smooth = kind === 'ground' ? 16 : 5;
    this.placed = false;
    this.vx = 0; this.vy = 0;           // window velocity (DIP/s)
    this.svx = 0; this.svy = 0;         // snow velocity (lags behind → inertia)
    this.spillL = 0; this.spillR = 0;
    this.melting = false;
    this.mass = 0;
    this.plow = null;
    this.visible = true;
    this.lastSeen = 0;
  }

  setGeometry(w, radius, onSpill) {
    const n = Math.max(3, Math.floor(w / CELL) + 1);
    if (n !== this.n) {
      const h = new Float32Array(n);
      const keep = Math.min(n, this.n);
      h.set(this.h.subarray(0, keep));
      if (onSpill && this.n > n) {
        for (let i = n; i < this.n; i++) if (this.h[i] > 0.05) onSpill(this, i * CELL, this.h[i] * CELL, 1);
      }
      this.h = h;
      this.n = n;
      this.lumps = makeLumps(n, this.seed);
      this.drips = makeDrips(n, this.seed);
      if (this.kind === 'ground') {
        // a saturated ground drift should still roll: the cap itself undulates
        this.cap = new Float32Array(n);
        const a = this.seed * 2.3;
        for (let i = 0; i < n; i++) {
          const x = i * CELL;
          const u = 0.5 + 0.32 * Math.sin(x * 0.0052 + a) + 0.18 * Math.sin(x * 0.0131 + a * 1.7);
          this.cap[i] = 0.7 + 0.3 * Math.max(0, Math.min(1, u));
        }
      }
      this.radius = -1;
    }
    this.w = w;
    if (radius !== this.radius) {
      this.radius = radius;
      this.drop = new Float32Array(n);
      for (let i = 0; i < n; i++) this.drop[i] = this.cornerDrop(this.colX(i));
    }
  }

  colX(i) { return Math.min(i * CELL, this.w); }

  cornerDrop(lx) {
    const r = this.radius;
    if (r <= 0) return 0;
    let d = 0;
    if (lx < r) d = r - Math.sqrt(Math.max(0, r * r - (r - lx) * (r - lx)));
    else if (lx > this.w - r) { const e = lx - (this.w - r); d = r - Math.sqrt(Math.max(0, r * r - e * e)); }
    return d;
  }

  heightAt(lx) {
    const f = lx / CELL;
    const i = Math.floor(f);
    if (i < 0 || i >= this.n) return 0;
    if (i === this.n - 1) return this.h[i];
    const t = f - i;
    return this.h[i] * (1 - t) + this.h[i + 1] * t;
  }

  baseY(lx) { return this.y + this.cornerDrop(lx); }
  surfaceY(lx) { return this.y + this.cornerDrop(lx) - this.heightAt(lx); }

  deposit(lx, mass, radius) {
    if (this.maxH <= 0.5) return;
    const r = Math.max(CELL * 1.01, radius);
    const i0 = Math.max(0, Math.floor((lx - r) / CELL));
    const i1 = Math.min(this.n - 1, Math.ceil((lx + r) / CELL));
    let wsum = 0;
    for (let i = i0; i <= i1; i++) wsum += Math.max(0, 1 - Math.abs(i * CELL - lx) / r);
    if (wsum <= 0) return;
    const k = mass / CELL / wsum;
    const cap = this.maxH, shape = this.cap;
    const h = this.h;
    for (let i = i0; i <= i1; i++) {
      const w = Math.max(0, 1 - Math.abs(i * CELL - lx) / r);
      h[i] = Math.min(shape ? cap * shape[i] : cap, h[i] + k * w);
    }
  }

  /** remove up to `amount` (DIP height) across a span, returns removed mass (DIP²) */
  scoop(lx0, lx1, frac) {
    const i0 = Math.max(0, Math.floor(lx0 / CELL));
    const i1 = Math.min(this.n - 1, Math.ceil(lx1 / CELL));
    let m = 0;
    for (let i = i0; i <= i1; i++) {
      const take = this.h[i] * frac;
      this.h[i] -= take;
      m += take * CELL;
    }
    return m;
  }

  relax(dt, onSpill) {
    const h = this.h, drop = this.drop, n = this.n;
    const step = this.slope * CELL;
    const plow = this.plow;
    // columns under the plow body are a wall: nothing flows into them
    let wall0 = -1, wall1 = -1;
    if (plow && plow.active) { wall0 = Math.floor(plow.rearLx / CELL); wall1 = Math.ceil(plow.frontLx / CELL); if (wall0 > wall1) { const t = wall0; wall0 = wall1; wall1 = t; } }
    for (let pass = 0; pass < 3; pass++) {
      const fwd = (pass & 1) === 0;
      for (let k = 0; k < n - 1; k++) {
        const i = fwd ? k : n - 2 - k;
        const j = i + 1;
        const blockedI = i >= wall0 && i <= wall1;
        const blockedJ = j >= wall0 && j <= wall1;
        const si = h[i] - drop[i];
        const sj = h[j] - drop[j];
        const diff = si - sj;
        if (diff > step && h[i] > 0 && !blockedJ) {
          const m = Math.min(h[i], (diff - step) * 0.45);
          h[i] -= m; h[j] += m;
        } else if (-diff > step && h[j] > 0 && !blockedI) {
          const m = Math.min(h[j], (-diff - step) * 0.45);
          h[j] -= m; h[i] += m;
        }
      }
    }
    // gentle smoothing keeps the crust soft without erasing the lumpy character.
    // Flux form: every bit that leaves one column lands in its neighbour, so no snow is created or lost.
    const k = Math.min(0.45, dt * this.smooth) * 0.5;
    if (this.flux.length < n) this.flux = new Float32Array(n);
    const flux = this.flux;
    for (let i = 0; i < n - 1; i++) {
      flux[i] = (i >= wall0 - 1 && i <= wall1) ? 0 : k * (h[i] - h[i + 1]);
    }
    for (let i = 0; i < n - 1; i++) {
      const f = flux[i];
      h[i] -= f;
      h[i + 1] += f;
    }
    // ends: snow can't hang in mid-air
    if (this.kind === 'window') {
      if (h[0] > EDGE_HOLD) { this.spillL += (h[0] - EDGE_HOLD) * CELL; h[0] = EDGE_HOLD; }
      if (h[n - 1] > EDGE_HOLD) { this.spillR += (h[n - 1] - EDGE_HOLD) * CELL; h[n - 1] = EDGE_HOLD; }
      if (this.spillL > 7) { onSpill(this, 0, this.spillL, -1); this.spillL = 0; }
      if (this.spillR > 7) { onSpill(this, this.w, this.spillR, 1); this.spillR = 0; }
    } else {
      h[0] = Math.min(h[0], h[1]);
      h[n - 1] = Math.min(h[n - 1], h[n - 2]);
    }
    let m = 0, mx = 0;
    for (let i = 0; i < n; i++) { m += h[i]; if (h[i] > mx) mx = h[i]; }
    this.mass = m * CELL;
    this.peak = mx;
  }

  clampTo(maxH) {
    const h = this.h, shape = this.cap;
    for (let i = 0; i < this.n; i++) {
      const c = shape ? maxH * shape[i] : maxH;
      if (h[i] > c) h[i] = c;
    }
  }

  /** release the big typed arrays so a recycled/evicted roof holds no heap after it leaves the cache */
  dispose() {
    this.h = new Float32Array(0);
    this.drop = new Float32Array(0);
    this.lumps = new Float32Array(0);
    this.drips = new Float32Array(0);
    this.flux = new Float32Array(0);
    if (this.cap) this.cap = new Float32Array(0);
    this.n = 0;
    this.w = 0;
    this.mass = 0;
    this.peak = 0;
    this.spillL = 0;
    this.spillR = 0;
    this.placed = false;
    if (this.plow) { this.plow.abort = true; this.plow = null; }
  }
}

export class Ledges {
  constructor() {
    this.roofs = new Map();      // id -> Roof (currently on screen)
    this.parked = new Map();     // id -> Roof (window hidden: other Space, minimized…)
    this.ground = new Roof('ground', 'ground');
    this.ground.depth = 0.0;
    this.list = [];              // visible window roofs, front-to-back
    this.windows = [];           // raw windows (local DIP) front-to-back
    this.time = 0;
  }

  /**
   * windows: [{id,x,y,w,h,z}] front-to-back. env: { W, H, topLimit, radius, maxWindowSnow,
   * maxGroundSnow, onSpill, platform }
   *
   * Identity rule: a roof id belongs to exactly one window on exactly one display overlay.
   * A window that disappears from this overlay is either hidden (macOS Space/minimize: park it,
   * it may come back on the SAME overlay) or gone for good from this screen (Windows: closed or
   * dragged to another display: recycle it, so its snow can never resurface on another window).
   */
  sync(windows, dt, env) {
    this.time += dt;
    this.windows = windows;
    const seen = new Set();
    const list = [];
    for (const win of windows) {
      seen.add(win.id);
      let r = this.roofs.get(win.id);
      if (!r) {
        r = this.parked.get(win.id);
        if (r) { this.parked.delete(win.id); r.placed = false; }
        else r = new Roof(win.id, 'window');
        this.roofs.set(win.id, r);
      }
      // motion: window velocity, and a lagging "snow" velocity that gives the snow inertia
      if (r.placed && dt > 0) {
        const dx = win.x - r.x, dy = win.y - r.y;
        const teleport = Math.abs(dx) > 220 || Math.abs(dy) > 220;
        const vx = teleport ? 0 : dx / dt;
        const vy = teleport ? 0 : dy / dt;
        const a = 1 - Math.exp(-dt / 0.035);
        r.vx += (vx - r.vx) * a;
        r.vy += (vy - r.vy) * a;
        const b = 1 - Math.exp(-dt * 9);
        if (teleport) { r.svx = 0; r.svy = 0; }
        r.svx += (r.vx - r.svx) * b;
        r.svy += (r.vy - r.svy) * b;
      }
      r.placed = true;
      r.x = win.x; r.y = win.y; r.winH = win.h; r.z = win.z;
      r.depth = 0.02 + Math.min(win.z, 600) * 0.0015;
      const prevW = r.w;
      r.setGeometry(win.w, Math.min(env.radius, win.w / 4), env.onSpill);
      // keep an attached plow glued to the resized ledge, even while it is still waiting to enter:
      // the height-field indices changed under it, so its local anchors must be recomputed
      if (r.plow && win.w !== prevW) r.plow.reanchor();
      const space = r.y - env.topLimit - 1;
      const maxH = Math.max(0, Math.min(env.maxWindowSnow, space));
      if (maxH < r.maxH - 0.01) r.clampTo(maxH);
      r.maxH = maxH;
      r.lastSeen = this.time;
      list.push(r);
    }
    for (const [id, r] of this.roofs) {
      if (seen.has(id)) continue;
      this.roofs.delete(id);
      r.placed = false;
      if (r.plow) r.plow.abort = true;
      // On Windows every visible top-level window is enumerated globally; missing == closed or
      // moved off this display. Keeping its snow would leak it onto a later window that reuses
      // the native handle, or onto the other monitor. Free it outright.
      if (env.platform === 'win32') {
        r.dispose();
        continue;
      }
      // macOS: a window can temporarily leave the on-screen list (other Space, minimized) and
      // return to this same overlay later — park its snow meanwhile.
      this.parked.set(id, r);
    }
    // hard LRU bound on the hidden-window cache so long sessions with heavy window churn
    // (open/close hundreds of windows) cannot accumulate roof arrays without limit
    if (this.parked.size > MAX_PARKED) {
      const stale = [...this.parked.entries()]
        .sort((a, b) => a[1].lastSeen - b[1].lastSeen)
        .slice(0, this.parked.size - MAX_PARKED);
      for (const [id, r] of stale) { this.parked.delete(id); r.dispose(); }
    }
    // ground
    const g = this.ground;
    g.x = 0; g.y = env.H; g.z = -1;
    const prevGW = g.w;
    g.setGeometry(env.W, 0, null);
    if (g.plow && env.W !== prevGW) g.plow.reanchor();
    g.maxH = env.maxGroundSnow;
    g.clampTo(g.maxH);
    this.list = list;
  }

  /** is the point hidden behind a window that is in front of z-index `z`? */
  occluded(px, py, z) {
    const ws = this.windows;
    for (let i = 0; i < ws.length; i++) {
      const w = ws[i];
      if (w.z >= z) break;
      if (px >= w.x && px <= w.x + w.w && py >= w.y && py <= w.y + w.h) return true;
    }
    return false;
  }

  /** first unoccluded snow surface crossed by a particle going from y0 to y1 at x */
  hit(px, y0, y1) {
    const list = this.list;
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (r.maxH < 2.5) continue;
      const lx = px - r.x;
      if (lx < 0 || lx > r.w) continue;
      const sy = r.surfaceY(lx);
      if (y0 <= sy + 1 && y1 >= sy - 0.5) {
        if (this.occluded(px, sy - 1, r.z)) continue;
        return { roof: r, lx, sy };
      }
    }
    const g = this.ground;
    if (px >= 0 && px <= g.w) {
      const sy = g.surfaceY(px);
      if (y1 >= sy) return { roof: g, lx: px, sy };
    }
    return null;
  }

  all() {
    return this.list;
  }
}
