/**
 * Loads every classic (non-ES-module) engine script, in the same order as
 * index.html, into one shared VM context so top-level `let/const/class`
 * declarations become shared globals exactly as they do in a browser.
 *
 * ES modules (main.js, uimanager.js, enginecontext.js, gameplay/actions.js)
 * are excluded; the tests drive the engine classes directly.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const stub = require("./browser-stub");

const REPO_ROOT = path.resolve(__dirname, "..");

const SCRIPT_ORDER = [
  "info.js",
  "doommode.js",
  "player.js",
  "spritedef.js",
  "spriteframe.js",
  "world/bsptraversal.js",
  "world/levelmanager.js",
  "world/subsector.js",
  "world/mapobject.js",
  "world/collisiondetection.js",
  "wad/flats.js",
  "wad/textures.js",
  "wad/readpalette.js",
  "wad/patchnames.js",
  "wad/buildlumps.js",
  "wad/levelparser.js",
  "wad/wadfilereader.js",
  "wad/wadparser.js",
  "utils/spritemanager.js",
  "utils/angle.js",
  "utils/colorgenerator.js",
  "utils/geometry.js",
  "utils/solidsegsmanager.js",
  "utils/texturemanager.js",
  "utils/flatmanager.js",
  "render/canvas.js",
  "render/wallrenderer.js",
  "engine/leveltransition.js",
  "engine/loadingindicator.js",
  "engine/gameengine.js",
  "engine/gamelogic.js",
  "canvasutils.js",
  "spritelump.js",
];

function loadEngine() {
  stub.install();
  stub.registerCanvas("myCanvas", 320, 200);
  stub.registerCanvas("debugCanvas", 320, 240);
  stub.registerElement("levels", new stub.FakeElement("select"));
  stub.registerElement("loadLevelBtn", new stub.FakeElement("button"));
  stub.registerElement("fileInput", new stub.FakeElement("input"));
  stub.registerElement("upload", new stub.FakeElement("div"));

  const sandbox = globalThis;
  const context = vm.createContext(sandbox);

  for (const relative of SCRIPT_ORDER) {
    const file = path.join(REPO_ROOT, relative);
    const code = fs.readFileSync(file, "utf8");
    try {
      vm.runInContext(code, context, { filename: relative });
    } catch (error) {
      throw new Error(`Failed loading ${relative}: ${error.message}`);
    }
  }

  return context;
}

module.exports = { loadEngine, REPO_ROOT };
