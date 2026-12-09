# Level Switch ("New City") Architecture

This document describes how a city/level switch is performed so the world is
replaced without leaking the previous city, exposing an interactive
half-built state, or pointing the camera at a subject that no longer exists.

## Problem

The previous implementation rebuilt level state from a UI callback while the
`requestAnimationFrame` loop kept running:

- `GameEngine.loadLevel` reset `this.entities` but `main.js` then re-added a new
  player while the global `gameEngine.player` still referenced the previous one
  for at least one frame.
- `MapObject` instances kept a closure over their `LevelManager`, and entities
  remained linked in per-sector `thingList` chains, so an old world could stay
  reachable (memory growth across repeated switches).
- Frame-scoped renderer globals (`vissprites`, `validCount`, `floorPlane`,
  `ceilingPlane`, `traverseCount`) had no explicit reset at a switch boundary.
- There was no loading state, no input lock, and no validation that a camera
  subject still belonged to the world being rendered.

## Components

### `LevelTransition` (engine/leveltransition.js)

A small state machine:

```
IDLE ──request()──▶ LOADING ──beginConfirmation()──▶ READY ──noteFrameRendered() (last frame)──▶ IDLE
```

- `request()` is rejected unless IDLE, so overlapping switches (mashing N)
  cannot interleave two world builds.
- `inputLocked()` is true for LOADING and READY; the engine freezes `update()`
  and the key listeners discard events while it is locked.
- The loading indicator is shown on `request()` and hidden only after the new
  world has rendered the required confirmation frame(s).

### `LoadingIndicator` (engine/loadingindicator.js)

A DOM overlay created lazily and living outside the canvas. It swallows
pointer/keyboard events and is hidden only once the new world is drivable.

### `GameEngine.switchLevel` / `performWorldSwap`

The swap ordering is the core guarantee:

1. `transition.request()` → lock input, show overlay, clear held input.
2. `yieldToBrowser()` → let the overlay paint before synchronous work.
3. **Build the complete replacement world while the old world stays
   published.** The builder only constructs and returns
   `{ levelManager, collisionDetector, player, extraEntities, levelInfo }`; it
   never writes engine slots.
4. Only after the build succeeds: `teardownCurrentWorld()` (unlink entities,
   dispose the old manager, reset frame globals), then atomically assign the
   new world and bump `worldEpoch`.
5. `beginConfirmation()`; the next rendered frame(s) confirm the world and hide
   the overlay.

Because teardown happens only after a good build, a builder failure leaves the
previously published world fully intact and playable. No frame can observe a
half-built world: the synchronous build/swap runs between two rAF callbacks, so
any frame sees either the old complete world or the new complete world.

### World identity and stale-object rejection

Every entity is tagged with `worldEpoch` by `addEntity()`. `isEntityCurrent()`
returns true only for entities whose epoch matches the engine's current epoch.
The update and draw loops, BSP traversal, and sprite projection all skip
non-current entities. `GameEngine.setCameraSubject`/`reattachCamera` refuse a
subject that is not part of the current world, so the camera can never linger
on or be handed to a previous vehicle/player.

### Teardown and memory

- `MapObject.unlinkFromWorld()` removes the object from its sector's intrusive
  `thingList` and drops its `LevelManager` back-reference.
- `LevelManager.dispose()` nulls geometry/BSP/subsector references, clears
  sector thing lists, and empties wall-renderer scratch arrays.
- Shared, WAD-wide caches (`TextureManager`, `FlatManager`, sprite tables) are
  intentionally retained: they are session-level and reused by every city.
- Frame samples per level are bounded (`MAX_FRAME_SAMPLES_PER_LEVEL`), and
  per-frame `console.log` calls in the masked-wall path were removed so frame
  time does not drift upward over repeated switches.

## Camera-subject rules

The "director" only considers a subject when all hold:

- `gameEngine.isEntityCurrent(thing)` — it belongs to the published world;
- `!thing.removeFromWorld` — it has not left/died;
- it is linked into the sector currently being rendered
  (`thing.subsector.sector === sector`);
- its sprite definition resolves (`chooseSpriteLump` returns a usable lump).

A missing sprite frame or missing info definition now skips the subject
instead of dereferencing `undefined` and crashing the frame.

## Verification

`npm test` (zero-dependency Node harness in `test/`) loads every engine script
in `index.html` order inside a VM with a minimal DOM/canvas stub and asserts:

- transition re-entry gating and indicator timing;
- atomic publish, camera repoint, and old-world rejection;
- full entity removal/unlink and epoch tagging;
- input lock and clearing across a switch;
- no interactive intermediate state;
- camera refusal of foreign subjects;
- stale/unlinked subjects skipped by projection;
- frame-time regression budget (≤20%) across five switches and bounded sample
  storage;
- failed build keeps the previous world;
- frame-render globals reset on teardown;
- unknown thing types are skipped without poisoning later spawns.
