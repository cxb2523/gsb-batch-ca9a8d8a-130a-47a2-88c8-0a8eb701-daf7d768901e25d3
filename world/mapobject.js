class MapObject {
  constructor(x, y, z, type, levelManager) {
    Object.assign(this, { x, y, z, type, levelManager });

    let info = gameEngine.infoDefinitions[type];
    if (!info) {
      throw new Error(`MapObject: unknown thing type "${type}"`);
    }

    this.radius = info.radius;
    this.height = info.height;
    this.flags = info.flags;
    this.health = info.spawnhealth;

    this.angle;

    this.stateName = info.spawnstate;
    let state = gameEngine.states[this.stateName];

    this.state = state;
    this.sprite = state[0];
    this.frame = state[1];
    this.tics = state[2];

    levelManager.setThingPosition(this);

    this.floorz = this.subsector.sector.floorHeight;
    this.ceilingz = this.subsector.sector.ceilingHeight;

    if (z == ONFLOORZ) {
      this.z = this.floorz;
    } else if (z == ONCEILINGZ) {
      this.z = this.ceilingz - info.height;
    } else {
      this.z = z;
    }

    this.ticTimer = 0;

    // Intrusive sector linked-list pointers. Maintained while the object is
    // in the world and cleared on removal/teardown.
    this.sprev = this.sprev || null;
    this.snext = this.snext || null;
  }

  findState(stateName) {
    for (let key in gameEngine.states) {
      if (stateName == key) {
        let state = gameEngine.states[key];
        return state;
      }
    }
  }

  /**
   * Detach this object from its sector's intrusive linked list and release
   * its back-reference to the level. Used when the object leaves the world or
   * a level switch tears the whole city down, so the old graph can be
   * collected.
   */
  unlinkFromWorld() {
    if (this.sprev) {
      this.sprev.snext = this.snext;
    } else if (this.subsector && this.subsector.sector) {
      this.subsector.sector.thingList = this.snext;
    }
    if (this.snext) {
      this.snext.sprev = this.sprev;
    }
    this.sprev = null;
    this.snext = null;
    this.levelManager = null;
  }

  update() {
    // Objects from a previous world must never advance their state.
    if (!gameEngine.isEntityCurrent(this)) {
      return;
    }

    if (this.tics <= 0) {
      return;
    }
    this.ticTimer += gameEngine.clockTick;
    while (this.ticTimer >= 1 / 35) {
      this.ticTimer -= 1 / 35;
      this.tics--;
      if (this.tics <= 0) {
        this.changeState();
      }
    }
  }

  changeState() {
    const nextStateName = this.state[4];
    let state = gameEngine.states[nextStateName];

    if (!state) {
      // Missing terminal state: park the object instead of dereferencing
      // undefined and crashing the whole frame.
      this.tics = 0;
      return;
    }

    this.stateName = nextStateName;
    this.state = state;
    this.sprite = state[0];
    this.frame = state[1];
    this.tics = state[2];

    let actionName = this.state[3];
    if (actionName !== "NULL") {
      let fn = gameEngine.actions[actionName];
      if (typeof fn === "function") {
        fn(this);
      }
    }
  }

  draw(ctx) {}
}
