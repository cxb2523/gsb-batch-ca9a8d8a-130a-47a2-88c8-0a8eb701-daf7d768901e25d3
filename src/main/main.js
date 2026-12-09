'use strict';
const {
  app, BrowserWindow, Tray, Menu, screen, ipcMain, powerMonitor, nativeImage, dialog,
} = require('electron');
const path = require('path');
const { Store } = require('./store');
const DEFAULTS = require('../shared/defaults');
const { FolderCustomizer } = require('./folders');

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
const DEV = process.argv.includes('--dev');
const ROOT = path.join(__dirname, '..');
const ASSETS = path.join(ROOT, '..', 'assets');

if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}

app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
if (isWin) app.setAppUserModelId('app.frostline');
if (isMac && app.dock) app.dock.hide();

let settings, state, folders;
let tray = null;
let panel = null;
let panelVisibleSince = 0;
let dialogOpen = false;
const overlays = new Map(); // displayId -> { win, display, stats }
let quitting = false;

// ------------------------------------------------------------------ helpers
const now = () => Date.now();
const send = (win, ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };
const broadcast = (ch, data) => { for (const { win } of overlays.values()) send(win, ch, data); };

function displayInfo(d) {
  // The physical-rect mapping must be computed *per display*: dipToScreenRect(null, …) scales the
  // rect against whichever display the OS picks from the rect itself, so on a mixed-DPI setup a
  // secondary-monitor window could be converted with the primary display's scale factor (snow offset
  // on every non-primary screen). Pass the display explicitly; keep the legacy null call as fallback.
  let phys = null;
  if (isWin) {
    try {
      phys = screen.dipToScreenRect(d, d.bounds);
    } catch {
      phys = screen.dipToScreenRect(null, d.bounds);
    }
  }
  return {
    id: d.id,
    bounds: d.bounds,
    workArea: d.workArea,
    scaleFactor: d.scaleFactor,
    phys,
    primary: d.id === screen.getPrimaryDisplay().id,
  };
}

function isSnoozed() { return state.get('snoozedUntil') > now(); }
function isActive() { return settings.get('enabled') && !isSnoozed(); }

function runtimeState() {
  return {
    active: isActive(),
    enabled: settings.get('enabled'),
    snoozedUntil: state.get('snoozedUntil'),
    nextPlowAt: state.get('nextPlowAt'),
  };
}

function pushStateToPanel() {
  send(panel, 'panel:state', { settings: settings.all(), runtime: runtimeState() });
}

// ------------------------------------------------------------------ overlays
function createOverlay(display) {
  const b = display.bounds;
  const win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    enableLargerThanScreen: true,
    roundedCorners: false,
    ...(isMac ? { type: 'panel' } : { type: 'toolbar' }),
    webPreferences: {
      preload: path.join(ROOT, 'preload', 'overlay.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      spellcheck: false,
      additionalArguments: [`--frost-main-pid=${process.pid}`],
    },
  });
  win.setIgnoreMouseEvents(true);
  win.setAlwaysOnTop(true, 'screen-saver');
  if (isMac) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  win.setBounds(b);
  win.loadFile(path.join(ROOT, 'overlay', 'index.html'));
  win.webContents.once('did-finish-load', () => {
    win.setBounds(b);
    if (settings.get('enabled')) win.showInactive();
    if (DEV && process.argv.includes('--devtools')) win.webContents.openDevTools({ mode: 'detach' });
  });
  if (DEV) {
    win.webContents.on('console-message', (e) => {
      const { level, message, lineNumber, sourceId } = e;
      console.log(`[overlay ${display.id}] ${level}: ${message} (${String(sourceId).split('/').pop()}:${lineNumber})`);
    });
    win.webContents.on('render-process-gone', (_e, d) => console.log('[overlay] gone', d));
  }
  win.on('closed', () => overlays.delete(display.id));
  overlays.set(display.id, { win, display, stats: null });
}

function syncOverlays() {
  const displays = screen.getAllDisplays();
  const ids = new Set(displays.map((d) => d.id));
  for (const [id, o] of overlays) {
    if (!ids.has(id)) { o.win.destroy(); overlays.delete(id); }
  }
  for (const d of displays) {
    const o = overlays.get(d.id);
    if (!o) createOverlay(d);
    else {
      o.display = d;
      o.win.setBounds(d.bounds);
      send(o.win, 'overlay:display', displayInfo(d));
    }
  }
}

function overlayFor(sender) {
  for (const o of overlays.values()) if (o.win.webContents === sender) return o;
  return null;
}

// ------------------------------------------------------------------ actions
function command(type, extra = {}) {
  broadcast('overlay:command', { type, ...extra });
}

function setSnooze(minutes) {
  let until;
  if (minutes === 'tomorrow') {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(8, 0, 0, 0);
    until = d.getTime();
  } else {
    until = now() + Number(minutes) * 60000;
  }
  state.set('snoozedUntil', until);
  command('snooze');
  pushStateToPanel();
  updateTrayMenu();
}

function wake() {
  state.set('snoozedUntil', 0);
  if (settings.get('enabled')) {
    for (const { win } of overlays.values()) if (!win.isVisible()) win.showInactive();
    command('wake');
  }
  pushStateToPanel();
  updateTrayMenu();
}

function action(name, arg) {
  switch (name) {
    case 'bury':
      if (!isActive()) wake();
      command('bury');
      break;
    case 'clear':
      command('clear');
      break;
    case 'plow':
      if (!isActive()) wake();
      command('plow', { manual: true });
      state.set('nextPlowAt', now() + settings.get('plowIntervalMin') * 60000);
      pushStateToPanel();
      break;
    case 'snooze':
      setSnooze(arg || 60);
      break;
    case 'wake':
      wake();
      break;
    default:
      break;
  }
}

function applySetting(key, value) {
  if (!(key in DEFAULTS)) return;
  settings.set(key, value);
  if (key === 'plowIntervalMin') {
    const next = now() + value * 60000;
    if (!state.get('nextPlowAt') || state.get('nextPlowAt') > next) state.set('nextPlowAt', next);
  }
  if (key === 'enabled') {
    if (value) wake();
    else command('snooze');
  }
  if (key === 'launchAtLogin') {
    try { app.setLoginItemSettings({ openAtLogin: !!value, openAsHidden: true }); } catch { /* unsupported */ }
  }
  broadcast('overlay:settings', settings.all());
  pushStateToPanel();
  updateTrayMenu();
}

// ------------------------------------------------------------------ panel
function createPanel() {
  panel = new BrowserWindow({
    width: PANEL_W,
    height: PANEL_H,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    ...(isMac
      ? { vibrancy: 'hud', visualEffectState: 'active', backgroundColor: '#00000000', transparent: true, roundedCorners: true }
      : { backgroundMaterial: 'acrylic', backgroundColor: '#0d1526' }),
    webPreferences: {
      preload: path.join(ROOT, 'preload', 'panel.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  panel.setAlwaysOnTop(true, 'pop-up-menu');
  if (isMac) panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  panel.loadFile(path.join(ROOT, 'panel', 'index.html'), { query: { platform: process.platform } });
  panel.on('blur', () => {
    if (dialogOpen || DEV) return;
    // Ignore the blur that can arrive right after showing (tray click focus dance).
    if (now() - panelVisibleSince < 250) return;
    hidePanel();
  });
}

const PANEL_W = 384, PANEL_H = 716;

function positionPanel() {
  const tb = tray ? tray.getBounds() : { x: 0, y: 0, width: 0, height: 0 };
  const hasTray = tb.width > 0;
  const anchor = hasTray ? { x: tb.x + tb.width / 2, y: tb.y + tb.height / 2 } : screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(anchor);
  const wa = display.workArea;
  // small screens (e.g. 1366×768 at 125 %): shrink to fit, the views scroll
  const w = PANEL_W, h = Math.min(PANEL_H, wa.height - 16);
  const [cw, ch] = panel.getSize();
  if (cw !== w || ch !== h) panel.setSize(w, h);
  let x = Math.round(anchor.x - w / 2);
  let y;
  if (isMac) y = wa.y + 8;
  else if (hasTray && tb.y < wa.y + wa.height / 2) y = wa.y + 8; // taskbar on top
  else y = wa.y + wa.height - h - 10;
  if (!hasTray) x = wa.x + wa.width - w - 12;
  x = Math.max(wa.x + 8, Math.min(x, wa.x + wa.width - w - 8));
  panel.setPosition(x, Math.round(y));
}

function showPanel() {
  if (!panel) createPanel();
  positionPanel();
  panelVisibleSince = now();
  panel.show();
  panel.focus();
  pushStateToPanel();
  send(panel, 'panel:shown');
}

function hidePanel() {
  if (panel && panel.isVisible()) panel.hide();
}

function togglePanel() {
  if (panel && panel.isVisible()) hidePanel();
  else showPanel();
}

// ------------------------------------------------------------------ tray
function trayImage() {
  if (isMac) {
    const img = nativeImage.createFromPath(path.join(ASSETS, 'trayTemplate.png'));
    img.setTemplateImage(true);
    return img;
  }
  return nativeImage.createFromPath(path.join(ASSETS, 'tray-win.png'));
}

function updateTrayMenu() {
  if (!tray) return;
  const snoozed = isSnoozed();
  const menu = Menu.buildFromTemplate([
    { label: 'Open Frostline…', click: showPanel },
    { type: 'separator' },
    { label: 'Bury my desktop', click: () => action('bury') },
    { label: 'Trigger plow now', click: () => action('plow') },
    { label: 'Clear snow now', click: () => action('clear') },
    { type: 'separator' },
    snoozed
      ? { label: 'Wake up (stop snoozing)', click: () => action('wake') }
      : {
        label: 'Snooze',
        submenu: [
          { label: '15 minutes', click: () => setSnooze(15) },
          { label: '1 hour', click: () => setSnooze(60) },
          { label: 'Until tomorrow', click: () => setSnooze('tomorrow') },
        ],
      },
    { label: 'Snow enabled', type: 'checkbox', checked: settings.get('enabled'), click: (i) => applySetting('enabled', i.checked) },
    { type: 'separator' },
    { label: 'Quit Frostline', click: () => { quitting = true; app.quit(); } },
  ]);
  tray._menu = menu;
}

function createTray() {
  tray = new Tray(trayImage());
  tray.setToolTip('Frostline');
  updateTrayMenu();
  tray.on('click', togglePanel);
  tray.on('right-click', () => tray.popUpContextMenu(tray._menu));
}

// ------------------------------------------------------------------ scheduler
function tick() {
  const t = now();
  const snoozedUntil = state.get('snoozedUntil');
  if (snoozedUntil && t >= snoozedUntil) wake();
  if (isActive()) {
    const next = state.get('nextPlowAt');
    if (!next || next < t - 6 * 3600000) {
      state.set('nextPlowAt', t + settings.get('plowIntervalMin') * 60000);
    } else if (t >= next) {
      command('plow', { manual: false });
      state.set('nextPlowAt', t + settings.get('plowIntervalMin') * 60000);
      pushStateToPanel();
    }
  }
}

let lastIdle = -1;
function idleTick() {
  const s = powerMonitor.getSystemIdleTime();
  if (s !== lastIdle) {
    lastIdle = s;
    broadcast('overlay:idle', s);
  }
}

// ------------------------------------------------------------------ IPC
function registerIpc() {
  ipcMain.handle('overlay:hello', (e) => {
    const o = overlayFor(e.sender);
    return {
      display: o ? displayInfo(o.display) : null,
      settings: settings.all(),
      runtime: runtimeState(),
      platform: process.platform,
      idle: powerMonitor.getSystemIdleTime(),
      firstRun: !!state.get('firstRun'),
    };
  });
  ipcMain.on('overlay:stats', (e, s) => {
    const o = overlayFor(e.sender);
    if (o) o.stats = s;
  });
  ipcMain.on('overlay:hide-me', (e) => {
    const o = overlayFor(e.sender);
    if (o && !isActive()) o.win.hide();
  });

  ipcMain.handle('panel:get', () => ({ settings: settings.all(), runtime: runtimeState(), platform: process.platform, version: app.getVersion() }));
  ipcMain.handle('panel:stats', () => {
    let area = 0, maxDepth = 0, fps = 0, n = 0, flakes = 0, plows = 0;
    for (const o of overlays.values()) {
      if (!o.stats) continue;
      area += o.stats.area; flakes += o.stats.flakes; plows += o.stats.plows;
      maxDepth = Math.max(maxDepth, o.stats.maxDepth);
      fps += o.stats.fps; n++;
    }
    return { area, maxDepth, flakes, plows, fps: n ? fps / n : 0, displays: overlays.size };
  });
  ipcMain.on('panel:set', (_e, key, value) => applySetting(key, value));
  ipcMain.on('panel:action', (_e, name, arg) => action(name, arg));
  ipcMain.on('panel:hide', hidePanel);
  ipcMain.on('panel:quit', () => { quitting = true; app.quit(); });

  ipcMain.handle('folders:list', () => folders.list());
  ipcMain.handle('folders:choose', async () => {
    dialogOpen = true;
    try {
      const r = await dialog.showOpenDialog(panel, {
        title: 'Choose folders to decorate',
        buttonLabel: 'Decorate',
        defaultPath: app.getPath('desktop'),
        properties: ['openDirectory', 'multiSelections', 'createDirectory'],
      });
      return r.canceled ? [] : r.filePaths;
    } finally {
      dialogOpen = false;
      if (panel && !panel.isVisible()) showPanel();
    }
  });
  ipcMain.handle('folders:apply', async (_e, { paths, styleId, images }) => {
    const toBuf = (u) => Buffer.from(String(u).split(',')[1], 'base64');
    const imgs = { png1024: toBuf(images.png1024), sizes: {} };
    for (const [s, u] of Object.entries(images.sizes)) imgs.sizes[s] = toBuf(u);
    return folders.apply(paths, styleId, imgs);
  });
  ipcMain.handle('folders:restore', (_e, p) => folders.restore(p));
  ipcMain.handle('folders:restoreAll', () => folders.restoreAll());
}

// ------------------------------------------------------------------ dev remote control
// In --dev mode, write JSON to $FROST_CMD (default: <tmp>/frostline-dev-cmd.json) to drive the app:
//   {"action":"bury"} | {"snapshot":"/abs/out.png"} | {"eval":"js expr", "out":"/abs/out.json"} | {"set":["key", value]}
function devRemote() {
  const fs = require('fs');
  const os = require('os');
  const file = process.env.FROST_CMD || path.join(os.tmpdir(), 'frostline-dev-cmd.json');
  console.log('[dev] remote control file:', file);
  setInterval(async () => {
    if (!fs.existsSync(file)) return;
    let cmd;
    try { cmd = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return; }
    fs.rmSync(file, { force: true });
    const first = [...overlays.values()][0];
    if (cmd.action) action(cmd.action, cmd.arg);
    if (cmd.set) applySetting(cmd.set[0], cmd.set[1]);
    if (cmd.snapshot && first) send(first.win, 'overlay:command', { type: 'snapshot', path: cmd.snapshot });
    if (cmd.eval && first) {
      try {
        const r = await first.win.webContents.executeJavaScript(cmd.eval);
        fs.writeFileSync(cmd.out, JSON.stringify(r, null, 1));
      } catch (e) { fs.writeFileSync(cmd.out, JSON.stringify({ error: e.message })); }
    }
    if (cmd.panelEval && panel) {
      if (!panel.isVisible()) showPanel();
      try { await panel.webContents.executeJavaScript(cmd.panelEval); } catch (e) { console.log('[dev] panelEval', e.message); }
      await new Promise((r) => setTimeout(r, 700));
    }
    if (cmd.panelShot && panel) {
      const img = await panel.webContents.capturePage();
      fs.writeFileSync(cmd.panelShot, img.toPNG());
    }
  }, 300);
  ipcMain.on('overlay:snapshot', (_e, file, dataUrl) => {
    fs.writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
    console.log('[dev] snapshot written', file);
  });
}

// ------------------------------------------------------------------ boot
app.whenReady().then(() => {
  const userData = app.getPath('userData');
  settings = new Store(path.join(userData, 'settings.json'), DEFAULTS);
  state = new Store(path.join(userData, 'state.json'), { snoozedUntil: 0, nextPlowAt: 0, firstRun: true, folders: {} });
  folders = new FolderCustomizer(userData, state);

  registerIpc();
  syncOverlays();
  createTray();
  createPanel();

  screen.on('display-added', syncOverlays);
  screen.on('display-removed', syncOverlays);
  screen.on('display-metrics-changed', syncOverlays);
  powerMonitor.on('resume', () => broadcast('overlay:command', { type: 'resume' }));

  setInterval(tick, 1000);
  if (DEV) devRemote();
  setInterval(idleTick, 1500);

  if (state.get('firstRun') || DEV) {
    setTimeout(showPanel, 900);
    setTimeout(() => state.set('firstRun', false), 5000);
  }
});

app.on('second-instance', showPanel);
app.on('window-all-closed', (e) => { if (!quitting) e.preventDefault(); });
app.on('before-quit', () => {
  quitting = true;
  if (settings) settings.flush();
  if (state) state.flush();
});
