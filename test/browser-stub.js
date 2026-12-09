/**
 * Minimal browser globals required to load the engine's classic (non-module)
 * scripts in Node. Intentionally tiny: only what the code paths under test
 * touch. No external packages, so no node_modules is created in the repo.
 */

class FakeImageData {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = new Uint8ClampedArray(width * height * 4);
  }
}

class FakeContext2D {
  constructor() {
    this.canvas = { width: 320, height: 200 };
  }
  getImageData(x, y, w, h) {
    return new FakeImageData(w, h);
  }
  createImageData(w, h) {
    return new FakeImageData(w, h);
  }
  putImageData() {}
  clearRect() {}
  fillRect() {}
  fillText() {}
  getContext() {
    return this;
  }
}

class FakeCanvasElement {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.style = {};
    this.listeners = {};
    this._ctx = new FakeContext2D();
    this._ctx.canvas = this;
  }
  getContext() {
    return this._ctx;
  }
  addEventListener(type, handler) {
    (this.listeners[type] = this.listeners[type] || []).push(handler);
  }
  getBoundingClientRect() {
    return { left: 0, top: 0 };
  }
  dispatch(type, event) {
    (this.listeners[type] || []).forEach((h) => h(event));
  }
}

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.style = {};
    this.attributes = {};
    this.className = "";
    this.id = "";
    this.textContent = "";
    this.value = "";
    this.listeners = {};
  }
  appendChild(child) {
    this.children.push(child);
    child.parentNode = this;
    return child;
  }
  querySelector(selector) {
    const cls = selector.replace(".", "");
    return this.children.find((c) => c.className === cls) || null;
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  addEventListener(type, handler) {
    (this.listeners[type] = this.listeners[type] || []).push(handler);
  }
  dispatch(type, event) {
    (this.listeners[type] || []).forEach((h) => h(event));
  }
}

const elementsById = new Map();

function registerCanvas(id, width, height) {
  const el = new FakeCanvasElement(width, height);
  el.id = id;
  elementsById.set(id, el);
  return el;
}

function registerElement(id, el) {
  el.id = id;
  elementsById.set(id, el);
  return el;
}

const documentStub = {
  FakeElement,
  getElementById(id) {
    return elementsById.get(id) || null;
  },
  createElement(tagName) {
    return new FakeElement(tagName);
  },
  body: new FakeElement("body"),
};

const windowListeners = {};
const windowStub = {
  addEventListener(type, handler) {
    (windowListeners[type] = windowListeners[type] || []).push(handler);
  },
  dispatchEvent(type, event) {
    (windowListeners[type] || []).forEach((h) => h(event));
  },
};

let rafQueue = [];
let rafHandle = 0;
function requestAnimationFrameStub(cb) {
  rafQueue.push(cb);
  // Auto-pump on a microtask so code that awaits a rAF (the level-switch
  // overlay yield) resolves in Node without a real event loop driving frames.
  // The engine's own loop re-schedules one callback per flush; tests that
  // need determinism can also call flushAnimationFrames() explicitly.
  if (!rafHandle) {
    rafHandle = 1;
    Promise.resolve().then(() => {
      rafHandle = 0;
      flushAnimationFrames();
    });
  }
  return rafQueue.length;
}
function cancelAnimationFrameStub() {}
/**
 * Test helper: synchronously flush any pending rAF callbacks. Returns the
 * number of callbacks run.
 */
function flushAnimationFrames(now = 16) {
  const pending = rafQueue;
  rafQueue = [];
  pending.forEach((cb) => cb(now));
  return pending.length;
}
function pendingAnimationFrameCount() {
  return rafQueue.length;
}

function install() {
  globalThis.window = windowStub;
  globalThis.document = documentStub;
  globalThis.ImageData = FakeImageData;
  globalThis.requestAnimationFrame = requestAnimationFrameStub;
  globalThis.cancelAnimationFrame = cancelAnimationFrameStub;
  globalThis.performance = globalThis.performance || { now: () => 0 };
  globalThis.performance.memory = globalThis.performance.memory || {
    usedJSHeapSize: 1000,
  };
}

module.exports = {
  install,
  registerCanvas,
  registerElement,
  documentStub,
  windowStub,
  flushAnimationFrames,
  pendingAnimationFrameCount,
  FakeElement,
  FakeCanvasElement,
  elementsById,
};
