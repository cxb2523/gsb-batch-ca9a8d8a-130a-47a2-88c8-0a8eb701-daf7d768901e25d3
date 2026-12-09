'use strict';
// Tiny JSON store in userData. Writes are debounced and atomic (write tmp, rename).
const fs = require('fs');
const path = require('path');

class Store {
  constructor(file, defaults) {
    this.file = file;
    this.defaults = defaults;
    this.data = { ...defaults };
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.data = { ...defaults, ...raw };
    } catch { /* first run */ }
    this._timer = null;
  }
  get(key) { return this.data[key]; }
  set(key, value) {
    this.data[key] = value;
    this._schedule();
  }
  all() { return { ...this.data }; }
  _schedule() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.flush(), 250);
  }
  flush() {
    clearTimeout(this._timer);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('[store] write failed', e);
    }
  }
}

module.exports = { Store };
