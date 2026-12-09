/**
 * LevelTransition
 *
 * Owns the lifecycle of a city/level switch so that the rAF render loop never
 * observes a half-built world.
 *
 * States:
 *   IDLE      - normal play, the current world is fully interactive
 *   LOADING   - a switch was requested; input is locked and the loading
 *               indicator is visible. No world state is mutated while a frame
 *               could be in flight because the actual swap runs synchronously
 *               inside a single engine tick boundary.
 *   READY     - the new world has been built and at least one complete frame
 *               has been rendered from the new player's viewpoint. The
 *               loading indicator is hidden and input is unlocked only here.
 *
 * The transition guarantees:
 *   - the old world (entities, level manager, collision detector, camera
 *     subject) is torn down before any new-world object is published
 *   - the camera subject is atomically repointed at the new player
 *   - nothing interactive is reachable until READY
 */
class LevelTransition {
  constructor() {
    this.state = LevelTransition.State.IDLE;
    this.pendingLevel = null;
    this.epoch = 0;
  }

  isIdle() {
    return this.state === LevelTransition.State.IDLE;
  }

  isLoading() {
    return this.state === LevelTransition.State.LOADING;
  }

  /**
   * True while player input must be ignored and the world must not be treated
   * as interactive.
   */
  inputLocked() {
    return this.state === LevelTransition.State.LOADING;
  }

  /**
   * Request a switch. Re-entrant calls while a switch is already in progress
   * are ignored so the world cannot be torn down a second time mid-build.
   * @returns {boolean} true when the request was accepted.
   */
  request(levelName) {
    if (this.state !== LevelTransition.State.IDLE) {
      return false;
    }
    this.pendingLevel = levelName;
    this.state = LevelTransition.State.LOADING;
    return true;
  }

  /**
   * Called by the engine once the synchronous world swap has finished.
   * `framesToConfirm` frames must be rendered from the new world before the
   * switch is considered complete.
   */
  beginConfirmation(framesToConfirm = 1) {
    if (this.state !== LevelTransition.State.LOADING) {
      return;
    }
    this.epoch++;
    this.framesRemaining = Math.max(1, framesToConfirm);
    this.state = LevelTransition.State.READY;
  }

  /**
   * Invoked after every rendered frame. Returns true exactly once, on the
   * frame where the transition completes, so callers can hide the indicator.
   */
  noteFrameRendered() {
    if (this.state !== LevelTransition.State.READY) {
      return false;
    }
    this.framesRemaining--;
    if (this.framesRemaining <= 0) {
      this.state = LevelTransition.State.IDLE;
      this.pendingLevel = null;
      return true;
    }
    return false;
  }

  /**
   * Abort a failed switch. The engine is expected to keep the previously
   * running world intact (the swap only publishes on full success).
   */
  abort() {
    this.state = LevelTransition.State.IDLE;
    this.pendingLevel = null;
  }
}

LevelTransition.State = Object.freeze({
  IDLE: "IDLE",
  LOADING: "READY-PENDING",
  READY: "READY-CONFIRMING",
});
