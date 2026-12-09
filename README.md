# Frostline

[![Website](https://img.shields.io/badge/Website-yorben.me-08090d?style=flat-square&logo=safari)](https://yorben.me/frostline/)
[![Homebrew](https://img.shields.io/badge/Homebrew-cask-FBB040?style=flat-square&logo=homebrew)](https://github.com/Yvsleyen00941/homebrew-tap)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-macOS%20·%20Windows-lightgrey?style=flat-square)](https://yorben.me/frostline/)

Snow piles up on your windows. A little red plow comes to clear it.

**Download v0.1.0:** [Windows installer](https://github.com/Yvsleyen00941/Frostline/releases/download/v0.1.0/Frostline-Windows-x64-Setup-v0.1.0.exe) · [Windows portable](https://github.com/Yvsleyen00941/Frostline/releases/download/v0.1.0/Frostline-Windows-x64-Portable-v0.1.0.exe) · [Mac (Apple silicon)](https://github.com/Yvsleyen00941/Frostline/releases/download/v0.1.0/Frostline-macOS-arm64-v0.1.0.dmg) · [Mac (Intel)](https://github.com/Yvsleyen00941/Frostline/releases/download/v0.1.0/Frostline-macOS-x64-v0.1.0.dmg) · free, no account

Frostline is a free, open-source snow app for Mac and Windows. It lets it snow on your desktop, for real. Flakes land on the top edge of every open window and pile up
into soft, lumpy drifts that hang over the edge. They slide off rounded corners, fly off when you fling a window
and get brushed away by your cursor. Every so often a small red snowplow pops onto each ledge, shoves the snow
along with its blade and dumps it over the side.

![A Mac desktop after a blizzard: deep rolling drifts along the bottom, snow on every window, and four snowplows at work](docs/plows.webp)

<sub>The windows in these pictures are a made-up desktop. The snow, the plows and the folder icons are Frostline's own.</sub>

This is version 0.1, the first public version, for macOS and Windows.

## Install

- **Mac:** download the `.dmg` for your Mac from [Releases](https://github.com/Yvsleyen00941/Frostline/releases/latest):
  `arm64` for Apple silicon, `x64` for Intel. Open it and drag Frostline to Applications.
- **Windows:** download `Frostline-Windows-x64-Setup-v0.1.0.exe` (installs per user, no admin needed) or the
  portable `.exe`, which runs without installing.
- **Homebrew:** `brew install --cask Yvsleyen00941/tap/frostline`

Frostline isn't notarized or code-signed. On a Mac, the first time, go to System Settings → Privacy & Security
and click Open Anyway. On Windows, SmartScreen may warn you: click More info → Run anyway. Frostline lives in
the menu bar (Mac) or the notification area (Windows) and has no Dock or taskbar icon.

Step by step: [snow on your Mac desktop](https://yorben.me/guides/snow-on-mac-desktop/) and
[snow on your Windows desktop](https://yorben.me/guides/snow-on-windows-desktop/).

Needs macOS 12 or later, or Windows 10/11 (x64). The Windows version is new and has had less testing than
the Mac one; if something looks off, please [open an issue](https://github.com/Yvsleyen00941/Frostline/issues).

## What it does

- **Snow on every window.** Each window's top edge has its own snow, simulated column by column: it settles
  at a natural angle, rounds over the front edge in scalloped lobes, glints in the light and casts a soft
  shadow. Snow on a window behind another one stays hidden behind it, the way it would.
- **It gets deeper over time,** and faster while you're away. Frost creeps in from the screen corners when
  you've been gone a while.
- **The plow.** Every hour (you choose: 15 minutes to 3 hours), or whenever you press *Send the plow*, a little
  red plow drives along every ledge. It pushes a real heap of snow, throws powder off the blade, puffs exhaust
  and shoves the pile over the end of the window, away from the windows below.
- **Bury my desktop.** A 20-second blizzard: the screen fills with snow, drifts pile up along the bottom
  and frost grows over the corners. Then the plows roll in, with a big one for the ground.
- **Play with it.** Swipe the cursor through the snow on a ledge and it flies off. Fling a window and its snow
  is thrown off. Flakes swirl around the cursor.
- **Clear and Snooze.** Melt everything away, or pause the snow for 15 minutes, an hour or until tomorrow.
- **Christmas folders.** Give folders a winter icon in eight styles: snowcap, fairy lights, gift wrap, cabin,
  frost, evergreen, candy cane and gingerbread. One click puts the original back.
- **Every display.** One snow layer per screen, following screens as they're plugged in and out.

| A quarter of an hour of snow | Bury my desktop |
|---|---|
| ![Windows with snow along their top edges, frost in the corners](docs/cozy.webp) | ![Deep drifts along the bottom of the screen during the blizzard](docs/blizzard.webp) |

The panel, from the snowflake in the menu bar: weather, folders and settings.

![The Frostline panel: Weather, Folders and Settings](docs/panel.webp)

## Smooth on purpose

Everything is drawn by WebGL2 in one transparent, click-through layer per display.

- The windows on screen are drawn into the depth buffer first, so snow behind a window is hidden with no
  per-pixel work.
- Snow drifts are triangle strips with their own shader: anti-aliased crust, blue shading toward the ledge,
  powdery grain, glints and a contact shadow.
- Flakes, clumps, powder, exhaust and the plows are instanced sprites from one texture atlas that Frostline
  paints itself at start-up. There are no image files to scale.
- Three layers of flakes: far ones fall behind your windows, the middle layer lands and builds the drifts,
  big soft near flakes only come out in a blizzard.

It runs at your display's full refresh rate (120 Hz on a MacBook Pro, with about 5,000 particles in a blizzard)
and goes to sleep when there's nothing left to draw. *Settings → Quality* has Balanced (60 fps) and Battery
(30 fps, half resolution) for older machines.

## Privacy

Frostline reads the position and size of open windows (CoreGraphics on the Mac, the Win32 window list and DWM
on Windows) so the snow knows where to land. It doesn't read window contents, doesn't need Screen Recording or
Accessibility permission and never goes online.

## Build it yourself

Needs Node.js 20 or later.

```bash
npm install
npm start          # run it
npm run dev        # with dev logging; the panel stays open
```

Installers go to `dist/`:

```bash
npm run prep:cross # native FFI binaries for every platform (only needed when cross-building)
npm run dist:mac   # .dmg for Apple silicon and Intel
npm run dist:win   # Windows installer + portable .exe (works from a Mac too)
```

| Part | Where |
|---|---|
| App shell, tray, panel, schedule | `src/main/main.js` |
| Window list (CoreGraphics / user32 + DWM, via [koffi](https://koffi.dev)) | `src/native/` |
| Overlay loop | `src/overlay/app.js` |
| Snow physics: ledges, angle of repose, shedding | `src/overlay/engine/roofs.js` |
| Particles | `src/overlay/engine/particles.js` |
| The plow | `src/overlay/engine/plow.js` |
| Renderer and shaders | `src/overlay/engine/renderer.js`, `gl.js` |
| Procedural textures (plow, flakes, crystals) | `src/overlay/engine/atlas.js` |
| Panel | `src/panel/` |
| Folder icons (`NSWorkspace` on the Mac, `desktop.ini` on Windows) | `src/main/folders.js`, `src/panel/folderArt.js` |

For working on the visuals, `dev/harness.html` runs the overlay in a browser over fake windows you can drag
(`python3 dev/serve.py 5318`, then open `http://localhost:5318/dev/harness.html`). In the console,
`__frost.command({type: 'bury'})` starts a blizzard and `__frost.advance(seconds)` fast-forwards. `npm run capture`
renders the pictures and the demo clip from `dev/showcase.html`.

## License

MIT. See [LICENSE](LICENSE).

Website: https://yorben.me/frostline/
