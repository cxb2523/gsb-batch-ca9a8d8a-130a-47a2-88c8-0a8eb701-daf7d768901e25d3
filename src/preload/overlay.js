'use strict';
// Overlay preload: native window/cursor queries (synchronous, called every frame) + IPC bridge.
const { contextBridge, ipcRenderer } = require('electron');
const native = require('../native/index.js');

const mainPidArg = process.argv.find((a) => a.startsWith('--frost-main-pid='));
const excludePids = [process.pid];
if (mainPidArg) excludePids.push(Number(mainPidArg.split('=')[1]));

let display = null; // { bounds, workArea, scaleFactor, phys }

function toLocal(x, y) {
  if (native.physical && display.phys) {
    const s = display.phys.width / display.bounds.width;
    // a bogus scale must never produce NaN coordinates (that would make ledges drift off-window);
    // fall back to 1:1 DIP space rather than feeding garbage into the simulation
    if (Number.isFinite(s) && s > 0) {
      return { x: (x - display.phys.x) / s, y: (y - display.phys.y) / s, s };
    }
  }
  return { x: x - display.bounds.x, y: y - display.bounds.y, s: 1 };
}

function windows() {
  if (!display) return [];
  let list;
  try { list = native.listWindows(excludePids); } catch { return []; }
  const W = display.bounds.width, H = display.bounds.height;
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const w = list[i];
    const p = toLocal(w.x, w.y);
    const lw = w.w / p.s, lh = w.h / p.s;
    // keep windows touching this display (with margin so ledges just off-edge still occlude correctly)
    if (p.x > W + 40 || p.y > H + 40 || p.x + lw < -40 || p.y + lh < -40) continue;
    out.push({ id: w.id, x: p.x, y: p.y, w: lw, h: lh, z: i, owner: w.owner });
  }
  return out;
}

function cursor() {
  if (!display) return null;
  let c;
  try { c = native.cursor(); } catch { return null; }
  if (!c) return null;
  const p = toLocal(c.x, c.y);
  return { x: p.x, y: p.y };
}

const CHANNELS = new Set(['overlay:command', 'overlay:settings', 'overlay:idle', 'overlay:display']);

contextBridge.exposeInMainWorld('frost', {
  platform: process.platform,
  nativeOk: !native.error,
  hello: async () => {
    const init = await ipcRenderer.invoke('overlay:hello');
    display = init.display;
    return init;
  },
  windows,
  cursor,
  on: (channel, cb) => {
    if (!CHANNELS.has(channel)) return;
    ipcRenderer.on(channel, (_e, data) => {
      if (channel === 'overlay:display') display = data;
      cb(data);
    });
  },
  stats: (s) => ipcRenderer.send('overlay:stats', s),
  hideMe: () => ipcRenderer.send('overlay:hide-me'),
  snapshot: (file, dataUrl) => ipcRenderer.send('overlay:snapshot', file, dataUrl),
});
