/**
 * Builds in-memory fake level data shaped exactly like LevelParser output and
 * the buildLumps object graph, so a full LevelManager/CollisionDetection/
 * Player/MapObject world can be constructed without a WAD file.
 *
 * Each fake city gets a unique coordinate space and thing set so tests can
 * prove that nothing from the previous city survives a switch.
 */

function makeLevelData(name, seed) {
  // Four vertices forming a square room; shifted per city so positions differ.
  const shift = seed * 10000;
  const vertices = [
    { x: shift + 0, y: 0 },
    { x: shift + 1000, y: 0 },
    { x: shift + 1000, y: 1000 },
    { x: shift + 0, y: 1000 },
  ];

  const sectors = [
    {
      floorHeight: 0,
      ceilingHeight: 256,
      floorTexture: "FLOOR0",
      ceilingTexture: "CEIL0",
      lightLevel: 200,
      specialType: 0,
      tag: 0,
    },
  ];

  const sidedefs = [
    {
      xOffset: 0,
      yOffset: 0,
      upperTextureName: "-",
      lowerTextureName: "-",
      middleTextureName: "WALL0",
      sector: 0,
    },
    {
      xOffset: 0,
      yOffset: 0,
      upperTextureName: "-",
      lowerTextureName: "-",
      middleTextureName: "WALL0",
      sector: 0,
    },
    {
      xOffset: 0,
      yOffset: 0,
      upperTextureName: "-",
      lowerTextureName: "-",
      middleTextureName: "WALL0",
      sector: 0,
    },
    {
      xOffset: 0,
      yOffset: 0,
      upperTextureName: "-",
      lowerTextureName: "-",
      middleTextureName: "WALL0",
      sector: 0,
    },
  ];

  const linedefs = [
    { startVertex: 0, endVertex: 1, flags: 1, specialType: 0, sectorTag: 0, rightSidedef: 0, leftSidedef: -1 },
    { startVertex: 1, endVertex: 2, flags: 1, specialType: 0, sectorTag: 0, rightSidedef: 1, leftSidedef: -1 },
    { startVertex: 2, endVertex: 3, flags: 1, specialType: 0, sectorTag: 0, rightSidedef: 2, leftSidedef: -1 },
    { startVertex: 3, endVertex: 0, flags: 1, specialType: 0, sectorTag: 0, rightSidedef: 3, leftSidedef: -1 },
  ];

  // Single subsector containing four segs around the square.
  const subsectors = [{ segCount: 4, firstSegNumber: 0 }];
  const segs = [
    { startingVertexNumber: 0, endingVertexNumber: 1, angle: 0, linedefNumber: 0, direction: 0, offset: 0 },
    { startingVertexNumber: 1, endingVertexNumber: 2, angle: 90, linedefNumber: 1, direction: 0, offset: 0 },
    { startingVertexNumber: 2, endingVertexNumber: 3, angle: 180, linedefNumber: 2, direction: 0, offset: 0 },
    { startingVertexNumber: 3, endingVertexNumber: 0, angle: 270, linedefNumber: 3, direction: 0, offset: 0 },
  ];

  // One BSP node whose root is marked as a subsector leaf (high bit set).
  const nodes = [
    {
      partitionLineX: shift + 500,
      partitionLineY: 500,
      changeInX: 0,
      changeInY: 1000,
      rightBoundingBox: { top: 1000, bottom: 0, left: shift, right: shift + 1000 },
      leftBoundingBox: { top: 1000, bottom: 0, left: shift, right: shift + 1000 },
      rightChild: 0xffff8000,
      leftChild: 0xffff8000,
    },
  ];

  // Player start (type 1) plus a few monster/prop types that map to
  // info_definitions used by the tests.
  const things = [
    { xPosition: shift + 500, yPosition: 500, direction: 0, type: 1, flag: 0 },
    { xPosition: shift + 200, yPosition: 200, direction: 0, type: 3004, flag: 0 },
    { xPosition: shift + 800, yPosition: 800, direction: 90, type: 3004, flag: 0 },
  ];

  return {
    name,
    vertices,
    linedefs,
    sidedefs,
    nodes,
    subsectors,
    segs,
    sectors,
    things,
    blocklists: [],
  };
}

/**
 * Minimal info definitions / states keyed to the thing types the fake level
 * spawns. Mirrors the shape consumed by MapObject.
 */
function makeGameplayData() {
  const infoDefinitions = {
    IMP: {
      doomednum: 3004,
      radius: 20,
      height: 56,
      flags: 0,
      spawnhealth: 60,
      spawnstate: "S_TROO_STND",
      seestate: "S_TROO_RUN1",
    },
  };

  const states = {
    S_TROO_STND: ["TROO", 0, 10, "NULL", "S_TROO_STND"],
    S_TROO_RUN1: ["TROO", 1, 5, "NULL", "S_TROO_STND"],
  };

  return { infoDefinitions, states };
}

module.exports = { makeLevelData, makeGameplayData };
