'use strict';
// Platform switch for native window/cursor queries. Returns a no-op implementation when unavailable,
// so the overlay still snows (just without window ledges) rather than crashing.
let impl = null;
let error = null;
try {
  if (process.platform === 'darwin') impl = require('./windows-mac.js');
  else if (process.platform === 'win32') impl = require('./windows-win.js');
} catch (e) {
  error = e;
}
module.exports = impl || { listWindows: () => [], cursor: () => null, physical: false, error };
