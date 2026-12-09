// Pure-Node verification of the per-display coordinate math used by the overlay preload.
// Models a mixed-DPI dual-monitor setup and proves that converting a physical window rect through
// ITS OWN display's scale lands exactly on the window, while using the wrong display's scale (the
// old bug: dipToScreenRect(null, …)) leaves an offset.
let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
};

// Mirror of preload/overlay.js toLocal(), driven by a display descriptor { bounds, phys }.
function toLocal(display, x, y) {
  if (display.phys) {
    const s = display.phys.width / display.bounds.width;
    if (Number.isFinite(s) && s > 0) return { x: (x - display.phys.x) / s, y: (y - display.phys.y) / s, s };
  }
  return { x: x - display.bounds.x, y: y - display.bounds.y, s: 1 };
}

// Two monitors side by side. Primary is 100 % (96 DPI), secondary is 150 % (144 DPI).
// DIP layout: primary 1920x1080 at x=0; secondary 1920x1080 DIP at x=1920.
// Physical pixels: secondary is 1.5x, so its physical origin x = 2880 and size 2880x1620.
const primary = {
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  phys: { x: 0, y: 0, width: 1920, height: 1080 },
};
const secondary = {
  bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
  phys: { x: 2880, y: 0, width: 2880, height: 1620 },
};

console.log('mixed-DPI dual monitor: window lives on the secondary screen');
{
  // A window 500x400 DIP positioned 300 DIP from the secondary screen's left edge, 120 from top.
  const winDip = { x: 1920 + 300, y: 120, w: 500, h: 400 };
  // Native enumeration reports PHYSICAL pixels. On the 1.5x secondary that is:
  const winPhys = {
    x: secondary.phys.x + winDip.x * 1.5 - secondary.bounds.x * 1.5,
    y: 120 * 1.5,
    w: 500 * 1.5, h: 400 * 1.5,
  };
  // (equivalent to: phys origin + local DIP * scale)
  winPhys.x = secondary.phys.x + 300 * 1.5;

  // Correct path: convert with the SECONDARY display's own descriptor.
  const p = toLocal(secondary, winPhys.x, winPhys.y);
  const lw = winPhys.w / p.s, lh = winPhys.h / p.s;
  check('local origin matches the window DIP position on its screen',
    Math.abs(p.x - 300) < 1e-6 && Math.abs(p.y - 120) < 1e-6,
    `got (${p.x}, ${p.y}) expected (300, 120)`);
  check('local size is the DIP size, not physical pixels',
    Math.abs(lw - 500) < 1e-6 && Math.abs(lh - 400) < 1e-6, `got ${lw}x${lh}`);

  // The old behaviour, emulated: a null-window mapping that resolves against the PRIMARY display's
  // scale (1.0) but returns global physical coordinates. Feeding primary scale into a rect that was
  // actually on the 1.5x monitor shifts every ledge by the DPI/origin mismatch.
  const wrongScale = primary.phys.width / primary.bounds.width; // 1.0 instead of 1.5
  const badX = (winPhys.x - secondary.phys.x) / wrongScale;      // what the overlay would compute
  check('wrong-display scale reproduces the reported offset bug',
    Math.abs(badX - 300) > 100, `badX=${badX} vs expected 300 (offset ${badX - 300})`);
}

console.log('primary screen unaffected (1:1 scale)');
{
  const winPhys = { x: 400, y: 100, w: 750, h: 600 };
  const p = toLocal(primary, winPhys.x, winPhys.y);
  check('primary local coords exact', p.x === 400 && p.y === 100 && p.s === 1);
}

console.log('defensive fallback when phys descriptor is missing/invalid');
{
  const broken = { bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, phys: null };
  const p = toLocal(broken, 1920 + 300, 120);
  check('falls back to DIP bounds without NaN', Number.isFinite(p.x) && p.x === 300 && p.s === 1);
  const nan = { bounds: { x: 0, y: 0, width: 100, height: 100 }, phys: { x: 0, y: 0, width: 0, height: 0 } };
  const q = toLocal(nan, 50, 50);
  check('zero-scale phys rejected, no NaN produced', Number.isFinite(q.x) && q.x === 50);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
