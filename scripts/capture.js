// Renders marketing stills and a short demo clip from dev/showcase.html, deterministically.
// Usage: npx electron scripts/capture.js <out-dir> [stills|video|all]
// The video frames are written as PNGs; encode them with ffmpeg (see README).
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const OUT = path.resolve(process.argv[2] || 'capture');
const WHAT = process.argv[3] || 'all';
const CSS_W = 1600, CSS_H = 1000, ZOOM = 2; // 3200×2000 px

app.commandLine.appendSwitch('force-device-scale-factor', '1');

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const win = new BrowserWindow({
    width: CSS_W * ZOOM, height: CSS_H * ZOOM, show: false, frame: false,
    useContentSize: true, enableLargerThanScreen: true,
    webPreferences: { offscreen: true, zoomFactor: ZOOM, backgroundThrottling: false, contextIsolation: false },
  });
  win.webContents.setFrameRate(60);
  win.webContents.on('console-message', (_e, _l, msg) => console.log('[page]', msg));
  await win.loadFile(path.join(__dirname, '..', 'dev', 'showcase.html'));
  const js = (code) => win.webContents.executeJavaScript(code);
  await js(`new Promise(r => { const t = () => window.__frost ? r() : setTimeout(t, 50); t(); })`);
  await js(`window.__frost.S.running = false; [innerWidth, innerHeight, devicePixelRatio]`).then((v) => console.log('viewport', v));

  const settle = () => js(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r())))`);
  async function shot(name) {
    await settle();
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(OUT, name + '.png'), img.toPNG());
    console.log('wrote', name, img.getSize());
  }
  const adv = (s, dt = 1 / 30) => js(`JSON.stringify(window.__frost.advance(${s}, ${dt}))`);
  const steps = (n) => adv(n / 30 - 1e-6); // exactly n simulation steps of 1/30 s
  const cmd = (c) => js(`window.__frost.command(${JSON.stringify(c)}); window.__frost.S.running = false;`);

  if (WHAT === 'panel') {
    // the panel, from the mock in dev/panel.html (needs `python3 dev/serve.py 5318` running)
    const pw = new BrowserWindow({ width: 384 * ZOOM, height: 716 * ZOOM, show: false, frame: false, useContentSize: true,
      webPreferences: { offscreen: true, zoomFactor: ZOOM, backgroundThrottling: false } });
    await pw.loadURL('http://127.0.0.1:5318/dev/panel.html');
    await new Promise((r) => setTimeout(r, 2500));
    for (const tab of ['snow', 'folders', 'settings']) {
      await pw.webContents.executeJavaScript(`document.querySelector('[data-tab=${tab}]').click()`);
      await new Promise((r) => setTimeout(r, 900));
      const img = await pw.webContents.capturePage();
      fs.writeFileSync(path.join(OUT, 'panel-' + tab + '.png'), img.toPNG());
      console.log('wrote panel', tab, img.getSize());
    }
    app.quit();
    return;
  }

  if (WHAT === 'stills' || WHAT === 'all') {
    // 1. a quarter of an hour of snow, a breath of frost in the corners
    console.log(await adv(900));
    await js(`window.__frost.S.frost = 0.32`);
    console.log(await adv(1.5));
    await shot('cozy');
    // 2. the blizzard at its height
    await cmd({ type: 'bury' });
    console.log(await adv(19));
    await shot('blizzard');
    // 3. plows at work
    console.log(await adv(3.2));
    await js(`window.__frost.S.plowAt = window.__frost.S.time + 0.01`);
    console.log(await adv(2.3));
    await shot('plows');
    console.log(await adv(1.6));
    await shot('plows2');
  }

  if (WHAT === 'video' || WHAT === 'all') {
    await win.loadFile(path.join(__dirname, '..', 'dev', 'showcase.html'));
    await js(`new Promise(r => { const t = () => window.__frost ? r() : setTimeout(t, 50); t(); })`);
    await js(`window.__frost.S.running = false`);
    const dir = path.join(OUT, 'frames');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    console.log(await adv(600));
    await js(`window.__frost.S.frost = 0.2`);
    let f = 0;
    const frame = async () => {
      await steps(1);
      await settle();
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(dir, String(f++).padStart(4, '0') + '.png'), img.resize({ width: 1920 }).toPNG());
    };
    // 1.5 s of gentle snow, then the blizzard (time-lapsed 2×), then the plows in real time
    for (let i = 0; i < 45; i++) await frame();
    await cmd({ type: 'bury' });
    for (let i = 0; i < 150; i++) { await steps(2); await frame(); }   // 15 s of storm in 5 s
    // storm over: send the plows right away instead of the usual pause
    await js(`window.__frost.S.bury = 0.001`);
    await adv(0.05);
    await js(`window.__frost.S.plowAt = window.__frost.S.time + 0.4`);
    for (let i = 0; i < 195; i++) await frame();
    console.log('frames', f);
  }
  app.quit();
}

app.whenReady().then(main).catch((e) => { console.error(e); app.exit(1); });
