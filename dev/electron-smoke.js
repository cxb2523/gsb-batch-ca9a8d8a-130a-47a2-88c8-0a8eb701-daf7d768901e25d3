'use strict';
// Electron smoke test: boots a real renderer that loads the actual engine modules against a mocked
// frost API, drives window drag/resize/close + plows, and verifies tracking/recycling end to end.
// Run: electron dev/electron-smoke.js
const { app, BrowserWindow, screen, ipcMain } = require('electron');
const path = require('path');

const results = [];
const record = (name, ok, detail = '') => results.push({ name, ok, detail });

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  // 1) verify the per-display physical-rect mapping used by displayInfo()
  const displays = screen.getAllDisplays();
  for (const d of displays) {
    let physExplicit = null, physNull = null, threw = false;
    try { physExplicit = screen.dipToScreenRect(d, d.bounds); } catch { threw = true; }
    try { physNull = screen.dipToScreenRect(null, d.bounds); } catch { /* legacy path missing */ }
    const sane = physExplicit && Number.isFinite(physExplicit.width) && physExplicit.width > 0;
    record(`display ${d.id}: dipToScreenRect(display, bounds) sane`, !!sane, JSON.stringify(physExplicit));
    if (physNull && physExplicit) {
      record(`display ${d.id}: explicit vs null agree here`,
        physNull.x === physExplicit.x && physNull.width === physExplicit.width,
        `null=${JSON.stringify(physNull)} explicit=${JSON.stringify(physExplicit)}`);
    }
    record(`display ${d.id}: no throw with display arg`, !threw);
  }

  // 2) renderer-level engine test with a mocked frost API
  const win = new BrowserWindow({
    width: 1280, height: 800, show: false,
    webPreferences: { contextIsolation: false, nodeIntegration: true },
  });
  ipcMain.handle('smoke:result', (_e, data) => { rendererResults = data; });
  let rendererResults = null;
  await win.loadURL('data:text/html,<html><body><canvas id="c"></canvas></body></html>');
  const enginePath = path.join(__dirname, '..', 'src', 'overlay', 'engine');
  rendererResults = await win.webContents.executeJavaScript(`(async () => {
    const { Ledges } = await import('${path.join(enginePath, 'roofs.js').replace(/\\\\/g, '/')}');
    const { Plow } = await import('${path.join(enginePath, 'plow.js').replace(/\\\\/g, '/')}');
    const out = [];
    const rec = (name, ok, detail = '') => out.push({ name, ok, detail });
    const mk = (id, x, y, w) => ({ id, x, y, w, h: 300, z: 0 });
    const env = { W: 1280, H: 800, topLimit: 0, radius: 8, maxWindowSnow: 24, maxGroundSnow: 120, platform: 'win32', onSpill: () => {} };
    const L = new Ledges();
    const P = { clump() {}, powder() {}, smoke() {}, spark() {}, n: 0 };
    // snow on a window, drag it, resize smaller while plowing, close it, reuse id
    L.sync([mk(1, 100, 100, 700)], 1/60, env);
    const r = L.roofs.get(1);
    for (let k=0;k<900;k++) r.deposit(Math.random()*r.w, 1.4, 10);
    r.relax(0, ()=>{});
    rec('snow accumulated', r.peak > 2, 'peak='+r.peak);
    L.sync([mk(1, 250, 160, 700)], 1/60, env);
    rec('roof follows drag', L.roofs.get(1) === r && r.x === 250 && r.y === 160);
    const plow = new Plow(r, { dir: 1, scale: 1, delay: 0, speed: 170 });
    for (let k=0;k<40;k++) plow.update(1/60, P, L);
    rec('plow driving', plow.state === 'drive', plow.state);
    L.sync([mk(1, 250, 160, 430)], 1/60, env); // shrink under the truck
    let bounded = true;
    for (let k=0;k<900 && !plow.done;k++){
      plow.update(1/60, P, L);
      if (plow.frontLx < -0.5 || plow.frontLx > r.w+0.5 || plow.rearLx < -0.5 || plow.rearLx > r.w+0.5) bounded = false;
    }
    rec('plow stays on shrunken ledge and finishes', bounded && plow.done, plow.state);
    let mx = 0; for (let i=0;i<r.n;i++) mx = Math.max(mx, r.h[i]);
    rec('ledge zero after plow', mx < 0.02, 'mx='+mx);
    L.sync([], 1/60, env);
    rec('closed window recycled (win32)', L.roofs.size === 0 && L.parked.size === 0);
    L.sync([mk(1, 50, 50, 400)], 1/60, env);
    rec('reused id starts empty', (L.roofs.get(1).peak||0) < 0.01);
    // parked cap
    for (let id=10;id<130;id++){ L.sync([mk(id,10,10,400)],1/60,env); L.sync([],1/60,env); }
    rec('parked cache hard-capped on win32', L.parked.size === 0, 'parked='+L.parked.size);
    return out;
  })()`);
  for (const r2 of rendererResults) record(`[renderer] ${r2.name}`, r2.ok, r2.detail);

  let failed = 0;
  const lines = [];
  for (const r2 of results) {
    lines.push(`${r2.ok ? '  ok  ' : 'FAIL  '}${r2.name}${r2.detail ? ' — ' + r2.detail : ''}`);
    if (!r2.ok) failed++;
  }
  lines.push(``);
  lines.push(`${results.length - failed} passed, ${failed} failed (displays: ${displays.length})`);
  require('fs').writeFileSync(path.join(__dirname, 'smoke-result.txt'), lines.join('\n'));
  app.exit(failed ? 1 : 0);
}).catch((e) => {
  try { require('fs').writeFileSync(path.join(__dirname, 'smoke-result.txt'), 'FATAL ' + (e && e.stack ? e.stack : String(e))); } catch { /* ignore */ }
  app.exit(2);
});
