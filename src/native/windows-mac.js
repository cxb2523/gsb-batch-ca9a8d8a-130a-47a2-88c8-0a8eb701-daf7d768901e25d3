'use strict';
// macOS window enumeration via CoreGraphics + CoreFoundation, called through koffi (no compiled addon needed).
const koffi = require('koffi');

const CF = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation');
const CG = koffi.load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');

const CGPoint = koffi.struct('CGPoint', { x: 'double', y: 'double' });
const CGSize = koffi.struct('CGSize', { width: 'double', height: 'double' });
const CGRect = koffi.struct('CGRect', { origin: CGPoint, size: CGSize });

const CFArrayGetCount = CF.func('long CFArrayGetCount(void *arr)');
const CFArrayGetValueAtIndex = CF.func('void *CFArrayGetValueAtIndex(void *arr, long idx)');
const CFDictionaryGetValue = CF.func('void *CFDictionaryGetValue(void *dict, void *key)');
const CFNumberGetValue = CF.func('bool CFNumberGetValue(void *num, long type, _Out_ double *out)');
const CFNumberGetValueI64 = CF.func('CFNumberGetValue', 'bool', ['void *', 'long', koffi.out(koffi.pointer('int64_t'))]);
const CFStringCreateWithCString = CF.func('void *CFStringCreateWithCString(void *alloc, const char *s, uint32_t enc)');
const CFStringGetCString = CF.func('bool CFStringGetCString(void *s, _Out_ uint8_t *buf, long size, uint32_t enc)');
const CFRelease = CF.func('void CFRelease(void *ref)');

const CGWindowListCopyWindowInfo = CG.func('void *CGWindowListCopyWindowInfo(uint32_t option, uint32_t relativeTo)');
const CGRectMakeWithDictionaryRepresentation = CG.func('bool CGRectMakeWithDictionaryRepresentation(void *dict, _Out_ CGRect *rect)');

const UTF8 = 0x08000100;
const kCFNumberSInt64Type = 4;
const kCFNumberDoubleType = 13;
const key = (s) => CFStringCreateWithCString(null, s, UTF8);
const K = {
  number: key('kCGWindowNumber'),
  layer: key('kCGWindowLayer'),
  bounds: key('kCGWindowBounds'),
  pid: key('kCGWindowOwnerPID'),
  alpha: key('kCGWindowAlpha'),
  owner: key('kCGWindowOwnerName'),
};

const OPTION = (1 << 0) | (1 << 4); // OnScreenOnly | ExcludeDesktopElements
const i64 = [0];
const dbl = [0];
const rect = {};
const nameBuf = Buffer.alloc(256);
const IGNORED_OWNERS = new Set(['Window Server', 'Dock', 'Control Center', 'Notification Center', 'Spotlight', 'screencaptureui']);

function num(dict, k, asDouble) {
  const v = CFDictionaryGetValue(dict, k);
  if (!v) return null;
  if (asDouble) { CFNumberGetValue(v, kCFNumberDoubleType, dbl); return dbl[0]; }
  CFNumberGetValueI64(v, kCFNumberSInt64Type, i64);
  return Number(i64[0]);
}

function ownerName(dict) {
  const v = CFDictionaryGetValue(dict, K.owner);
  if (!v) return '';
  if (!CFStringGetCString(v, nameBuf, nameBuf.length, UTF8)) return '';
  const end = nameBuf.indexOf(0);
  return nameBuf.toString('utf8', 0, end < 0 ? nameBuf.length : end);
}

/**
 * Returns visible, normal app windows in front-to-back z-order, in global DIP/point coordinates
 * (origin top-left of the primary display, same space as Electron's `screen` module).
 */
function listWindows(excludePids) {
  const arr = CGWindowListCopyWindowInfo(OPTION, 0);
  if (!arr) return [];
  const out = [];
  try {
    const n = CFArrayGetCount(arr);
    for (let i = 0; i < n; i++) {
      const d = CFArrayGetValueAtIndex(arr, i);
      if (num(d, K.layer) !== 0) continue;
      const alpha = num(d, K.alpha, true);
      if (alpha !== null && alpha < 0.05) continue;
      const pid = num(d, K.pid);
      if (excludePids && excludePids.includes(pid)) continue;
      const b = CFDictionaryGetValue(d, K.bounds);
      if (!b || !CGRectMakeWithDictionaryRepresentation(b, rect)) continue;
      const w = rect.size.width, h = rect.size.height;
      if (w < 120 || h < 60) continue;
      const owner = ownerName(d);
      if (IGNORED_OWNERS.has(owner)) continue;
      out.push({ id: num(d, K.number), x: rect.origin.x, y: rect.origin.y, w, h, owner });
    }
  } finally {
    CFRelease(arr);
  }
  return out;
}

module.exports = { listWindows };

const CGEventCreate = CG.func('void *CGEventCreate(void *source)');
const CGEventGetLocation = CG.func('CGPoint CGEventGetLocation(void *event)');
function cursor() {
  const ev = CGEventCreate(null);
  if (!ev) return null;
  try { const p = CGEventGetLocation(ev); return { x: p.x, y: p.y }; } finally { CFRelease(ev); }
}
module.exports.cursor = cursor;
module.exports.physical = false;
