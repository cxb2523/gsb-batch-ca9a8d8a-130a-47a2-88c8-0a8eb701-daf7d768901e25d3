// Renders tray icons + app icons with the same vector code the app uses. Run: npx electron scripts/gen-assets.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 600, height: 600 });
  await win.loadFile(path.join(root, 'dev', 'assets.html'));
  let assets = null;
  for (let i = 0; i < 100 && !assets; i++) {
    assets = await win.webContents.executeJavaScript('window.__assets || null');
    if (!assets) await new Promise((r) => setTimeout(r, 100));
  }
  for (const [rel, url] of Object.entries(assets)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
    console.log('wrote', rel);
  }
  app.quit();
});
