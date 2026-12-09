// The little red snowplow. It pops onto a ledge, drives along it pushing a real heap of snow
// (mass from the height-field), sprays powder off the blade, shoves the heap over the edge and poofs away.
//
// Window-move safety: the plow owns no world coordinates of its own. Every position is expressed as a
// local x along its roof's height-field, and the roof itself follows the window each frame (Ledges.sync).
// If the window is resized while the plow is working, reanchor() re-glues the blade to the new ledge
// geometry, and the final dump always sweeps the FULL span, so a cleared ledge ends at zero snow.
import { PLOW } from './atlas.js';
import { CELL } from './roofs.js';

const REAR = 3;                 // design-space x of the rear bumper
const LEN = PLOW.BLADE_FRONT - REAR;
const CX = 32, CY = PLOW.GROUND;   // pivot (ground contact, middle of the truck)

const easeOutBack = (t) => { const c1 = 1.9, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export class Plow {
  constructor(roof, { dir, scale, delay, speed }) {
    this.roof = roof;
    this.dir = dir;
    this.s = scale;
    this.delay = delay;
    this.state = 'wait';
    this.t = 0;
    this.time = 0;
    this.speed = 0;
    this.vmax = speed;
    this.active = false;
    this.wheelRot = 0;
    this.pop = 0;
    this.hop = 0;
    this.smokeT = 0;
    this.sprayT = 0;
    this.done = false;
    this.abort = false;
    this.seed = Math.random() * 100;
    this.load = 0;
    this.tilt = 0;
    this.roofW = roof.w;
    this.reanchor();
    roof.plow = this;
  }

  /**
   * Recompute every local anchor against the roof's CURRENT width/height-field.
   * Called at construction and whenever the window is resized mid-job. Guarantees the truck can
   * never straddle the end of a shrunken ledge, and that a grown ledge's new section still gets
   * swept by the final full-span dump.
   */
  reanchor() {
    const r = this.roof;
    const margin = Math.max(3, r.radius * 0.6);
    const truck = LEN * this.s;
    const driving = this.state === 'drive' || this.state === 'dump';
    if (this.dir > 0) {
      this.endLx = r.w - 0.5;
      if (driving) {
        // keep the blade where it is, only keep it on the (possibly shrunken) ledge
        this.frontLx = Math.min(this.frontLx, r.w - 0.5);
      } else {
        // start with the rear bumper at the very back so the first columns get swept too
        this.frontLx = Math.min(margin + truck, r.w - 0.5);
      }
    } else {
      this.endLx = 0.5;
      if (driving) {
        this.frontLx = Math.max(0.5, this.frontLx);
      } else {
        // start with the rear bumper at the very back (right edge)
        this.frontLx = Math.max(r.w - margin - truck, 0.5);
      }
    }
    // hard guarantee: even an absurdly narrow resized ledge keeps both anchors inside [0, w],
    // so every height-field index the truck touches is valid and no snow is addressed off-array
    this.frontLx = Math.max(0.5, Math.min(r.w - 0.5, this.frontLx));
    this.rearLx = Math.max(0, Math.min(r.w, this.frontLx - this.dir * truck));
    this.roofW = r.w;
  }

  get bladeH() { return (PLOW.GROUND - PLOW.BLADE_TOP) * this.s; }

  /** design-space point → world (DIP, display-local) */
  world(dx, dy, out) {
    const r = this.roof;
    const s = this.s * this.pop;
    const anchorLx = this.frontLx - this.dir * (PLOW.BLADE_FRONT - CX) * this.s;
    const ax = r.x + anchorLx;
    const ay = r.y + r.cornerDrop(anchorLx) - this.hop;
    out.x = ax + (dx - CX) * s * this.dir;
    out.y = ay + (dy - CY) * s;
    return out;
  }

  burst(P, big) {
    const p = this.world(33, 20, { x: 0, y: 0 });
    const z = this.roof.kind === 'ground' ? 0 : this.roof.depth;
    P.powder(p.x, p.y, 0, -30, (big ? 170 : 120) * Math.sqrt(this.s), big ? 26 : 16, z, Math.max(1, this.s));
    for (let k = 0; k < 9; k++) {
      const a = Math.random() * Math.PI * 2;
      const v = 60 + Math.random() * 140;
      P.spark(p.x, p.y, Math.cos(a) * v, Math.sin(a) * v - 40, (5 + Math.random() * 7) * Math.max(1, this.s * 0.8), 0.45 + Math.random() * 0.4, z);
    }
  }

  update(dt, P, ledges) {
    const r = this.roof;
    // The window may have been resized between frames. Ledges.sync already re-anchors an active
    // plow, but a waiting/entering plow (active === false) is not touched there, so reconcile here.
    // Calling reanchor() every frame is cheap and makes the two paths agree unconditionally.
    if (r.w !== this.roofW) this.reanchor();
    this.time += dt;
    if (this.abort && this.state !== 'exit') { this.state = 'exit'; this.t = 0; }
    switch (this.state) {
      case 'wait':
        this.t += dt;
        if (this.t >= this.delay) {
          this.state = 'enter'; this.t = 0; this.active = true;
          this.pop = 0.01;
          this.burst(P, false);
        }
        return;
      case 'enter': {
        this.t += dt;
        const k = clamp01(this.t / 0.55);
        this.pop = Math.max(0.01, easeOutBack(k));
        this.hop = Math.sin(k * Math.PI) * 6 * this.s;
        this.exhaust(dt, P, 2.2);
        if (k >= 1) { this.state = 'drive'; this.t = 0; this.pop = 1; this.hop = 0; }
        return;
      }
      case 'drive': {
        this.t += dt;
        const target = this.vmax / (1 + this.load / (900 * this.s * this.s));
        const prev = this.speed;
        this.speed += (target - this.speed) * (1 - Math.exp(-dt * 2.6));
        this.tilt += ((this.speed - prev) / Math.max(dt, 1e-3) * -0.00035 * this.dir - this.tilt) * (1 - Math.exp(-dt * 8));
        let nf = this.frontLx + this.dir * this.speed * dt;
        const reached = this.dir > 0 ? nf >= this.endLx : nf <= this.endLx;
        if (reached) nf = this.endLx;
        this.advance(nf, P, ledges, dt);
        this.wheelRot += (this.speed * dt) / (PLOW.WHEEL_R * this.s);
        this.exhaust(dt, P, 1);
        if (reached) { this.state = 'dump'; this.t = 0; }
        return;
      }
      case 'dump': {
        this.t += dt;
        // nudge forward and back, shoving whatever is left over the edge
        this.speed *= Math.exp(-dt * 6);
        this.advance(this.endLx, P, ledges, dt, true);
        this.tilt *= Math.exp(-dt * 6);
        this.hop = Math.max(0, Math.sin(this.t * 14) * 1.2 * this.s);
        this.exhaust(dt, P, 1.6);
        if (this.t > 0.85 || (this.load < 2 && this.t > 0.35)) {
          this.finishClear(P);
          this.state = 'exit'; this.t = 0;
        }
        return;
      }
      case 'exit': {
        if (this.t === 0) this.burst(P, true);
        this.t += dt;
        const k = clamp01(this.t / 0.38);
        this.hop = Math.sin(Math.min(1, k * 1.4) * Math.PI) * 9 * this.s;
        this.pop = Math.max(0, 1 - k * k * k) * (1 + 0.15 * Math.sin(k * Math.PI));
        if (k >= 1) {
          this.done = true;
          this.active = false;
          if (r.plow === this) r.plow = null;
        }
        return;
      }
      default:
    }
  }

  /**
   * Final guarantee at the end of a job: whatever snow still sits anywhere on the ledge (snow that
   * landed behind the truck, clung to the far end, or survived a resize mid-plow) is scooped across
   * the whole span and thrown over the dump edge, so a finished plow always leaves the ledge empty.
   */
  finishClear(P) {
    const r = this.roof;
    if (!r.placed) return;
    const h = r.h, n = r.n;
    const dir = this.dir;
    const edgeX = dir > 0 ? r.w : 0;
    let m = 0;
    for (let i = 0; i < n; i++) { m += h[i] * CELL; h[i] = 0; }
    if (m > 0.01) {
      const wy = r.baseY(edgeX) - 3;
      // split into a few chunks so a big sweep still reads as crumbling snow
      P.clump(r.x + edgeX + dir * 2, wy, dir * (70 + Math.random() * 50), -50 - Math.random() * 50, m, 0);
    }
    r.spillL = 0; r.spillR = 0;
  }

  exhaust(dt, P, rate) {
    this.smokeT -= dt * rate;
    if (this.smokeT > 0) return;
    this.smokeT = 0.11 + Math.random() * 0.08;
    const p = this.world(PLOW.exhaust.x, PLOW.exhaust.y, { x: 0, y: 0 });
    const z = this.roof.kind === 'ground' ? 0 : this.roof.depth;
    P.smoke(p.x, p.y, -this.dir * (14 + Math.random() * 16), -30 - Math.random() * 18, 2.6 * this.s, z);
  }

  /** move the blade to local x `nf`, bulldozing the height-field */
  advance(nf, P, ledges, dt, dumping = false) {
    const r = this.roof;
    const h = r.h;
    const n = r.n;
    const dir = this.dir;
    const s = this.s;
    this.frontLx = nf;
    this.rearLx = nf - dir * LEN * s;
    const z = r.kind === 'ground' ? 0 : r.depth;

    // 1) scoop everything under the truck
    let lo = Math.min(this.rearLx, nf), hi = Math.max(this.rearLx, nf);
    let i0 = Math.max(0, Math.floor(lo / CELL)), i1 = Math.min(n - 1, Math.ceil(hi / CELL));
    let m = 0;
    for (let i = i0; i <= i1; i++) { m += h[i] * CELL; h[i] = 0; }

    // 2) push it just ahead of the blade (or off the edge)
    const span = 4 * CELL;
    const aheadStart = nf + dir * CELL;
    const offEdge = dir > 0 ? aheadStart + span > r.w : aheadStart - span < 0;
    const edgeX = dir > 0 ? r.w : 0;
    if (m > 0.01) {
      if (offEdge || dumping) {
        const wx = r.x + edgeX;
        const wy = r.baseY(edgeX) - Math.min(this.bladeH, 4 + Math.sqrt(m) * 0.6);
        P.clump(wx + dir * 2, wy, dir * (this.speed * 0.9 + 70), -70 - Math.random() * 60, m, 0);
      } else {
        let wsum = 0;
        for (let k = 1; k <= 4; k++) wsum += 5 - k;
        for (let k = 1; k <= 4; k++) {
          const j = Math.round((nf + dir * k * CELL) / CELL);
          if (j >= 0 && j < n) h[j] += (m / CELL) * ((5 - k) / wsum);
        }
      }
    }
    // in dump mode, sweep the FULL span toward the dump edge, not just the columns next to it:
    // snow that landed behind the truck or at the far end must leave the ledge as well.
    if (dumping) {
      const ja = 0, jb = n - 1;
      let mm = 0;
      const frac = 1 - Math.exp(-dt * 7);
      for (let j = ja; j <= jb; j++) { const take = h[j] * frac; h[j] -= take; mm += take * CELL; }
      if (mm > 0.3) {
        const wx = r.x + edgeX;
        P.clump(wx + dir * 2, r.baseY(edgeX) - 3, dir * (60 + Math.random() * 60), -40 - Math.random() * 50, mm, 0);
      }
    }

    // 3) heap: measure load, cap it at blade height and throw the excess as spray
    const cap = this.bladeH * 1.12;
    const zone = Math.max(12, cap * 2.4);
    const za = dir > 0 ? nf : nf - zone, zb = dir > 0 ? nf + zone : nf;
    const ja = Math.max(0, Math.floor(za / CELL)), jb = Math.min(n - 1, Math.ceil(zb / CELL));
    let load = 0, excess = 0;
    const leak = 1 - Math.exp(-dt * 0.22); // snow escaping sideways off the blade (out of the 2D plane)
    let leaked = 0;
    for (let j = ja; j <= jb; j++) {
      if (h[j] > cap) { excess += (h[j] - cap) * CELL; h[j] = cap; }
      const l = h[j] * leak; h[j] -= l; leaked += l * CELL;
      load += h[j] * CELL;
    }
    this.load = load;
    const bt = this.world(PLOW.BLADE_FRONT, PLOW.BLADE_TOP + 2, { x: 0, y: 0 });
    if (excess > 0.5) {
      P.clump(bt.x + dir * 3, bt.y - 2, dir * (this.speed * 1.3 + 40 + Math.random() * 90), -150 - Math.random() * 170, excess, z);
    }
    // continuous powder spray from the blade lip
    this.sprayT -= dt * Math.min(70, 8 + load * 0.06 * (this.speed / 120)) ;
    while (this.sprayT < 0 && load > 4) {
      this.sprayT += 1;
      P.powder(bt.x + dir * 2, bt.y, dir * (this.speed * 0.8 + 40), -110 - Math.random() * 80, 60, 1, z, Math.max(0.9, s));
    }
    if (leaked > 3 && Math.random() < 0.5) {
      P.powder(bt.x, bt.y + this.bladeH * 0.4, dir * 30, -60, 40, 1, z, Math.max(0.9, s));
    }
  }

  /** emit sprites. nb: normal batch, ab: additive batch */
  draw(nb, ab, reg) {
    if (this.state === 'wait' || this.pop <= 0.001) return;
    const r = this.roof;
    const z = r.kind === 'ground' ? 0 : r.depth;
    const s = this.s * this.pop;
    const dir = this.dir;
    const p = { x: 0, y: 0 };
    const moving = this.state === 'drive' ? Math.min(1, this.speed / 60) : 0.3;
    const bob = (Math.sin(this.time * 17 + this.seed) * 0.28 + Math.sin(this.time * 29 + this.seed * 2) * 0.14) * this.s * moving
      + (this.load > 30 ? (Math.random() - 0.5) * 0.35 * this.s : 0);

    // contact shadow
    this.world(33, PLOW.GROUND + 0.4, p);
    nb.push(p.x, p.y, 70 * s, 7 * s, 0, z, reg.shadow, 0, 0, 0, 0.30);
    // headlight beam (under the body so the blade sits on top of it)
    this.world(PLOW.headlight.x + 15, PLOW.headlight.y + 1.5, p);
    ab.push(p.x, p.y + bob, 32 * s * dir, 15 * s, 0, z, reg.beam, 1, 0.97, 0.86, 0.20);
    // body
    this.world(CX, PLOW.H / 2, p);
    nb.push(p.x, p.y + bob, PLOW.W * s * dir, PLOW.H * s, this.tilt, z, reg.plow, 1, 1, 1, 1);
    // wheels
    for (const w of PLOW.wheels) {
      this.world(w.x, w.y, p);
      nb.push(p.x, p.y, 14 * s, 14 * s, this.wheelRot * dir, z, reg.wheel, 1, 1, 1, 1);
    }
    // rotating beacon: two flashes per rotation
    const ph = this.time * 7.5 + this.seed;
    const flash = Math.pow(Math.max(0, Math.sin(ph)), 6) + 0.6 * Math.pow(Math.max(0, Math.sin(ph + 2.2)), 10);
    this.world(PLOW.beacon.x, PLOW.beacon.y, p);
    ab.push(p.x, p.y + bob, 9 * s, 9 * s, 0, z, reg.glow, 1, 0.72, 0.2, 0.55 + 0.45 * flash);
    ab.push(p.x, p.y + bob, 40 * s, 40 * s, 0, z, reg.glow, 1, 0.62, 0.12, 0.45 * flash);
    // headlight bulb
    this.world(PLOW.headlight.x, PLOW.headlight.y, p);
    ab.push(p.x, p.y + bob, 8 * s, 8 * s, 0, z, reg.glow, 1, 0.95, 0.75, 0.7);
  }
}
