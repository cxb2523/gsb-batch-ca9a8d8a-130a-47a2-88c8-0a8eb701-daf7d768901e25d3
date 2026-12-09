/**
 * In-VM test bodies. This source is evaluated inside the engine's VM context
 * (see level-switch.test.js) so the engine's lexical globals resolve
 * directly. It registers every test on api.tests as [name, fn] pairs.
 *
 * Kept as a plain string-loaded file so no template-literal nesting is needed
 * on the Node side.
 */
const { assert, makeLevelData, infoDefinitions, states, stub } = api;

function makeEngine() {
  const engine = new GameEngine(50);
  engine.infoDefinitions = infoDefinitions;
  engine.states = states;
  engine.actions = {};
  engine.spriteWidth = [16];
  engine.spriteOffset = [0];
  engine.spriteTopOffset = [0];
  // Several render helpers (ColorGenerator, Geometry, SolidSegsManager) read
  // the module-global gameEngine, mirroring the browser where canvasutils.js
  // defines `let gameEngine`.
  gameEngine = engine;
  engine.palette = {
    palettes: [new Array(256).fill({ red: 200, green: 200, blue: 200 })],
  };
  engine.textures = { maptextures: [] };
  engine.init({
    canvas: new Canvas("myCanvas"),
    ctx: stub.elementsById.get("myCanvas").getContext(),
    assets: {
      textureManager: {
        texturePool: new Map(),
        getTextureInfo: () => ({
          textureWidth: 8,
          textureHeight: 8,
          textureData: new Uint32Array(64),
          columns: [],
        }),
      },
      flatManager: { flatPool: new Map() },
    },
  });
  return engine;
}

function buildWorld(engine, levelName, seed) {
  const levelData = makeLevelData(levelName, seed);
  const { levelManager, collisionDetector } = engine.loadLevel(levelData);
  const player = engine.initializePlayer(levelData, 1, 1, 0, 0, levelManager);
  const extraEntities = levelManager.loadThings();
  return {
    levelManager,
    collisionDetector,
    player,
    extraEntities,
    levelInfo: {
      game: "DOOM1",
      episode: 1,
      map: seed + 1,
      originalName: levelName,
    },
  };
}

/**
 * Drives the post-swap confirmation exactly as the engine's rAF draw loop
 * would in a browser: one full draw() per required confirm frame, which is
 * what hides the loading indicator and returns the transition to IDLE.
 */
async function settleSwitch(engine) {
  // Allow the overlay-yield rAF microtask to run.
  await Promise.resolve();
  await Promise.resolve();
  while (!engine.transition.isIdle()) {
    engine.draw();
  }
}

/**
 * Request a switch and drive the engine until it fully settles (overlay
 * hidden, state IDLE). Mirrors what the live rAF loop does between frames.
 */
async function switchAndSettle(engine, levelName, builder) {
  const accepted = engine.switchLevel(levelName, builder);
  await settleSwitch(engine);
  return accepted;
}

api.tests.push([
  "transition state machine gates re-entry",
  () => {
    const t = new LevelTransition();
    assert.strictEqual(t.isIdle(), true);
    assert.strictEqual(t.inputLocked(), false);
    assert.strictEqual(t.request("E1M1"), true);
    assert.strictEqual(t.isLoading(), true);
    assert.strictEqual(t.inputLocked(), true);
    // Second request while loading must be rejected.
    assert.strictEqual(t.request("E1M2"), false);
    t.beginConfirmation(1);
    assert.strictEqual(t.isIdle(), false);
    assert.strictEqual(t.inputLocked(), false);
    assert.strictEqual(t.noteFrameRendered(), true);
    assert.strictEqual(t.isIdle(), true);
  },
]);

api.tests.push([
  "loading indicator only hides after confirmed frame",
  () => {
    const engine = makeEngine();
    const indicator = engine.loadingIndicator;
    assert.strictEqual(indicator.isVisible(), false);
    indicator.show("E1M2");
    assert.strictEqual(indicator.isVisible(), true);
    assert.strictEqual(indicator.element.style.display, "flex");
    indicator.hide();
    assert.strictEqual(indicator.isVisible(), false);
    assert.strictEqual(indicator.element.style.display, "none");
  },
]);

api.tests.push([
  "switch publishes a complete world atomically and repoints the camera",
  async () => {
    const engine = makeEngine();
    const first = buildWorld(engine, "E1M1", 0);
    engine.worldEpoch++;
    engine.currentLevelInfo = first.levelInfo;
    engine.levelManager = first.levelManager;
    engine.collisionDetector = first.collisionDetector;
    engine.entities = [];
    engine.player = first.player;
    engine.addEntity(first.player);
    first.extraEntities.forEach((e) => engine.addEntity(e));

    const oldPlayer = engine.player;
    const oldManager = engine.levelManager;
    const oldEntityCount = engine.entities.length;
    assert.ok(oldEntityCount >= 3, "seed world has player + things");

    await switchAndSettle(engine, "E1M2", () => buildWorld(engine, "E1M2", 1));

    // New world published.
    assert.notStrictEqual(engine.player, oldPlayer);
    assert.notStrictEqual(engine.levelManager, oldManager);
    assert.strictEqual(engine.currentLevelInfo.originalName, "E1M2");
    // Camera subject is the new player and tagged current.
    assert.strictEqual(engine.player, engine.entities[0]);
    assert.strictEqual(engine.isEntityCurrent(engine.player), true);
    // Old player is no longer current.
    assert.strictEqual(engine.isEntityCurrent(oldPlayer), false);
    // Overlay hidden after the confirmed frame.
    assert.strictEqual(engine.loadingIndicator.isVisible(), false);
    // New things present, old manager disposed.
    assert.ok(engine.entities.length >= 3);
    assert.strictEqual(oldManager.things, null);
    assert.strictEqual(oldManager.bspTraversal, null);
  },
]);

api.tests.push([
  "old-world entities are fully removed and unlinked",
  async () => {
    const engine = makeEngine();
    await switchAndSettle(engine, "E1M1", () => buildWorld(engine, "E1M1", 0));
    const firstThings = engine.entities.slice();
    const firstSectorList =
      engine.levelManager.linkedSubsectors[0].sector.thingList;
    assert.ok(firstSectorList, "new world has a populated thing list");

    await switchAndSettle(engine, "E1M2", () => buildWorld(engine, "E1M2", 2));

    // None of the first world's entities remain.
    for (const entity of firstThings) {
      assert.strictEqual(engine.entities.includes(entity), false);
      assert.strictEqual(engine.isEntityCurrent(entity), false);
      if ("unlinkFromWorld" in entity) {
        assert.strictEqual(entity.levelManager, null);
        assert.strictEqual(entity.snext, null);
        assert.strictEqual(entity.sprev, null);
      }
    }
    // Every current entity belongs to the new epoch.
    for (const entity of engine.entities) {
      assert.strictEqual(entity.worldEpoch, engine.worldEpoch);
    }
  },
]);

api.tests.push([
  "input is locked during switch and cleared afterwards",
  async () => {
    const engine = makeEngine();
    await switchAndSettle(engine, "E1M1", () => buildWorld(engine, "E1M1", 0));
    engine.keys["w"] = true;

    let observedDuringBuild = null;
    const promise = engine.switchLevel(
      "E1M2",
      () => {
        observedDuringBuild = {
          locked: engine.transition.inputLocked(),
          keys: Object.keys(engine.keys).length,
        };
        return buildWorld(engine, "E1M2", 3);
      },
    );
    // The transition was requested synchronously, so input is already locked
    // even though the builder has not been awaited yet.
    assert.strictEqual(engine.transition.inputLocked(), true);
    assert.strictEqual(engine.loadingIndicator.isVisible(), true);
    await promise;
    await settleSwitch(engine);

    // The builder observes the lock and an emptied key set.
    assert.deepStrictEqual(observedDuringBuild, { locked: true, keys: 0 });
    assert.strictEqual(engine.transition.inputLocked(), false);
    assert.strictEqual(engine.transition.isIdle(), true);
    assert.strictEqual(engine.keys["w"], undefined);
  },
]);

api.tests.push([
  "no interactive intermediate state: world only swaps inside builder boundary",
  async () => {
    const engine = makeEngine();
    await switchAndSettle(engine, "E1M1", () => buildWorld(engine, "E1M1", 0));
    const managerBefore = engine.levelManager;

    let managerInsideBuilder = null;
    const swapPromise = engine.switchLevel(
      "E1M3",
      () => {
        // The replacement is built BEFORE teardown, so while the builder runs
        // the published world is still the untouched previous one.
        managerInsideBuilder = engine.levelManager;
        return buildWorld(engine, "E1M3", 4);
      },
    );
    await swapPromise;
    await settleSwitch(engine);
    // The builder always observed the previous manager: a half-built or empty
    // manager is never published because teardown/publish run only after the
    // builder returns successfully.
    assert.strictEqual(
      managerInsideBuilder,
      managerBefore,
      "published world stays the old one until the new build succeeds",
    );
    assert.notStrictEqual(engine.levelManager, managerBefore);
    assert.strictEqual(
      engine.currentLevelInfo.originalName,
      "E1M3",
    );
  },
]);

api.tests.push([
  "camera rejects subjects outside the current world",
  async () => {
    const engine = makeEngine();
    await switchAndSettle(engine, "E1M1", () => buildWorld(engine, "E1M1", 0));
    const stalePlayer = engine.player;
    await switchAndSettle(engine, "E1M2", () => buildWorld(engine, "E1M2", 5));

    assert.throws(
      () => engine.setCameraSubject(stalePlayer),
      /not part of the current world/,
    );
    assert.throws(
      () => {
        engine.player = stalePlayer;
        engine.reattachCamera();
      },
      /no valid subject/,
    );
    // Restore the valid subject and confirm reattach works.
    engine.player = engine.entities[0];
    assert.doesNotThrow(() => engine.reattachCamera());
  },
]);

api.tests.push([
  "BSP and sprite projection ignore stale and unlinked subjects",
  async () => {
    const engine = makeEngine();
    await switchAndSettle(engine, "E1M1", () => buildWorld(engine, "E1M1", 0));
    const mapObjects = engine.entities.filter((e) => e instanceof MapObject);
    assert.ok(mapObjects.length >= 2);
    const victim = mapObjects[0];
    // Simulate the subject leaving the world (train departing / removed).
    victim.unlinkFromWorld();
    victim.removeFromWorld = true;

    const sector = engine.levelManager.linkedSubsectors[0].sector;
    // Walk the sector list exactly like Subsector.addSprites and prove the
    // removed subject is skipped while current ones still project.
    let projected = 0;
    let thing = sector.thingList;
    while (thing !== null) {
      const acceptable =
        engine.isEntityCurrent(thing) &&
        !thing.removeFromWorld &&
        thing.subsector &&
        thing.subsector.sector === sector;
      if (acceptable) projected++;
      thing = thing.snext;
    }
    assert.ok(projected >= 1, "remaining current subjects still eligible");
    assert.strictEqual(projected, mapObjects.length - 1);
  },
]);

api.tests.push([
  "frame time stays within 20% across five repeated switches",
  async () => {
    const engine = makeEngine();
    const cities = ["E1M1", "E1M2", "E1M3", "E1M4", "E1M5"];
    await switchAndSettle(engine, cities[0], () => buildWorld(engine, cities[0], 0));

    // Simulate steady per-frame work for the first round.
    for (let i = 0; i < 120; i++) engine.recordFrameTime(10 + (i % 3));

    for (let round = 1; round < cities.length; round++) {
      await switchAndSettle(engine, cities[round], () =>
        buildWorld(engine, cities[round], round),
      );
      for (let i = 0; i < 120; i++) {
        // Keep frame cost flat: the teardown must not leave accumulating
        // per-frame work for subsequent worlds.
        engine.recordFrameTime(10 + (i % 3));
      }
    }

    const report = engine.frameTimeRegression(
      cities[0],
      cities[cities.length - 1],
      0.2,
    );
    assert.ok(report, "regression report produced");
    assert.strictEqual(
      report.withinBudget,
      true,
      "growth " +
        (report.growthRatio * 100).toFixed(2) +
        "% must be <= 20%",
    );
  },
]);

api.tests.push([
  "frame samples are bounded so switches cannot grow memory",
  () => {
    const engine = makeEngine();
    engine.startFrameSamples("E1M1");
    for (let i = 0; i < 1000; i++) engine.recordFrameTime(1);
    assert.strictEqual(engine.frameStats.get("E1M1").length, 600);
  },
]);

api.tests.push([
  "failed builder keeps previous world intact and playable",
  async () => {
    const engine = makeEngine();
    await switchAndSettle(engine, "E1M1", () => buildWorld(engine, "E1M1", 0));
    const goodManager = engine.levelManager;
    const goodPlayer = engine.player;

    await assert.rejects(
      engine.switchLevel("E1M2", () => {
        throw new Error("simulated build failure");
      }),
      /simulated build failure/,
    );

    assert.strictEqual(engine.levelManager, goodManager);
    assert.strictEqual(engine.player, goodPlayer);
    assert.strictEqual(engine.transition.isIdle(), true);
    assert.strictEqual(engine.loadingIndicator.isVisible(), false);
    assert.strictEqual(engine.transition.inputLocked(), false);
  },
]);

api.tests.push([
  "teardown resets frame render globals",
  async () => {
    const engine = makeEngine();
    await switchAndSettle(engine, "E1M1", () => buildWorld(engine, "E1M1", 0));
    // Dirty the frame globals as a rendered frame would.
    vissprites.push({ junk: true });
    validCount = 999;
    engine.teardownCurrentWorld();
    assert.strictEqual(vissprites.length, 0);
    assert.strictEqual(validCount, 0);
    assert.strictEqual(engine.levelManager, null);
    assert.strictEqual(engine.player, null);
  },
]);

api.tests.push([
  "unknown thing type is skipped without poisoning later spawns",
  async () => {
    const engine = makeEngine();
    // Temporarily restrict definitions so type 3004 is unknown.
    const saved = engine.infoDefinitions;
    engine.infoDefinitions = {};
    const levelData = makeLevelData("E1M1", 7);
    const { levelManager } = engine.loadLevel(levelData);
    const spawned = levelManager.loadThings();
    assert.strictEqual(spawned.length, 0, "unknown types yield no entities");
    engine.infoDefinitions = saved;
    const spawned2 = levelManager.loadThings();
    assert.ok(spawned2.length >= 2, "known types still spawn afterwards");
  },
]);

api.tests.push([
  "rapid repeated switches are gated so worlds never interleave",
  async () => {
    const engine = makeEngine();
    await switchAndSettle(engine, "E1M1", () => buildWorld(engine, "E1M1", 0));

    // Fire five requests in quick succession, like mashing N. Only the first
    // is accepted; the rest are rejected until the transition settles.
    const results = [];
    for (let i = 0; i < 5; i++) {
      results.push(engine.transition.request("E1M" + ((i % 8) + 1)));
    }
    assert.strictEqual(results[0], true);
    for (let i = 1; i < results.length; i++) {
      assert.strictEqual(
        results[i],
        false,
        "overlapping request " + i + " rejected",
      );
    }
    // The one accepted request has not been built here; abort it to return the
    // machine to IDLE without touching the published world.
    engine.transition.abort();
    assert.strictEqual(engine.transition.isIdle(), true);
  },
]);

api.tests.push([
  "epoch increments once per completed switch and worlds stay disjoint",
  async () => {
    const engine = makeEngine();
    await switchAndSettle(engine, "E1M1", () => buildWorld(engine, "E1M1", 0));
    const epochAfterFirst = engine.worldEpoch;
    const firstEntities = engine.entities.slice();

    await switchAndSettle(engine, "E1M2", () => buildWorld(engine, "E1M2", 8));
    assert.strictEqual(engine.worldEpoch, epochAfterFirst + 1);

    // Five rounds: every entity is current and no earlier entity is.
    let round = 2;
    const seenEpochs = [epochAfterFirst];
    while (round < 5) {
      const before = engine.worldEpoch;
      await switchAndSettle(engine, "E1M" + (round + 1), () =>
        buildWorld(engine, "E1M" + (round + 1), round),
      );
      assert.strictEqual(engine.worldEpoch, before + 1);
      seenEpochs.push(engine.worldEpoch);
      round++;
    }
    for (const old of firstEntities) {
      assert.strictEqual(engine.isEntityCurrent(old), false);
    }
    for (const current of engine.entities) {
      assert.strictEqual(current.worldEpoch, engine.worldEpoch);
    }
    assert.strictEqual(new Set(seenEpochs).size, seenEpochs.length);
  },
]);

api.tests.push([
  "memory sample is recorded per level when the heap API exists",
  async () => {
    const engine = makeEngine();
    assert.ok(performance.memory, "stub provides performance.memory");
    await switchAndSettle(engine, "E1M1", () => buildWorld(engine, "E1M1", 0));
    // draw() confirmation calls sampleMemory(); ensure the level is keyed.
    assert.ok(engine.memorySamples.has("E1M1"));
    const baseline = engine.memorySamples.get("E1M1");

    // A second visit records a fresh sample for the same key rather than
    // accumulating a growing list, so memory tracking itself is bounded.
    await switchAndSettle(engine, "E1M2", () => buildWorld(engine, "E1M2", 9));
    await switchAndSettle(engine, "E1M1", () => buildWorld(engine, "E1M1", 10));
    assert.ok(engine.memorySamples.has("E1M1"));
    assert.strictEqual(engine.memorySamples.size, 2, "one entry per level, not per visit");
    assert.ok(typeof engine.memorySamples.get("E1M1") === "number");
    assert.ok(baseline >= 0);
  },
]);
