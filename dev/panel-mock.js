window.frost = (() => {
  const settings = { enabled: true, snowfall: 0.42, accumulation: 0.5, wind: 0.3, plowIntervalMin: 60, idleBoost: true, idleOnly: false, idleThresholdMin: 2, backgroundSnow: true, frost: true, cursorInteraction: true, shakeToShed: true, quality: 'high', launchAtLogin: false };
  const runtime = { active: true, enabled: true, snoozedUntil: 0, nextPlowAt: Date.now() + 42 * 60000 + 13000 };
  const folders = [{ path: '/Users/you/Pictures/Photos 2026', name: 'Photos 2026', styleId: 'snowcap', appliedAt: 3, exists: true }, { path: '/Users/you/Documents/Gifts', name: 'Gifts', styleId: 'gift', appliedAt: 2, exists: true }, { path: '/Users/you/Desktop/Cabin trip', name: 'Cabin trip', styleId: 'cabin', appliedAt: 1, exists: true }];
  const h = {};
  return {
    platform: new URLSearchParams(location.search).get('platform') || 'darwin',
    get: async () => ({ settings, runtime, platform: 'darwin', version: '0.1.0' }),
    stats: async () => ({ area: 52000, maxDepth: 186, flakes: 2431, plows: 0, fps: 120 }),
    set: (k, v) => { settings[k] = v; },
    action: (a, arg) => { console.log('action', a, arg); if (a === 'snooze') { runtime.snoozedUntil = Date.now() + 3600000; h['panel:state']({ settings, runtime }); } if (a === 'wake') { runtime.snoozedUntil = 0; h['panel:state']({ settings, runtime }); } },
    hide: () => {}, quit: () => {},
    on: (c, cb) => { h[c] = cb; },
    folders: { list: async () => folders, choose: async () => [], apply: async () => [], restore: async (p) => ({ ok: true }), restoreAll: async () => [], pathForFile: () => null },
  };
})();
