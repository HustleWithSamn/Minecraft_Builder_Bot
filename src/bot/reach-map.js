'use strict';

// One breadth-first flood of the free space around a build answers, for every
// pending cell at once: can the bot stand somewhere that reaches it, and by
// which route? This replaces per-candidate A* searches that exhausted their time
// budget on sealed cells.
const { Vec3 } = require('vec3');

const STEPS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]; // y steps are half blocks

class ReachMap {
  /** bounds are inclusive block coordinates. clearBody/clearSegment come from creative.js. */
  constructor(bot, bounds, { clearBody, clearSegment, maxNodes = 600000 }) {
    this.bot = bot;
    this.clearBody = clearBody;
    this.clearSegment = clearSegment;
    this.min = new Vec3(Math.floor(bounds.minX), Math.floor(bounds.minY), Math.floor(bounds.minZ));
    this.w = Math.floor(bounds.maxX) - this.min.x + 1;
    this.h = (Math.floor(bounds.maxY) - this.min.y + 1) * 2;
    this.l = Math.floor(bounds.maxZ) - this.min.z + 1;
    this.size = this.w * this.h * this.l;
    if (!(this.size > 0 && this.size <= maxNodes)) throw new Error(`Reach map volume ${this.size} is out of range.`);
    this.dist = new Int32Array(this.size).fill(-1);
    this.parent = new Int32Array(this.size).fill(-1);
    this.open = new Int8Array(this.size); // 0 unknown, 1 clear, -1 blocked
    this.surfaceY = new Float64Array(this.size).fill(NaN);
    this.reached = 0;
    this.escaped = false;
    this.builtAt = Date.now();
    this.changes = 0;
  }

  index(p) {
    const x = Math.floor(p.x) - this.min.x, y = Math.floor((p.y - this.min.y) * 2+1e-6), z = Math.floor(p.z) - this.min.z;
    if (x < 0 || y < 0 || z < 0 || x >= this.w || y >= this.h || z >= this.l) return -1;
    return x + this.w * (z + this.l * y);
  }

  point(i) {
    const x = i % this.w, z = Math.floor(i / this.w) % this.l, y = Math.floor(i / (this.w * this.l));
    const p=new Vec3(this.min.x+x+0.5,this.min.y+y/2,this.min.z+z+0.5);
    if(Number.isNaN(this.surfaceY[i])){
      let top=p.y;
      for(const by of [Math.floor(p.y)-1,Math.floor(p.y)]){
        const b=this.bot.blockAt(new Vec3(Math.floor(p.x),by,Math.floor(p.z)));
        for(const s of b?.shapes||(b?.boundingBox==='block'?[[0,0,0,1,1,1]]:[])){
          const height=by+s[4];
          if(s[0]<0.8&&s[3]>0.2&&s[2]<0.8&&s[5]>0.2&&height>top&&height<p.y+0.5-1e-6)top=height;
        }
      }
      this.surfaceY[i]=top;
    }
    p.y=this.surfaceY[i];return p;
  }

  isClear(i, p) {
    if (this.open[i] === 0) this.open[i] = this.clearBody(this.bot, p) ? 1 : -1;
    return this.open[i] === 1;
  }

  /** The same bot, reading each block once. Valid only while the world cannot change. */
  snapshotView() {
    const bot = this.bot, cache = new Map(), view = Object.create(bot);
    view.blockAt = p => {
      const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
      const key = ((x - this.min.x + 64) * 4096 + (z - this.min.z + 64)) * 4096 + (y + 2048);
      let block = cache.get(key);
      if (block === undefined) cache.set(key, block = bot.blockAt(p));
      return block;
    };
    return view;
  }

  flood(from, { deadlineAt = Infinity, abortSignal = null } = {}) {
    const live = this.bot;
    // A flood is synchronous, so one read per block is enough.
    this.bot = this.snapshotView();
    try { return this.floodFrom(from, { deadlineAt, abortSignal }); } finally { this.bot = live; }
  }

  floodFrom(from, { deadlineAt = Infinity, abortSignal = null } = {}) {
    const checkBudget = () => {
      if (abortSignal?.aborted) throw Object.assign(new Error('Reach survey cancelled.'), { code: 'CANCELLED' });
      if (Date.now() >= deadlineAt) throw Object.assign(new Error('Reach survey exceeded its time budget.'), { code: 'FLIGHT_TIMEOUT' });
    };
    checkBudget();
    const queue = new Int32Array(this.size);
    let head = 0, tail = 0;
    const base = new Vec3(Math.floor(from.x) + 0.5, Math.round(from.y * 2) / 2, Math.floor(from.z) + 0.5);
    // The bot is rarely exactly on a grid node; seed every node it can slide to.
    for (const dy of [0, 0.5, -0.5, 1, -1]) for (const dx of [0, 1, -1]) for (const dz of [0, 1, -1]) {
      const grid = base.offset(dx, dy, dz), i = this.index(grid);
      const p=i>=0?this.point(i):grid;
      if (i < 0 || this.dist[i] >= 0 || !this.isClear(i, p) || !this.clearSegment(this.bot, from, p)) continue;
      this.dist[i] = 0;
      queue[tail++] = i;
    }
    while (head < tail) {
      if ((head & 255) === 0) checkBudget();
      const i = queue[head++], p = this.point(i);
      const x = i % this.w, z = Math.floor(i / this.w) % this.l, y = Math.floor(i / (this.w * this.l));
      if (x === 0 || z === 0 || x === this.w - 1 || z === this.l - 1 || y === this.h - 1) this.escaped = true;
      for (const [sx, sy, sz] of STEPS) {
        const nx = x + sx, ny = y + sy, nz = z + sz;
        if (nx < 0 || ny < 0 || nz < 0 || nx >= this.w || ny >= this.h || nz >= this.l) continue;
        const n = nx + this.w * (nz + this.l * ny);
        if (this.dist[n] >= 0) continue;
        const next = this.point(n);
        // Both ends plus the midpoint cover the swept body of a one-step move.
        if (!this.isClear(n, next) || !this.clearBody(this.bot, p.plus(next).scaled(0.5))) continue;
        this.dist[n] = this.dist[i] + 1;
        this.parent[n] = i;
        queue[tail++] = n;
      }
    }
    this.reached = tail;
    return this;
  }

  contains(position) {
    const base = new Vec3(Math.floor(position.x) + 0.5, Math.round(position.y * 2) / 2, Math.floor(position.z) + 0.5);
    return [0, 0.5, -0.5].some(dy => {
      const i = this.index(base.offset(0, dy, 0));
      return i >= 0 && this.dist[i] >= 0;
    });
  }

  /**
   * Best reachable standing position for a target block.
   * accept(position) does the exact (expensive) visibility check; score orders
   * candidates first so only a few of them need it. Lower score is better.
   */
  findStand(target, accept, { score = null, limit = 160 } = {}) {
    const center = target.offset(0.5, 0.5, 0.5), eyeHeight = this.bot.entity.eyeHeight ?? 1.62;
    const candidates = [];
    for (let dy = -10; dy <= 7; dy++) for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) {
      const grid = new Vec3(target.x + dx + 0.5, target.y + dy / 2, target.z + dz + 0.5);
      const i = this.index(grid);
      if (i < 0 || this.dist[i] < 0) continue;
      const p=this.point(i);
      const eyeDistance = p.offset(0, eyeHeight, 0).distanceTo(center);
      if (eyeDistance > 5) continue;
      // Never stand inside the block being placed.
      if (dx === 0 && dz === 0 && p.y + 1.8 > target.y && p.y < target.y + 1) continue;
      const base = Math.abs(p.y - target.y - 0.5) * 3 + eyeDistance * 1.5 + this.dist[i] * 0.1;
      candidates.push({ position: p, pathLength: this.dist[i], eyeDistance, index: i,
        score: score ? score(p, base, eyeDistance, this.dist[i]) : base });
    }
    candidates.sort((a, b) => a.score - b.score);
    for (const candidate of candidates.slice(0, limit)) if (accept(candidate.position)) return candidate;
    return null;
  }

  /** Waypoints from the flood origin to a reached node, with straight runs merged. */
  route(index, from) {
    const points = [];
    for (let i = index; i >= 0; i = this.parent[i]) points.push(this.point(i));
    points.reverse();
    const route = [];
    let at = from;
    for (let i = 0; i < points.length;) {
      let j = Math.min(points.length - 1, i + 24);
      while (j > i && !this.clearSegment(this.bot, at, points[j])) j--;
      at = points[j];
      route.push(at);
      i = j + 1;
    }
    return route;
  }
}

module.exports = { ReachMap };
