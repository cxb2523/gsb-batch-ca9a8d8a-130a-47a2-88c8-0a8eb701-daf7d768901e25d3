import { initDOM } from "../uimanager.js";

import { createActions } from "./gameplay/actions.js";
import { createEngineContext } from "./enginecontext.js";

let lumpData = null;
let patchNames = null;
let paletteField = null;
let textureField = null;
let fileCheck = null;

function onFileSelected(file) {
  // console.log("File selected in main:", file.name);
  fileCheck = file;
  initializeGameData(file);
}

function onLoadLevelClicked(levelName) {
  if (!fileCheck) {
    return;
  }
  loadLevel(levelName);
}

initDOM(onFileSelected, onLoadLevelClicked);

/**
 * The pool of cities the "new city" action cycles through. Order is fixed so
 * repeated switches are deterministic for the frame-time/memory regression
 * check.
 */
const CITY_LEVEL_NAMES = [
  "E1M1",
  "E1M2",
  "E1M3",
  "E1M4",
  "E1M5",
  "E1M6",
  "E1M7",
  "E1M8",
];

let cityCycleIndex = 0;

async function loadData(name) {
  const response = await fetch(name);
  if (!response.ok) {
    throw new Error(`HTTP error! status: ${response.status}`);
  }
  return response.json();
}

async function initializeGameData(file) {
  console.time("init_wad_total");

  const wadFileReader = new WADFileReader(file);
  const arrayBuffer = await wadFileReader.readFile();
  const wadParser = new WADParser(arrayBuffer);
  lumpData = await wadParser.parse();

  const { palette, texture } = setupTextureAndPalettes(lumpData);
  paletteField = palette;
  textureField = texture;
  patchNames = new PatchNames(lumpData, palette);

  // Setup texture managers
  textureManager = new TextureManager(
    texture.maptextures,
    palette.palettes[0],
    patchNames,
  );
  flatManager = new FlatManager(lumpData, palette.palettes[0]);

  const spriteNames = await loadData("sprite_names.json");

  spriteManager = new SpriteManager(lumpData, patchNames, spriteNames);

  const tickLength = 50;
  gameEngine = new GameEngine(tickLength);
  gameEngine.lumpData = lumpData;
  gameEngine.patchNames = patchNames;
  gameEngine.palette = paletteField;
  gameEngine.textures = textureField;

  if (spriteManager) {
    const { spriteWidth, spriteOffset, spriteTopOffset } =
      spriteManager.processSprites();
    gameEngine.spriteWidth = spriteWidth;
    gameEngine.spriteOffset = spriteOffset;
    gameEngine.spriteTopOffset = spriteTopOffset;
  }

  const infoDefinitions = await loadData("info_definitions.json");
  gameEngine.infoDefinitions = infoDefinitions;
  const states = await loadData("states.json");
  gameEngine.states = states;

  gameEngine.actions = createActions({ gameEngine, Geometry });

  // const uniqueActionNames = new Set();

  // for (const [key, value] of Object.entries(states)) {
  //   console.log(key, value);
  //   let action = value[3];
  //   if (!uniqueActionNames.has(action)) {
  //     uniqueActionNames.add(action);
  //   }
  // }

  const canvas = new Canvas("myCanvas");

  const engineContext = createEngineContext({
    canvas,
    ctx: canvas.ctx,
    assets: {
      lumpData,
      patchNames,
      palette: paletteField,
      textures: textureField,
      textureManager,
      flatManager,
      spriteManager,
      spriteWidth: gameEngine.spriteWidth,
      spriteOffset: gameEngine.spriteOffset,
      spriteTopOffset: gameEngine.spriteTopOffset,
    },
    gameplay: {
      infoDefinitions: gameEngine.infoDefinitions,
      states: gameEngine.states,
      actions: gameEngine.actions,
    },
  });


  gameEngine.init(engineContext);

  installNewCityHotkey();

  gameEngine.start();

  console.timeEnd("init_wad_total");
}

/**
 * Pressing N requests a fresh city. The request is routed through the same
 * atomic transition as the level-select button; the transition state machine
 * ignores presses while a switch is already underway, so mashing N cannot
 * interleave two world builds.
 */
function installNewCityHotkey() {
  window.addEventListener("keydown", (event) => {
    if (event.key !== "n" && event.key !== "N") {
      return;
    }
    if (!gameEngine || !gameEngine.transition.isIdle()) {
      return;
    }
    // Derive the next city from the currently published one rather than a
    // free-running counter, so a level chosen via the dropdown cannot make N
    // reload the same city.
    const currentName =
      gameEngine.currentLevelInfo &&
      gameEngine.currentLevelInfo.originalName;
    const currentIndex = CITY_LEVEL_NAMES.indexOf(currentName);
    const nextIndex =
      (currentIndex < 0 ? 0 : currentIndex + 1) % CITY_LEVEL_NAMES.length;
    cityCycleIndex = nextIndex;
    loadLevel(CITY_LEVEL_NAMES[nextIndex]);
  });
}

async function loadLevel(levelName) {
  if (!gameEngine) {
    return;
  }

  console.time(`load_level:${levelName}`);

  const levelParser = new LevelParser(lumpData);
  const levelData = levelParser.parse(levelName);
  const parsedLevelNum = parseLevelName(levelName);

  let vertices = levelData.vertices;
  let { maxX, minX, maxY, minY } = calculateMinMax(vertices);
  const { scaleX, scaleY } = calculateScale2D(maxX, minX, maxY, minY);

  // Everything below runs behind the loading overlay. The builder constructs
  // the complete replacement world but publishes nothing itself; the engine
  // performs the teardown + atomic publish in one synchronous step, so no
  // frame can ever observe a half-built, interactive intermediate state.
  const accepted = await gameEngine.switchLevel(levelName, () => {
    const { levelManager, collisionDetector } =
      gameEngine.loadLevel(levelData);

    const player = gameEngine.initializePlayer(
      levelData,
      scaleX,
      scaleY,
      minX,
      minY,
      levelManager,
    );

    // The camera subject is repointed inside the atomic publish; spawn the
    // new city's traffic/pedestrians/trains against the new manager only.
    const extraEntities = levelManager.loadThings();

    return {
      levelManager,
      collisionDetector,
      player,
      extraEntities,
      levelInfo: parsedLevelNum,
    };
  });

  if (accepted) {
    // Keep the dropdown in sync with the active city for UI consistency.
    const levelSelect = document.getElementById("levels");
    if (levelSelect) {
      levelSelect.value = levelName;
    }
    console.timeEnd(`load_level:${levelName}`);
  }
}

function setupTextureAndPalettes(lumpData) {
  const palette = new ReadPalette(lumpData);
  const texture = new Textures(lumpData);

  return { palette, texture };
}
