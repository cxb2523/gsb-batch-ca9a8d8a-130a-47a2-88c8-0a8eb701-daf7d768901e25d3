import { STYLES, drawFolderIcon, renderIconSet } from './folderArt.js';

const api = window.frost;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

document.body.classList.add(api.platform === 'win32' ? 'win' : 'mac');

let settings = {};
let runtime = {};
let stats = null;
let styleId = localStorage.getItem('frost.style') || STYLES[0].id;
const PLOW_STEPS = [15, 30, 45, 60, 90, 120, 180];

// ------------------------------------------------------------------ header sky
function skyAnimation(canvas, count, opts = {}) {
  const g = canvas.getContext('2d');
  const flakes = [];
  let w = 0, h = 0, dpr = 1, burst = 0;
  const resize = () => {
    dpr = window.devicePixelRatio || 1;
    w = canvas.clientWidth; h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  };
  const spawn = (top) => ({ x: Math.random() * w, y: top ? -5 : Math.random() * h, r: 0.6 + Math.random() * (opts.big || 1.6), v: 8 + Math.random() * 22, p: Math.random() * 6.28, a: 0.35 + Math.random() * 0.6 });
  resize();
  for (let i = 0; i < count; i++) flakes.push(spawn(false));
  let last = performance.now();
  const loop = (t) => {
    const dt = Math.min(0.05, (t - last) / 1000);
    last = t;
    if (canvas.clientWidth !== w) resize();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const speed = 1 + burst * 6;
    burst = Math.max(0, burst - dt * 0.8);
    for (const f of flakes) {
      f.y += f.v * dt * speed;
      f.x += Math.sin(t / 900 + f.p) * 6 * dt + burst * 40 * dt;
      if (f.y > h + 4) Object.assign(f, spawn(true));
      if (f.x > w + 4) f.x = -4;
      g.globalAlpha = f.a;
      g.beginPath();
      g.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      g.fillStyle = '#fff';
      g.fill();
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return { burst: () => { burst = 1.2; } };
}
const sky = skyAnimation($('#sky'), 46);
const heroSky = skyAnimation($('.hero .tile-sky'), 26, { big: 1.3 });

// ------------------------------------------------------------------ tabs
const tabs = $$('#tabs button');
function moveInk() {
  const on = $('#tabs button.on');
  const ink = $('#ink');
  ink.style.width = on.offsetWidth + 'px';
  ink.style.transform = `translateX(${on.offsetLeft - 3}px)`;
}
tabs.forEach((b, idx) => b.addEventListener('click', () => {
  const cur = tabs.findIndex((x) => x.classList.contains('on'));
  tabs.forEach((x) => x.classList.toggle('on', x === b));
  $$('.view').forEach((v, i) => {
    v.classList.toggle('on', i === idx);
    v.classList.toggle('left', i < idx);
  });
  if (cur !== idx) moveInk();
  if (b.dataset.tab === 'folders') refreshFolders();
}));
requestAnimationFrame(moveInk);

// ------------------------------------------------------------------ labels
const words = {
  snowfall: (v) => (v < 0.02 ? 'Off' : v < 0.25 ? 'Flurries' : v < 0.5 ? 'Steady' : v < 0.75 ? 'Heavy' : 'Whiteout'),
  accumulation: (v) => (v < 0.25 ? 'Slow' : v < 0.6 ? 'Natural' : v < 0.85 ? 'Fast' : 'Avalanche'),
  wind: (v) => (v < 0.1 ? 'Calm' : v < 0.4 ? 'Breezy' : v < 0.7 ? 'Gusty' : 'Stormy'),
};
const fmtMin = (m) => (m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} hour${m > 60 ? 's' : ''}`);

function paintRange(r) {
  const p = ((r.value - r.min) / (r.max - r.min)) * 100;
  r.style.setProperty('--p', p + '%');
}

// ------------------------------------------------------------------ bind settings
function render() {
  $('#enabled').checked = !!settings.enabled;
  $$('input[type=range][data-set]').forEach((r) => {
    const k = r.dataset.set;
    if (document.activeElement !== r) r.value = settings[k];
    paintRange(r);
    const lv = $('#lv-' + k);
    if (lv) lv.textContent = words[k](+r.value);
  });
  const pi = $('#plow-interval');
  let idx = PLOW_STEPS.indexOf(settings.plowIntervalMin);
  if (idx < 0) idx = 3;
  if (document.activeElement !== pi) pi.value = idx;
  paintRange(pi);
  $('#lv-plow').textContent = fmtMin(PLOW_STEPS[+pi.value]);
  $$('input[type=checkbox][data-set]').forEach((c) => { c.checked = !!settings[c.dataset.set]; });
  $$('.seg[data-seg]').forEach((seg) => {
    const k = seg.dataset.seg;
    $$('button', seg).forEach((b) => b.classList.toggle('on', String(settings[k]) === b.dataset.v));
  });
  $('#q-hint').textContent = { high: 'Full refresh rate', balanced: '60 fps', battery: '30 fps, lighter snow' }[settings.quality] || '';
  // snooze
  const snoozing = runtime.snoozedUntil > Date.now();
  const sheet = $('#snooze-sheet');
  sheet.classList.toggle('snoozing', snoozing);
  if (snoozing) {
    sheet.classList.add('open');
    const until = new Date(runtime.snoozedUntil);
    $('#snooze-title').textContent = `Snoozing until ${until.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${until.getDate() !== new Date().getDate() ? ' tomorrow' : ''}`;
  } else {
    $('#snooze-title').textContent = 'Snooze the snow for…';
  }
  $('[data-act=snooze]').classList.toggle('snoozed', snoozing);
  $('#snooze-sub').textContent = snoozing ? 'Snoozing…' : 'Pause for a while';
  renderStatus();
}

function renderStatus() {
  const s = $('#status');
  let text;
  if (!settings.enabled) text = 'Snow is switched off';
  else if (runtime.snoozedUntil > Date.now()) text = 'Snoozing – your windows are clear';
  else {
    const f = stats ? stats.flakes : 0;
    const mood = f > 1800 ? 'Blizzard!' : f > 700 ? 'Heavy snowfall' : f > 120 ? 'Snowing softly' : f > 0 ? 'A few flurries' : 'Quiet, crisp air';
    const depth = stats ? stats.maxDepth / 10 : 0;
    text = depth > 0.2 ? `${mood} · ${depth.toFixed(1)} cm on your desk` : mood;
  }
  if (s.textContent !== text) s.textContent = text;
}

function renderStats() {
  if (!stats) return;
  const depth = (stats.maxDepth / 10).toFixed(1);
  $('#st-depth').innerHTML = `${depth}<small> cm</small>`;
  $('#st-flakes').textContent = stats.flakes > 999 ? (stats.flakes / 1000).toFixed(1) + 'k' : String(stats.flakes);
  const next = runtime.nextPlowAt - Date.now();
  let p = '—';
  if (stats.plows > 0) p = 'Plowing!';
  else if (settings.enabled && !(runtime.snoozedUntil > Date.now()) && next > 0) {
    const m = Math.floor(next / 60000), s2 = Math.floor((next % 60000) / 1000);
    p = m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}:${String(s2).padStart(2, '0')}`;
  }
  $('#st-plow').textContent = p;
  renderStatus();
}

// inputs
$('#enabled').addEventListener('change', (e) => { settings.enabled = e.target.checked; api.set('enabled', e.target.checked); render(); });
$$('input[type=range][data-set]').forEach((r) => {
  r.addEventListener('input', () => {
    paintRange(r);
    settings[r.dataset.set] = +r.value;
    $('#lv-' + r.dataset.set).textContent = words[r.dataset.set](+r.value);
    api.set(r.dataset.set, +r.value);
  });
});
$('#plow-interval').addEventListener('input', (e) => {
  paintRange(e.target);
  const m = PLOW_STEPS[+e.target.value];
  $('#lv-plow').textContent = fmtMin(m);
  settings.plowIntervalMin = m;
  api.set('plowIntervalMin', m);
});
$$('input[type=checkbox][data-set]').forEach((c) => c.addEventListener('change', () => {
  settings[c.dataset.set] = c.checked;
  api.set(c.dataset.set, c.checked);
}));
$$('.seg[data-seg]').forEach((seg) => $$('button', seg).forEach((b) => b.addEventListener('click', () => {
  const k = seg.dataset.seg;
  const v = k === 'idleThresholdMin' ? +b.dataset.v : b.dataset.v;
  settings[k] = v;
  api.set(k, v);
  render();
})));

// actions
function pulse(el) { el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse'); }
$$('[data-act]').forEach((b) => b.addEventListener('click', () => {
  const act = b.dataset.act;
  pulse(b);
  if (act === 'snooze') {
    $('#snooze-sheet').classList.toggle('open');
    return;
  }
  if (act === 'bury') { sky.burst(); heroSky.burst(); toast('Here it comes… ❄️'); }
  if (act === 'plow') toast('The plow is on its way 🚜');
  if (act === 'clear') toast('Melting it all away ✨');
  api.action(act);
}));
$$('#snooze-opts button').forEach((b) => b.addEventListener('click', () => {
  api.action('snooze', b.dataset.min === 'tomorrow' ? 'tomorrow' : +b.dataset.min);
  toast(b.dataset.min === 'tomorrow' ? 'Sleep tight – see you tomorrow 🌙' : `Snoozing for ${b.textContent} 🌙`);
}));
$('#wake').addEventListener('click', () => { api.action('wake'); $('#snooze-sheet').classList.remove('open'); toast('Good morning! ❄️'); });
$('#quit').addEventListener('click', () => api.quit());

let toastT = 0;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), 2200);
}

// ------------------------------------------------------------------ folders
function iconCanvas(id, cssSize) {
  const c = document.createElement('canvas');
  const px = Math.round(cssSize * (window.devicePixelRatio || 2));
  c.width = c.height = px;
  drawFolderIcon(c.getContext('2d'), px, id);
  return c;
}

function buildStyles() {
  const wrap = $('#styles');
  wrap.innerHTML = '';
  for (const s of STYLES) {
    const b = document.createElement('button');
    b.className = 'style' + (s.id === styleId ? ' on' : '');
    b.appendChild(iconCanvas(s.id, 62));
    const label = document.createElement('span');
    label.textContent = s.name;
    b.appendChild(label);
    b.addEventListener('click', () => {
      styleId = s.id;
      localStorage.setItem('frost.style', styleId);
      $$('.style').forEach((x) => x.classList.toggle('on', x === b));
    });
    wrap.appendChild(b);
  }
}

async function refreshFolders() {
  const items = await api.folders.list();
  const ul = $('#folder-list');
  ul.innerHTML = '';
  $('#restore-all').style.visibility = items.length ? 'visible' : 'hidden';
  if (!items.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'No decorated folders yet.';
    ul.appendChild(li);
    return;
  }
  items.sort((a, b) => b.appliedAt - a.appliedAt);
  for (const it of items) {
    const li = document.createElement('li');
    li.appendChild(iconCanvas(it.styleId, 32));
    const meta = document.createElement('div');
    meta.className = 'meta';
    const b = document.createElement('b');
    b.textContent = it.name;
    const sm = document.createElement('small');
    // LRM marks keep the slashes in place while the rtl trick ellipsizes from the left
    sm.textContent = it.exists ? '\u200E' + it.path + '\u200E' : 'Folder not found – restore to forget it';
    meta.append(b, sm);
    const btn = document.createElement('button');
    btn.className = 'restore';
    btn.innerHTML = '<svg><use href="#i-undo"/></svg>Restore';
    btn.addEventListener('click', async () => {
      li.classList.add('gone');
      const r = await api.folders.restore(it.path);
      if (!r.ok) toast('Could not restore: ' + r.error);
      setTimeout(refreshFolders, 300);
    });
    li.append(meta, btn);
    ul.appendChild(li);
  }
}

async function decorate(paths) {
  if (!paths.length) return;
  const drop = $('#drop');
  drop.classList.add('busy');
  try {
    const images = renderIconSet(styleId);
    const res = await api.folders.apply({ paths, styleId, images });
    const ok = res.filter((r) => r.ok).length;
    const bad = res.filter((r) => !r.ok);
    if (ok) toast(`Decorated ${ok} folder${ok > 1 ? 's' : ''} 🎄`);
    if (bad.length) setTimeout(() => toast(`Skipped ${bad.length}: ${bad[0].error}`), ok ? 2300 : 0);
  } catch (e) {
    toast('Something went wrong: ' + e.message);
  } finally {
    drop.classList.remove('busy');
    refreshFolders();
  }
}

const drop = $('#drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'dragend'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const paths = [...e.dataTransfer.files].map((f) => api.folders.pathForFile(f)).filter(Boolean);
  decorate(paths);
});
// keep the window from navigating to a file dropped outside the zone
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());
$('#choose').addEventListener('click', async () => decorate(await api.folders.choose()));
$('#restore-all').addEventListener('click', async () => {
  $$('#folder-list li').forEach((li) => li.classList.add('gone'));
  await api.folders.restoreAll();
  toast('All folders restored');
  setTimeout(refreshFolders, 300);
});

window.addEventListener('keydown', (e) => { if (e.key === 'Escape') api.hide(); });

// ------------------------------------------------------------------ wiring
api.on('panel:state', (s) => { settings = s.settings; runtime = s.runtime; render(); });
api.on('panel:shown', () => {
  const sh = $('#shell');
  sh.classList.remove('enter');
  void sh.offsetWidth;
  sh.classList.add('enter');
  moveInk();
  pollStats();
});

async function pollStats() {
  try { stats = await api.stats(); renderStats(); } catch { /* ignore */ }
}
setInterval(() => { if (document.visibilityState === 'visible') pollStats(); }, 1000);

(async () => {
  const s = await api.get();
  settings = s.settings;
  runtime = s.runtime;
  $('#ver').textContent = `Frostline ${s.version}`;
  buildStyles();
  render();
  refreshFolders();
  pollStats();
})();
