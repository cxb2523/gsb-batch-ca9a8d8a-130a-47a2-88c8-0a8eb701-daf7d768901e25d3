'use strict';
// Folder icon customizer: applies festive icons to folders and restores the originals.
//   macOS  : NSWorkspace setIcon:forFile: through JXA (osascript), backups of pre-existing custom icons.
//   Windows: desktop.ini + hidden .ico inside the folder, folder marked read-only so Explorer reads it,
//            then SHChangeNotify so Explorer refreshes immediately.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { pngsToIco } = require('./ico');

const JXA = `
ObjC.import('AppKit');
function run(argv) {
  const mode = argv[0], folder = argv[1], file = argv[2];
  const ws = $.NSWorkspace.sharedWorkspace;
  if (mode === 'apply') {
    const img = $.NSImage.alloc.initWithContentsOfFile(file);
    if (!img || img.isNil()) return 'ERR:image';
    return ws.setIconForFileOptions(img, folder, 0) ? 'OK' : 'ERR:set';
  }
  if (mode === 'clear') return ws.setIconForFileOptions(undefined, folder, 0) ? 'OK' : 'ERR:clear';
  if (mode === 'backup') {
    const icon = ws.iconForFile(folder);
    icon.setSize({ width: 512, height: 512 });
    const tiff = icon.TIFFRepresentation;
    const rep = $.NSBitmapImageRep.imageRepWithData(tiff);
    const png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
    return png.writeToFileAtomically(file, true) ? 'OK' : 'ERR:backup';
  }
  return 'ERR:mode';
}`;

function osa(args) {
  return new Promise((resolve, reject) => {
    execFile('osascript', ['-l', 'JavaScript', '-e', JXA, ...args], { timeout: 15000 }, (err, stdout, stderr) => {
      const out = String(stdout || '').trim();
      if (err || !out.startsWith('OK')) return reject(new Error(out || stderr || (err && err.message) || 'osascript failed'));
      resolve(out);
    });
  });
}

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 15000 }, (err) => resolve(!err));
  });
}

let shellNotify = null;
function winNotify(folder) {
  try {
    if (!shellNotify) {
      const koffi = require('koffi');
      const shell32 = koffi.load('shell32.dll');
      shellNotify = shell32.func('SHChangeNotify', 'void', ['int32_t', 'uint32_t', 'str16', 'void *']);
    }
    const SHCNE_UPDATEDIR = 0x00001000, SHCNE_UPDATEITEM = 0x00002000, SHCNE_ASSOCCHANGED = 0x08000000;
    const SHCNF_PATHW = 0x0005, SHCNF_FLUSHNOWAIT = 0x3000;
    shellNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSHNOWAIT, folder, null);
    shellNotify(SHCNE_UPDATEDIR, SHCNF_PATHW | SHCNF_FLUSHNOWAIT, path.dirname(folder), null);
    shellNotify(SHCNE_ASSOCCHANGED, 0, null, null);
  } catch (e) {
    console.warn('[folders] SHChangeNotify failed', e.message);
  }
}

class FolderCustomizer {
  constructor(dataDir, store) {
    this.dir = path.join(dataDir, 'folder-icons');
    fs.mkdirSync(this.dir, { recursive: true });
    this.store = store; // persists { [folderPath]: record }
  }

  list() {
    const recs = this.store.get('folders') || {};
    return Object.entries(recs).map(([p, r]) => ({ path: p, name: path.basename(p), styleId: r.styleId, appliedAt: r.appliedAt, exists: fs.existsSync(p) }));
  }

  _save(recs) { this.store.set('folders', recs); }

  /** images: { png1024: Buffer, sizes: { 16: Buffer, 32: Buffer, 48: Buffer, 256: Buffer } } */
  async apply(folders, styleId, images) {
    const recs = { ...(this.store.get('folders') || {}) };
    const results = [];
    for (const folder of folders) {
      try {
        const st = fs.statSync(folder);
        if (!st.isDirectory()) throw new Error('Not a folder');
        const prev = recs[folder];
        const rec = process.platform === 'darwin'
          ? await this._applyMac(folder, images, prev)
          : await this._applyWin(folder, images, prev);
        recs[folder] = { ...rec, styleId, appliedAt: Date.now() };
        results.push({ path: folder, ok: true });
      } catch (e) {
        results.push({ path: folder, ok: false, error: e.message });
      }
    }
    this._save(recs);
    return results;
  }

  async restore(folder) {
    const recs = { ...(this.store.get('folders') || {}) };
    const rec = recs[folder];
    try {
      if (fs.existsSync(folder)) {
        if (process.platform === 'darwin') await this._restoreMac(folder, rec || {});
        else await this._restoreWin(folder, rec || {});
      }
      delete recs[folder];
      this._save(recs);
      return { path: folder, ok: true };
    } catch (e) {
      return { path: folder, ok: false, error: e.message };
    }
  }

  async restoreAll() {
    const out = [];
    for (const { path: p } of this.list()) out.push(await this.restore(p));
    return out;
  }

  // ---------------------------------------------------------------- macOS
  async _applyMac(folder, images, prev) {
    const key = crypto.createHash('sha1').update(folder).digest('hex').slice(0, 16);
    let backup = prev ? prev.backup : null;
    if (!prev) {
      // Only back up a pre-existing *custom* icon; default folder icons are restored by clearing.
      const hadCustom = fs.existsSync(path.join(folder, 'Icon\r'));
      if (hadCustom) {
        backup = path.join(this.dir, `backup-${key}.png`);
        try { await osa(['backup', folder, backup]); } catch { backup = null; }
      }
    }
    const png = path.join(this.dir, `apply-${key}.png`);
    fs.writeFileSync(png, images.png1024);
    await osa(['apply', folder, png]);
    fs.rmSync(png, { force: true });
    return { backup };
  }

  async _restoreMac(folder, rec) {
    if (rec.backup && fs.existsSync(rec.backup)) {
      await osa(['apply', folder, rec.backup]);
      fs.rmSync(rec.backup, { force: true });
    } else {
      await osa(['clear', folder]);
    }
  }

  // ---------------------------------------------------------------- Windows
  async _applyWin(folder, images, prev) {
    const ini = path.join(folder, 'desktop.ini');
    let rec = prev ? { ...prev } : { iniBackup: null, wasReadOnly: false, icoName: null };
    if (!prev) {
      if (fs.existsSync(ini)) {
        rec.iniBackup = fs.readFileSync(ini).toString('base64');
      }
      rec.wasReadOnly = await this._winIsReadOnly(folder);
    }
    // Remove the previous Frostline icon (unique names defeat Explorer's icon cache).
    if (rec.icoName) {
      const old = path.join(folder, rec.icoName);
      await run('attrib', ['-h', '-s', '-r', old]);
      fs.rmSync(old, { force: true });
    }
    const icoName = `.frostline-${Date.now().toString(36)}.ico`;
    const ico = path.join(folder, icoName);
    fs.writeFileSync(ico, pngsToIco([256, 48, 32, 16].map((s) => images.sizes[s]).filter(Boolean)));
    await run('attrib', ['+h', '+s', ico]);

    if (fs.existsSync(ini)) await run('attrib', ['-h', '-s', '-r', ini]);
    const body = [
      '[.ShellClassInfo]',
      `IconResource=${icoName},0`,
      `IconFile=${icoName}`,
      'IconIndex=0',
      '[ViewState]',
      'Mode=',
      'Vid=',
      'FolderType=Generic',
      '',
    ].join('\r\n');
    // UTF-16LE with BOM so non-ASCII folder contents/paths are safe.
    fs.writeFileSync(ini, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body, 'utf16le')]));
    await run('attrib', ['+h', '+s', ini]);
    await run('attrib', ['+r', folder]);
    winNotify(folder);
    rec.icoName = icoName;
    return rec;
  }

  async _restoreWin(folder, rec) {
    const ini = path.join(folder, 'desktop.ini');
    if (rec.icoName) {
      const ico = path.join(folder, rec.icoName);
      await run('attrib', ['-h', '-s', '-r', ico]);
      fs.rmSync(ico, { force: true });
    }
    if (fs.existsSync(ini)) await run('attrib', ['-h', '-s', '-r', ini]);
    if (rec.iniBackup) {
      fs.writeFileSync(ini, Buffer.from(rec.iniBackup, 'base64'));
      await run('attrib', ['+h', '+s', ini]);
    } else {
      fs.rmSync(ini, { force: true });
      if (!rec.wasReadOnly) await run('attrib', ['-r', folder]);
    }
    winNotify(folder);
  }

  _winIsReadOnly(folder) {
    return new Promise((resolve) => {
      execFile('attrib', [folder], { windowsHide: true }, (err, stdout) => {
        if (err) return resolve(false);
        const flags = String(stdout).split(folder)[0] || '';
        resolve(/R/.test(flags));
      });
    });
  }
}

module.exports = { FolderCustomizer };
