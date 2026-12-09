// run.mjs: play the scripted Lantern Shallows film under the virtual clock.
//   node run.mjs --mode try --out ../out/try1 [--from scan] [--to journal] [--dsf 0.75] [--every 2] [--max 0]
//   node run.mjs --mode rec --out ../out/rec1 [--dsf 1.4] [--fps 60] [--ck ../out/ck]
// try: stills (JPEG) of captured frames every N seconds + named stills, no video.
// rec: every captured frame -> JPEG q100 -> ffmpeg (lanczos 1920x1080, x264). The virtual-time spans of the captured frames go to edl.json,
//      and the whole page audio goes to audio.wav; assemble.py cuts the audio to the same spans.
//
// Segmented recording: every chapter end pushes a world-state checkpoint (found species, collected seeds,
// ship position, RNG state) into the --ck dir. A later run with --from X restores the checkpoint of the
// chapter before X, so the segment continues from the exact progress instead of a rebuilt guess, and
// re-running the same segment reproduces the same frames, segment boundaries and event times.
// stitch.py joins the segment recordings into one continuous film.
// If a run is interrupted, edl.json is still written (complete:false) and the next run cleans up the stale
// chrome process (verified by pid + command-line marker, never killed by name) and the temp profile.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { launch, serve, MARK } from './cdp.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const here = path.dirname(fileURLToPath(import.meta.url));
const MODE = arg('mode', 'try');
const out = path.resolve(arg('out', path.join(here, '..', 'out', MODE))); fs.mkdirSync(out, { recursive: true });
const DSF = +arg('dsf', MODE === 'rec' ? 1.4 : 0.75), FPS = 60, DT = 1000 / FPS;
const FROM = arg('from', 'title'), TO = arg('to', 'end'), EVERY = +arg('every', 2), MAX = +arg('max', 0);
const AUDIO_LEN = +arg('audiolen', 600);
const CRF = arg('crf', '15');
const CK = path.resolve(arg('ck', path.join(out, 'checkpoints'))); fs.mkdirSync(CK, { recursive: true });
const FF = process.env.FFMPEG || 'ffmpeg';
const log = (...a) => { const s = a.join(' '); console.log(s); fs.appendFileSync(path.join(out, 'run.log'), s + '\n'); };
const freeMem = () => Math.round((os.freemem() / os.totalmem()) * 100);
const profile = path.join(out, 'chrome-profile');
const pidFile = path.join(out, 'chrome.pid');

// An interrupted run can leave its chrome behind. Kill it only if the pid is alive AND its command line
// proves it is our recorder (marker flag + this run's profile dir); never touch anything else by name.
const cleanStale = () => {
  let rec = null;
  try { rec = JSON.parse(fs.readFileSync(pidFile, 'utf8')); } catch {}
  try { fs.unlinkSync(pidFile); } catch {}
  if (rec && rec.pid) {
    let alive = true; try { process.kill(rec.pid, 0); } catch { alive = false; }
    if (alive) {
      let cmd = '';
      try {
        cmd = process.platform === 'win32'
          ? execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${rec.pid}").CommandLine`], { encoding: 'utf8', timeout: 20000 })
          : execFileSync('ps', ['-p', String(rec.pid), '-o', 'command='], { encoding: 'utf8', timeout: 20000 });
      } catch {}
      if (cmd.includes(MARK) && rec.profile && cmd.toLowerCase().includes(String(rec.profile).toLowerCase())) {
        log('killing stale recorder chrome pid', rec.pid, 'left by an interrupted run');
        try { process.kill(rec.pid, 'SIGKILL'); } catch {}
        const t0 = Date.now(); while (Date.now() - t0 < 5000) { try { process.kill(rec.pid, 0); } catch { break; } }
      } else {
        log('stale pid file points at an unrelated process (pid ' + rec.pid + '), leaving it alone');
      }
    }
  }
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {}
};
cleanStale();
// Whatever happens from here (Ctrl+C, kill, crash), the temp profile must not survive the process.
process.on('exit', () => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} });

const srv = await serve(path.join(here, '..', 'page'));
const b = await launch({ width: 1920, height: 1080, dsf: DSF, profile });
fs.writeFileSync(pidFile, JSON.stringify({ pid: b.pid, profile, mark: MARK, started: new Date().toISOString() }));
let ff = null, ffExit = null, ffGone = null;

// capture state lives outside the try so an interrupted run still leaves a checkable record
const edl = []; const events = [];
let seg = null, capCount = 0, stepCount = 0, now0 = null, nowEnd = null, completed = false;
const writeEdl = () => {
  if (seg) { edl.push(seg); seg = null; }
  fs.writeFileSync(path.join(out, 'edl.json'), JSON.stringify({ fps: FPS, complete: completed, now0, nowEnd, segs: edl, events }, null, 1));
};

try {
  await b.S('Animation.enable'); await b.S('Animation.setPlaybackRate', { playbackRate: 0 });
  const inject = `window.__AUDIO_LEN_S=${AUDIO_LEN};\n` + fs.readFileSync(path.join(here, 'inject.js'), 'utf8');
  await b.S('Page.addScriptToEvaluateOnNewDocument', { source: inject });
  await b.S('Page.navigate', { url: srv.url });
  const t0 = Date.now(); let ready = false;
  while (Date.now() - t0 < 240000) {
    let r; try { r = await b.ev(`(async()=>{ if(!window.__step) return 'noclock'; await __step(${DT}); return document.body.classList.contains('ready') ? 'ready' : (document.body.classList.contains('failed') ? 'failed' : 'wait'); })()`); } catch (e) { r = 'err'; }
    if (r === 'ready') { ready = true; break; } if (r === 'failed') break; if (r !== 'wait') await b.sleep(50);
  }
  if (!ready) throw new Error('page never ready\n' + b.logs.slice(-10).join('\n'));
  log('ready in', Date.now() - t0, 'ms |', await b.ev(`(()=>{const c=document.getElementById('view');const gl=c.getContext('webgl2');const e=gl.getExtension('WEBGL_debug_renderer_info');return 'canvas '+c.width+'x'+c.height+' '+gl.getParameter(e.UNMASKED_RENDERER_WEBGL)})()`));
  for (let i = 0; i < 90; i++) await b.ev(`__step(${DT})`);   // settle at the title
  await b.ev(fs.readFileSync(path.join(here, 'lib.js'), 'utf8'));
  await b.ev(fs.readFileSync(path.join(here, 'scenario.js'), 'utf8'));

  // resume: hand the page the checkpoint recorded at the end of the chapter before --from
  const ORDER = await b.ev('window.__CHAPTER_ORDER');
  if (!ORDER.includes(FROM)) throw new Error('unknown --from chapter ' + FROM + ' (have: ' + ORDER.join(', ') + ')');
  if (TO !== 'end' && !ORDER.includes(TO)) throw new Error('unknown --to chapter ' + TO);
  if (FROM !== 'title') {
    const pred = ORDER[ORDER.indexOf(FROM) - 1];
    const ckFile = path.join(CK, pred + '.json');
    if (fs.existsSync(ckFile)) {
      await b.ev('window.__ckpt = ' + fs.readFileSync(ckFile, 'utf8'));
      log('resume: restoring checkpoint', pred + '.json', '(true world state after', pred + ')');
    } else {
      log('resume: no checkpoint at', ckFile, '- falling back to scenario PREP for', FROM);
    }
  }
  await b.ev(`(__dir.start(()=>__film(${JSON.stringify(FROM)}, ${JSON.stringify(TO)})), 1)`);

  if (MODE === 'rec') {
    const vf = `scale=1920:1080:flags=lanczos+accurate_rnd+full_chroma_int:in_range=pc:in_color_matrix=bt601:out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv`;
    ff = spawn(FF, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
      '-vf', vf, '-c:v', 'libx264', '-preset', 'slow', '-crf', CRF, '-maxrate', '30M', '-bufsize', '60M', '-profile:v', 'high', '-level', '4.2',
      '-x264-params', 'aq-mode=3:deblock=-1,-1', '-g', String(FPS * 2), '-bf', '2', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
      '-threads', '8', path.join(out, 'video.mkv')], { stdio: ['pipe', 'inherit', 'inherit'] });
    ffGone = new Promise((r) => ff.on('exit', (c) => { ffExit = c; r(); })); ff.stdin.on('error', () => {});
  }

  let shotN = 0, lastStill = -1e9, lastCh = '', lastSt = '';
  const real0 = Date.now();
  const stillsDir = path.join(out, 'stills'); if (MODE === 'try') fs.mkdirSync(stillsDir, { recursive: true });
  const pad = (n, w = 5) => String(n).padStart(w, '0');
  for (;;) {
    const r = await b.ev(`__dir.frame().then(r=>(r.now=__clockNow(), r))`);
    stepCount++;
    if (now0 === null) now0 = r.now;
    const vt = r.now;
    if (r.cap) {
      if (!seg) { seg = { v0: vt, f0: stepCount - 1, frames: 0, ch: r.ch }; }
      seg.frames++;
      if (MODE === 'rec') {
        const buf = await b.grab({ format: 'jpeg', quality: 100, fast: true });
        if (!ff.stdin.write(buf)) await Promise.race([new Promise((rr) => ff.stdin.once('drain', rr)), ffGone]);
        capCount++;
      } else {
        const tsec = capCount / FPS;
        if (r.shot || tsec - lastStill >= EVERY) {
          const png = await b.grab({ format: 'jpeg', quality: 88, fast: true });
          fs.writeFileSync(path.join(stillsDir, `${pad(shotN++, 4)}_${r.ch}_${tsec.toFixed(1)}${r.shot ? '_' + r.shot : ''}.jpg`), png);
          lastStill = tsec;
        }
        capCount++;
      }
    } else if (seg) { edl.push(seg); seg = null; }
    if (r.ch !== lastCh || r.st !== lastSt) { log(`[${(stepCount / FPS).toFixed(1)}s sim | ${(capCount / FPS).toFixed(1)}s cap] chapter=${r.ch} state=${r.st}`); lastCh = r.ch; lastSt = r.st; }
    const ev = await b.ev('__dir.drain()'); for (const e of ev) { events.push(e); log('  ev', e.t + 's', e.m); }
    const cks = await b.ev('__dir.drainCk()');
    for (const c of cks) { fs.writeFileSync(path.join(CK, c.name + '.json'), JSON.stringify(c.snap)); log('  checkpoint', c.name, 'saved'); }
    if (r.done) break;
    if (MAX && stepCount >= MAX) break;
    if (stepCount % 1200 === 0) {
      const el = (Date.now() - real0) / 1000; const mem = freeMem();
      log(`step ${stepCount} (${(stepCount / FPS).toFixed(0)}s sim) cap ${capCount} (${(capCount / FPS).toFixed(1)}s) | ${(el / stepCount * 1000).toFixed(0)} ms/step | free mem ${mem}%`);
      if (mem < 8) throw new Error('free memory below 8%, stopping');
    }
  }
  completed = true;
  nowEnd = await b.ev('__clockNow()');
  log(`done: ${stepCount} steps (${(stepCount / FPS).toFixed(1)}s sim), ${capCount} captured frames (${(capCount / FPS).toFixed(2)}s), real ${((Date.now() - real0) / 1000).toFixed(0)}s`);
  writeEdl();
  if (MODE === 'rec') {
    ff.stdin.end(); await ffGone; log('ffmpeg exit', ffExit);
    const ai = await b.ev('__audioInfo()'); log('audio info', JSON.stringify(ai));
    const bytes = await b.ev(`__finishAudio(${ai ? ai.t0 : 0}, ${nowEnd / 1000 + 1})`);
    log('audio bytes', bytes, 'peak', await b.ev('__pcmPeak'));
    const CH = 3 * 1024 * 1024; const parts = [];
    for (let i = 0; i < bytes; i += CH) parts.push(Buffer.from(await b.ev(`__pcmChunk(${i}, ${CH})`), 'base64'));
    const pcm = Buffer.concat(parts); const hd = Buffer.alloc(44);
    hd.write('RIFF', 0); hd.writeUInt32LE(36 + pcm.length, 4); hd.write('WAVEfmt ', 8); hd.writeUInt32LE(16, 16); hd.writeUInt16LE(1, 20); hd.writeUInt16LE(2, 22);
    hd.writeUInt32LE(48000, 24); hd.writeUInt32LE(48000 * 4, 28); hd.writeUInt16LE(4, 32); hd.writeUInt16LE(16, 34); hd.write('data', 36); hd.writeUInt32LE(pcm.length, 40);
    fs.writeFileSync(path.join(out, 'audio.wav'), Buffer.concat([hd, pcm]));
    fs.writeFileSync(path.join(out, 'audio.json'), JSON.stringify({ t0: ai ? ai.t0 : 0 }));
    log('wav', (pcm.length / 48000 / 4).toFixed(2), 's from t0', ai && ai.t0);
  }
  const errs = b.logs.filter((l) => /^(EXC|error)/.test(l)); if (errs.length) log('PAGE ERRORS\n' + errs.slice(-12).join('\n'));
} catch (e) {
  log('FAILED', e.stack || e); process.exitCode = 1;
  writeEdl();   // partial record: captured spans and events up to the interruption stay checkable
  try { ff && ff.stdin.end(); } catch {}
} finally {
  try { await b.close(); } catch {}
  srv.close();
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 }); } catch {}
  try { fs.unlinkSync(pidFile); } catch {}
  log('chrome closed');
}
