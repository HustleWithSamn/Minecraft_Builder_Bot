'use strict';

// Online learning for "where should I stand to place this block?".
// 1. Logistic regression (SGD) over stand-position features predicts success.
// 2. Per block kind, offsets that have worked before get a bonus.
// 3. A cell that keeps failing is skipped until the blocks around it change.
// Everything is learned from real placements and persisted as JSON. It changes
// the order in which choices are tried; it never overrides a safety check.
const fs = require('fs');
const path = require('path');
const { Vec3 } = require('vec3');

const FEATURES = 8;
const RATE = 0.05;
const DECAY = 0.001;
const MAX_CELLS = 5000;
const MAX_KINDS = 500;
const MAX_OFFSETS = 24;
const MAX_HATCHES_PER_SCOPE = 256;

const sigmoid = z => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

function features(target, stand, pathLength = 0, eyeHeight = 1.62) {
  const dx = stand.x - (target.x + 0.5), dy = stand.y - target.y, dz = stand.z - (target.z + 0.5);
  const horizontal = Math.hypot(dx, dz);
  const eye = Math.hypot(dx, stand.y + eyeHeight - (target.y + 0.5), dz);
  return [1, dy / 4, (dy * dy) / 16, horizontal / 4, eye / 5, Math.min(pathLength, 200) / 100,
    dy < 0 ? 1 : 0, horizontal < 0.5 ? 1 : 0];
}

const kindOf = step => `${step.block}|${step.properties?.facing || ''}|${step.properties?.half || step.properties?.type || ''}|${step.properties?.axis || ''}`;

class AccessLearner {
  constructor(file = null) {
    this.file = file;
    this.weights = new Array(FEATURES).fill(0);
    this.samples = 0;
    this.successes = 0;
    this.kinds = {};
    this.cells = {};
    this.strays = {}; // temporary supports still to be removed, per project
    this.hatches = {}; // opened own-block hatches to restore last, per project
    this.dirty = false;
    this._load();
  }

  _load() {
    if (!this.file) return;
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (Array.isArray(data.weights) && data.weights.length === FEATURES && data.weights.every(Number.isFinite)) this.weights = data.weights;
      this.samples = Number(data.samples) || 0;
      this.successes = Number(data.successes) || 0;
      if (data.kinds && typeof data.kinds === 'object') this.kinds = data.kinds;
      if (data.cells && typeof data.cells === 'object') this.cells = data.cells;
      if (data.strays && typeof data.strays === 'object') this.strays = data.strays;
      if (data.hatches && typeof data.hatches === 'object') this.hatches = data.hatches;
    } catch (_err) {
      // Missing or damaged memory starts fresh; it only affects ordering.
    }
  }

  save() {
    if (!this.file || !this.dirty) return false;
    const temp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify({ version: 1, weights: this.weights, samples: this.samples,
        successes: this.successes, kinds: this.kinds, cells: this.cells, strays: this.strays, hatches: this.hatches }));
      fs.renameSync(temp, this.file);
      this.dirty = false;
      return true;
    } catch (_err) {
      try { if (fs.existsSync(temp)) fs.unlinkSync(temp); } catch (_) {}
      return false;
    }
  }

  predict(vector) {
    return sigmoid(vector.reduce((sum, value, i) => sum + value * this.weights[i], 0));
  }

  offsetBonus(step, target, stand) {
    const known = this.kinds[kindOf(step)];
    if (!known) return 0;
    const offset = `${stand.x - target.x - 0.5},${stand.y - target.y},${stand.z - target.z - 0.5}`;
    const record = known[offset];
    // Laplace-smoothed success rate, centred so unknown offsets score zero.
    return record ? (record.ok + 1) / (record.ok + record.fail + 2) - 0.5 : 0;
  }

  /** Lower is better, matching ReachMap.findStand. */
  scorer(step, target) {
    return (stand, base, _eye, pathLength) => {
      const trust = Math.min(1, this.samples / 100);
      return base - trust * 4 * (this.predict(features(target, stand, pathLength)) - 0.5) - 3 * this.offsetBonus(step, target, stand);
    };
  }

  record(step, target, stand, ok, pathLength = 0) {
    if (!stand) return;
    const vector = features(target, stand, pathLength);
    const error = (ok ? 1 : 0) - this.predict(vector);
    this.weights = this.weights.map((w, i) => w + RATE * (error * vector[i] - DECAY * w));
    this.samples++;
    if (ok) this.successes++;
    const kind = kindOf(step);
    if (!this.kinds[kind] && Object.keys(this.kinds).length >= MAX_KINDS) return;
    const table = (this.kinds[kind] ||= {});
    const offset = `${stand.x - target.x - 0.5},${stand.y - target.y},${stand.z - target.z - 0.5}`;
    if (!table[offset] && Object.keys(table).length >= MAX_OFFSETS) {
      delete table[Object.keys(table).sort((a, b) => (table[a].ok - table[a].fail) - (table[b].ok - table[b].fail))[0]];
    }
    (table[offset] ||= { ok: 0, fail: 0 })[ok ? 'ok' : 'fail']++;
    this.dirty = true;
  }

  fingerprint(bot, target) {
    let text = '';
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 2; y++) for (let z = -1; z <= 1; z++) {
      text += `${bot.blockAt(new Vec3(target.x + x, target.y + y, target.z + z))?.stateId ?? bot.blockAt(new Vec3(target.x + x, target.y + y, target.z + z))?.name ?? '?'};`;
    }
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
    return hash;
  }

  noteFailure(bot, scope, target) {
    const key = `${scope}:${target.x},${target.y},${target.z}`, print = this.fingerprint(bot, target);
    const previous = this.cells[key];
    if (!previous && Object.keys(this.cells).length >= MAX_CELLS) {
      let oldestKey = null, oldestAt = Infinity;
      for (const [k, v] of Object.entries(this.cells)) {
        const at = Number(v?.at) || 0;
        if (at < oldestAt) { oldestAt = at; oldestKey = k; }
      }
      if (oldestKey !== null) delete this.cells[oldestKey];
    }
    this.cells[key] = { fails: previous?.print === print ? previous.fails + 1 : 1, print, at: Date.now() };
    this.dirty = true;
  }

  noteSuccess(scope, target) {
    const key = `${scope}:${target.x},${target.y},${target.z}`;
    if (this.cells[key]) { delete this.cells[key]; this.dirty = true; }
  }

  /** True while a repeatedly failing cell still has the same surroundings. */
  isHopeless(bot, scope, target, { minFails = 3, maxAgeMs = 6 * 3600 * 1000 } = {}) {
    const record = this.cells[`${scope}:${target.x},${target.y},${target.z}`];
    return Boolean(record && record.fails >= minFails && Date.now() - record.at < maxAgeMs &&
      record.print === this.fingerprint(bot, target));
  }

  addStray(scope, position) {
    const list = (this.strays[scope] ||= []), at = [position.x, position.y, position.z];
    if (!list.some(p => String(p) === String(at))) { list.push(at); this.dirty = true; }
  }

  straysFor(scope) {
    return (this.strays[scope] || []).map(([x, y, z]) => new Vec3(x, y, z));
  }

  clearStray(scope, position) {
    const list = this.strays[scope], at = String([position.x, position.y, position.z]);
    if (!list?.some(p => String(p) === at)) return;
    this.strays[scope] = list.filter(p => String(p) !== at);
    if (!this.strays[scope].length) delete this.strays[scope];
    this.dirty = true;
  }

  addHatch(scope, key) {
    const list = (this.hatches[scope] ||= []);
    if (list.includes(key)) return;
    if (list.length >= MAX_HATCHES_PER_SCOPE) list.shift();
    list.push(key);
    this.dirty = true;
  }

  hatchesFor(scope) {
    return Array.isArray(this.hatches[scope]) ? this.hatches[scope].slice() : [];
  }

  clearHatch(scope, key) {
    const list = this.hatches[scope];
    if (!list?.includes(key)) return;
    this.hatches[scope] = list.filter(k => k !== key);
    if (!this.hatches[scope].length) delete this.hatches[scope];
    this.dirty = true;
  }

  summary() {
    return { samples: this.samples, successRate: this.samples ? this.successes / this.samples : null,
      learnedKinds: Object.keys(this.kinds).length, rememberedFailures: Object.keys(this.cells).length, weights: this.weights.map(w => +w.toFixed(3)) };
  }
}

const shared = new Map();
function sharedLearner(file) {
  if (!file) return new AccessLearner(null);
  const resolved = path.resolve(file);
  if (!shared.has(resolved)) shared.set(resolved, new AccessLearner(resolved));
  return shared.get(resolved);
}

module.exports = { AccessLearner, sharedLearner, features, kindOf };
