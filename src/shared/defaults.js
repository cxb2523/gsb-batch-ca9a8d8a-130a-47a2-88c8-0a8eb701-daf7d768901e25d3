'use strict';
// Default user settings. Shared by main (persistence) and documented for the renderers.
module.exports = {
  enabled: true,
  snowfall: 0.42,          // 0..1 visual intensity of falling snow
  accumulation: 0.5,       // 0..1 how fast snow piles up on ledges
  wind: 0.3,               // 0..1
  plowIntervalMin: 60,     // the plow comes by every N minutes
  idleBoost: true,         // snow harder while you're away
  idleOnly: false,         // only snow while you're away
  idleThresholdMin: 2,
  backgroundSnow: true,    // a far layer of snow falling *behind* your windows, on the wallpaper
  frost: true,             // frost creeps into the screen corners while you're away / buried
  cursorInteraction: true, // the cursor swirls flakes and can brush snow off ledges
  shakeToShed: true,       // dragging/shaking a window shakes its snow off
  quality: process.platform === 'win32' ? 'balanced' : 'high', // high | balanced | battery
  launchAtLogin: false,
};
