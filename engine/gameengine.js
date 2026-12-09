/**
 * Number of fully-rendered frames the new world must produce before the
 * loading indicator is hidden and control is returned to the player.
 */
const TRANSITION_CONFIRM_FRAMES = 1;

/**
 * How many frame samples to retain per level visit for the frame-time
 * regression check. Bounded so repeated city switches cannot grow memory.
 */
const MAX_FRAME_SAMPLES_PER_LEVEL = 600;

class GameEngine {
  constructor(tickLength) {
    this.logic = new GameLogic(tickLength);

    // Entities belonging to the currently published world only.
    this.entities = [];

    // Information on the input
    this.click = null;
    this.mouse = null;
    this.wheel = null;
    this.keys = {};

    // World identity. Bumped on every successful level switch so stale
    // objects from a previous world can identify themselves.
    this.worldEpoch = 0;
    this.currentLevelInfo = null;

    // Camera subject. Always the player of the currently published world.
    this.player = null;

    // Transition state machine + loading overlay.
    this.transition = new LevelTransition();
    this.loadingIndicator = new LoadingIndicator();

    // Per-visit performance samples, keyed by level name. Bounded arrays.
    this.frameStats = new Map();
    this.currentFrameSamples = null;
    this.memorySamples = new Map();
  }

  init(context) {
    if (context) {
      this.context = context;
      this.canvas = context.canvas;
      this.ctx = context.ctx;
    }

    if (!this.canvas) {
      throw new Error("GameEngine.init: missing canvas");
    }
    if (!this.ctx) {
      throw new Error("GameEngine.init: missing ctx");
    }
    this.startInput();
  }

  start() {
    this.loop(performance.now());
  }

  startInput() {
    const getXandY = (e) => ({
      x: e.clientX - this.ctx.canvas.getBoundingClientRect().left,
      y: e.clientY - this.ctx.canvas.getBoundingClientRect().top,
    });

    this.ctx.canvas.addEventListener("mousemove", (e) => {
      this.mouse = getXandY(e);
    });

    this.ctx.canvas.addEventListener("click", (e) => {
      this.click = getXandY(e);
    });

    this.ctx.canvas.addEventListener("wheel", (e) => {
      e.preventDefault(); // Prevent Scrolling
      this.wheel = e;
    });

    this.ctx.canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault(); // Prevent Context Menu
      this.rightclick = getXandY(e);
    });

    this.ctx.canvas.addEventListener(
      "keydown",
      (event) => {
        // While a world is being swapped, never record keys: otherwise a key
        // held across the switch would immediately move the freshly spawned
        // player on its first interactive frame.
        if (this.transition.inputLocked()) {
          event.preventDefault();
          return;
        }
        this.keys[event.key] = true;
      },
    );
    this.ctx.canvas.addEventListener(
      "keyup",
      (event) => {
        if (this.transition.inputLocked()) {
          event.preventDefault();
          return;
        }
        this.keys[event.key] = false;
      },
    );
  }

  addEntity(entity) {
    entity.worldEpoch = this.worldEpoch;
    this.entities.push(entity);
  }

  /**
   * Entities from a previous world must never be updated or drawn. Every
   * entity is tagged with the epoch it was spawned in by addEntity(); this is
   * the guard used by the per-frame loops.
   */
  isEntityCurrent(entity) {
    return entity && entity.worldEpoch === this.worldEpoch;
  }

  draw() {
    // clear the canvas each frame
    this.canvas.clearCanvas();

    // Draw latest things first. Only entities owned by the published world
    // are considered; any stale reference that somehow survived teardown is
    // skipped rather than rendered on top of the new city.
    for (let i = this.entities.length - 1; i >= 0; i--) {
      const entity = this.entities[i];
      if (this.isEntityCurrent(entity)) {
        entity.draw(this.canvas, this);
      }
    }

    if (this.levelManager) {
      this.levelManager.draw();
    }

    this.canvas.updateCanvas();

    if (this.transition.noteFrameRendered()) {
      // The new world has produced its confirmed frame(s): it is now safe to
      // drive, so the loading indicator may disappear.
      this.loadingIndicator.hide();
      this.sampleMemory();
    }
  }

  update() {
    // World logic is frozen while a switch is in progress. The published
    // world keeps rendering (covered by the overlay) but nothing in it can
    // advance or accept interaction.
    if (this.transition.inputLocked()) {
      return;
    }

    const entitiesCount = this.entities.length;

    for (let i = 0; i < entitiesCount; i++) {
      let entity = this.entities[i];

      if (this.isEntityCurrent(entity) && !entity.removeFromWorld) {
        entity.update();
      }
    }

    for (let i = this.entities.length - 1; i >= 0; --i) {
      if (this.entities[i].removeFromWorld) {
        this.entities.splice(i, 1);
      }
    }
  }

  /**
   * Entry point for a city/level switch (the in-game "new city" action and the
   * level-select button both route here).
   *
   * The swap is synchronous once accepted, so no frame can ever observe a
   * partially built world: either the previous fully-working world is still
   * published, or the complete new world is. The overlay is shown first and
   * only hidden after the new world has rendered confirm frame(s).
   */
  async switchLevel(levelName, buildWorld) {
    if (!levelName || typeof buildWorld !== "function") {
      throw new Error("GameEngine.switchLevel: levelName and builder required");
    }

    if (!this.transition.request(levelName)) {
      // A switch is already running; ignore duplicate requests instead of
      // tearing the world down twice.
      return false;
    }

    // Drop all held inputs so they cannot bleed into the new world.
    this.keys = {};
    this.click = null;
    this.mouse = null;
    this.wheel = null;
    this.rightclick = null;

    this.loadingIndicator.show(levelName);

    // Let the browser paint the overlay before the synchronous build blocks
    // the main thread.
    await this.yieldToBrowser();

    try {
      this.performWorldSwap(levelName, buildWorld);
    } catch (error) {
      // The swap only publishes state at the very end after every object was
      // built, so on failure the previous world remains intact and playable.
      console.error(`Level switch to ${levelName} failed:`, error);
      this.transition.abort();
      this.loadingIndicator.hide();
      throw error;
    }

    // New world is fully built and published. Require confirmed frame(s)
    // before declaring it drivable.
    this.transition.beginConfirmation(TRANSITION_CONFIRM_FRAMES);
    return true;
  }

  /**
   * Build the new world, then tear down the old one and publish the
   * replacement atomically.
   *
   * Ordering matters: the replacement is fully constructed BEFORE the
   * published world is touched. If the builder throws or returns an
   * incomplete world, the currently published world is left completely
   * intact and playable (the transition's catch path then hides the overlay).
   * Nothing visible to the render loop changes until the final assignments,
   * so no frame can observe a half-built or empty intermediate world.
   */
  performWorldSwap(levelName, buildWorld) {
    // 1. Build the complete replacement world while the previous world stays
    //    published. The builder only creates objects and returns them; it
    //    never assigns into the engine's published slots.
    const built = buildWorld();

    if (
      !built ||
      !built.levelManager ||
      !built.collisionDetector ||
      !built.player
    ) {
      throw new Error(
        "GameEngine.performWorldSwap: builder returned an incomplete world",
      );
    }

    // 2. The new world is known-good, so detach every old-world object.
    //    Entities hold closures back to their LevelManager; clearing the list
    //    and their back-references lets the whole old world be collected
    //    instead of leaking across rounds.
    this.teardownCurrentWorld();

    // 3. Atomic publish of the complete replacement.
    this.worldEpoch++;
    this.currentLevelInfo = built.levelInfo;
    this.levelManager = built.levelManager;
    this.collisionDetector = built.collisionDetector;
    this.entities = [];
    this.player = built.player;
    this.addEntity(built.player);

    for (const entity of built.extraEntities || []) {
      this.addEntity(entity);
    }

    this.startFrameSamples(levelName);
  }

  /**
   * Release all references that keep a previous world alive.
   */
  teardownCurrentWorld() {
    if (this.player) {
      this.player.levelManager = null;
    }
    for (const entity of this.entities) {
      if (entity && typeof entity.unlinkFromWorld === "function") {
        entity.unlinkFromWorld();
      } else if (entity && "levelManager" in entity) {
        entity.levelManager = null;
      }
    }
    this.entities = [];
    this.player = null;

    if (this.levelManager && typeof this.levelManager.dispose === "function") {
      this.levelManager.dispose();
    }
    this.levelManager = null;
    this.collisionDetector = null;

    // Clear frame-scoped renderer globals so the first new-world frame starts
    // from a clean state.
    resetFrameRenderState();
  }

  /**
   * The camera may only follow a subject that belongs to the published world.
   * Used whenever control returns to the player (vehicle switch / manual
   * takeover) so the view snaps to the current subject immediately instead of
   * lingering on a previous one.
   */
  setCameraSubject(player) {
    if (!this.isEntityCurrent(player)) {
      throw new Error(
        "GameEngine.setCameraSubject: subject is not part of the current world",
      );
    }
    this.player = player;
    return this.player;
  }

  /**
   * Re-attach the camera/control to the active subject after the player leaves
   * a vehicle (car -> helicopter -> back) or hands control back from
   * autopilot. The follow target is refreshed synchronously, so the very next
   * rendered frame is already framed on the current vehicle rather than the
   * previous one.
   */
  reattachCamera() {
    if (!this.player || !this.isEntityCurrent(this.player)) {
      throw new Error(
        "GameEngine.reattachCamera: no valid subject in the current world",
      );
    }
    // Drop transient interaction state so stale references (a door or target
    // belonging to the previous vehicle context) cannot persist.
    if (typeof this.player.door !== "undefined") {
      this.player.door = null;
    }
    this.keys = {};
    return this.setCameraSubject(this.player);
  }

  loadLevel(levelData) {
    const dataObjects = this.setupLevelData(levelData);

    const textureMgr = this.context.assets.textureManager;
    const flatMgr = this.context.assets.flatManager;

    if (!textureMgr || !flatMgr) {
      throw new Error("GameEngine.loadLevel: missing texture/flat manager");
    }

    const levelManager = new LevelManager(
      levelData,
      dataObjects,
      textureMgr,
      flatMgr,
    );
    const collisionDetector = new CollisionDetection(
      dataObjects.linedefObjects,
      (x, y) => levelManager.pointInSubsector(x, y),
    );

    // Returned to the transition builder rather than published directly, so a
    // level load always goes through the atomic swap path.
    return { levelManager, collisionDetector, dataObjects };
  }

  initializePlayer(levels, scaleX, scaleY, minX, minY, levelManager) {
    const location = levels.things[0];
    const x = location.xPosition;
    const y = location.yPosition;
    const manager = levelManager || this.levelManager;
    const initialSubsector = manager.pointInSubsector(x, y);
    const initialFloorHeight = initialSubsector.sector.floorHeight;
    const heightAboveFloor = 41;

    return new Player(
      location,
      { minX: minX, minY: minY },
      { scaleX: scaleX, scaleY: scaleY },
      90,
      initialFloorHeight + heightAboveFloor,
    );
  }

  setupLevelData(levels) {
    const sectorObjects = buildSectors(levels.sectors);
    const sidedefObjects = buildSidedefs(levels.sidedefs, sectorObjects);
    const linedefObjects = buildLinedefs(
      levels.linedefs,
      levels.vertices,
      sidedefObjects,
    );
    const segObjects = buildSegs(levels.segs, levels.vertices, linedefObjects);
    const thingObjects = buildThings(levels.things);

    return {
      sectorObjects,
      sidedefObjects,
      linedefObjects,
      segObjects,
      thingObjects,
    };
  }

  loop() {
    const frameStart = performance.now();
    this.clockTick = this.logic.tick();
    // logic is updated first, then draw
    this.update();
    this.draw();
    this.recordFrameTime(performance.now() - frameStart);
    this.stopMain = requestAnimationFrame(this.loop.bind(this));
  }

  // ---------------------------------------------------------------------------
  // Frame-time / memory accounting for the repeated-switch regression check.
  // ---------------------------------------------------------------------------

  startFrameSamples(levelName) {
    if (!this.frameStats.has(levelName)) {
      this.frameStats.set(levelName, []);
    }
    this.currentFrameSamples = this.frameStats.get(levelName);
  }

  recordFrameTime(frameMs) {
    if (!this.currentFrameSamples) {
      return;
    }
    this.currentFrameSamples.push(frameMs);
    if (this.currentFrameSamples.length > MAX_FRAME_SAMPLES_PER_LEVEL) {
      this.currentFrameSamples.splice(
        0,
        this.currentFrameSamples.length - MAX_FRAME_SAMPLES_PER_LEVEL,
      );
    }
  }

  sampleMemory() {
    if (typeof performance !== "undefined" && performance.memory) {
      const levelName = this.currentLevelInfo
        ? this.currentLevelInfo.originalName
        : "unknown";
      this.memorySamples.set(levelName, performance.memory.usedJSHeapSize);
    }
  }

  /**
   * Average frame time over the most recent `count` frames of a level visit.
   */
  averageFrameTime(levelName, count = 120) {
    const samples = this.frameStats.get(levelName);
    if (!samples || samples.length === 0) {
      return null;
    }
    const window = samples.slice(-count);
    return window.reduce((sum, value) => sum + value, 0) / window.length;
  }

  /**
   * Regression check used after N repeated city switches: the final round's
   * average frame time must not exceed the first round's by more than
   * `maxGrowthRatio` (default 20%).
   */
  frameTimeRegression(firstLevel, lastLevel, maxGrowthRatio = 0.2) {
    const first = this.averageFrameTime(firstLevel);
    const last = this.averageFrameTime(lastLevel);
    if (first === null || last === null) {
      return null;
    }
    return {
      firstAvgMs: first,
      lastAvgMs: last,
      growthRatio: (last - first) / first,
      withinBudget: (last - first) / first <= maxGrowthRatio,
    };
  }

  yieldToBrowser() {
    return new Promise((resolve) => {
      // requestAnimationFrame fires immediately before the next paint, which
      // is enough for the overlay to become visible before synchronous work.
      requestAnimationFrame(() => resolve());
    });
  }
}
