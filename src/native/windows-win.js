'use strict';
// Windows window enumeration via user32/dwmapi, called through koffi.
// Returns rects in PHYSICAL pixels (Electron runs per-monitor DPI aware); the caller converts to DIP.
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const dwmapi = koffi.load('dwmapi.dll');

const RECT = koffi.struct('FL_RECT', { left: 'int32_t', top: 'int32_t', right: 'int32_t', bottom: 'int32_t' });
const POINT = koffi.struct('FL_POINT', { x: 'int32_t', y: 'int32_t' });
const HWND = koffi.pointer('FL_HWND', koffi.opaque());

const GetTopWindow = user32.func('GetTopWindow', HWND, [HWND]);
const GetWindow = user32.func('GetWindow', HWND, [HWND, 'uint32_t']);
const IsWindowVisible = user32.func('IsWindowVisible', 'int32_t', [HWND]);
const IsIconic = user32.func('IsIconic', 'int32_t', [HWND]);
const GetWindowLongW = user32.func('GetWindowLongW', 'int32_t', [HWND, 'int32_t']);
const GetWindowTextLengthW = user32.func('GetWindowTextLengthW', 'int32_t', [HWND]);
const GetWindowThreadProcessId = user32.func('GetWindowThreadProcessId', 'uint32_t', [HWND, koffi.out(koffi.pointer('uint32_t'))]);
const GetClassNameW = user32.func('GetClassNameW', 'int32_t', [HWND, 'void *', 'int32_t']);
const GetWindowRect = user32.func('GetWindowRect', 'int32_t', [HWND, koffi.out(koffi.pointer(RECT))]);
const GetCursorPos = user32.func('GetCursorPos', 'int32_t', [koffi.out(koffi.pointer(POINT))]);
const DwmGetWindowAttributeRect = dwmapi.func('DwmGetWindowAttribute', 'int32_t', [HWND, 'uint32_t', koffi.out(koffi.pointer(RECT)), 'uint32_t']);
const DwmGetWindowAttributeU32 = dwmapi.func('DwmGetWindowAttribute', 'int32_t', [HWND, 'uint32_t', koffi.out(koffi.pointer('uint32_t')), 'uint32_t']);

const GW_HWNDNEXT = 2;
const GWL_STYLE = -16;
const GWL_EXSTYLE = -20;
const WS_EX_TOOLWINDOW = 0x00000080;
const WS_EX_APPWINDOW = 0x00040000;
const WS_EX_TRANSPARENT = 0x00000020;
const WS_EX_NOACTIVATE = 0x08000000;
const WS_CHILD = 0x40000000;
const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
const DWMWA_CLOAKED = 14;

const IGNORED_CLASSES = new Set([
  'Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'NotifyIconOverflowWindow',
  'Windows.UI.Core.CoreWindow', 'XamlExplorerHostIslandWindow', 'TopLevelWindowForOverflowXamlIsland',
  'Xaml_WindowedPopupClass', 'ForegroundStaging', 'MultitaskingViewFrame', 'TaskListThumbnailWnd',
]);

const rect = {};
const u32 = [0];
const pidOut = [0];
const pt = {};
const classBuf = Buffer.alloc(512);

function className(h) {
  const n = GetClassNameW(h, classBuf, 256);
  return n > 0 ? classBuf.toString('utf16le', 0, n * 2) : '';
}

function listWindows(excludePids) {
  const out = [];
  let h = GetTopWindow(null);
  let guard = 0;
  while (h && guard++ < 4000) {
    const next = GetWindow(h, GW_HWNDNEXT);
    try {
      if (!IsWindowVisible(h) || IsIconic(h)) continue;
      const style = GetWindowLongW(h, GWL_STYLE);
      if (style & WS_CHILD) continue;
      const ex = GetWindowLongW(h, GWL_EXSTYLE);
      if ((ex & WS_EX_TOOLWINDOW) && !(ex & WS_EX_APPWINDOW)) continue;
      if (ex & WS_EX_TRANSPARENT) continue;
      if ((ex & WS_EX_NOACTIVATE) && !(ex & WS_EX_APPWINDOW)) continue;
      if (DwmGetWindowAttributeU32(h, DWMWA_CLOAKED, u32, 4) === 0 && u32[0] !== 0) continue;
      if (GetWindowTextLengthW(h) <= 0) continue;
      GetWindowThreadProcessId(h, pidOut);
      if (excludePids && excludePids.includes(pidOut[0])) continue;
      const cls = className(h);
      if (IGNORED_CLASSES.has(cls)) continue;
      let ok = DwmGetWindowAttributeRect(h, DWMWA_EXTENDED_FRAME_BOUNDS, rect, 16) === 0;
      if (!ok) ok = !!GetWindowRect(h, rect);
      if (!ok) continue;
      const w = rect.right - rect.left, hh = rect.bottom - rect.top;
      if (w < 120 || hh < 60) continue;
      out.push({ id: Number(koffi.address(h)), x: rect.left, y: rect.top, w, h: hh, owner: cls });
    } finally {
      h = next;
    }
  }
  return out;
}

function cursor() {
  if (!GetCursorPos(pt)) return null;
  return { x: pt.x, y: pt.y };
}

module.exports = { listWindows, cursor, physical: true };
