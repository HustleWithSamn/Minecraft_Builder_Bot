'use strict';

const { Vec3 } = require('vec3');
const { parseProperties, matchesBlock } = require('../builder/schematic-library');
const { isCoveredDecayedGrass, isNeighborProperty } = require('../builder/state-policy');
const {BuildDependencies,readyReferences}=require('../planning/build-dependencies');
const {overlaps}=require('./work-reservations');

function hasLiveSupport(bot, origin, cell) {
  return readyReferences(bot,position(origin,cell),cell).length>0;
}

const key = p => `${p.x},${p.y},${p.z}`;
const position = (origin, cell) => new Vec3(origin.x + cell.dx, origin.y + cell.dy, origin.z + cell.dz);

// Parallel workers assemble full, noninteractive cubes only. The established
// serial builder retains every fixture, support repair and setup requirement.
function parallelCell(cell, registry) {
  const props = cell.properties || parseProperties(cell.rawBlockState);
  if (cell.skipPlacement || String(props.waterlogged)==='true') return false;
  const block = registry?.blocksByName?.[cell.block];
  if (!block || block.boundingBox !== 'block') return false;
  if (/_stairs$/.test(cell.block))return Object.keys(props).every(p=>['facing','half','shape','waterlogged'].includes(p));
  if (/_slab$/.test(cell.block))return props.type!=='double'&&Object.keys(props).every(p=>['type','waterlogged'].includes(p));
  if (Object.keys(props).some(p => p !== 'axis'&&!isNeighborProperty(cell.block,p))) return false;
  return /^(?:stone|smooth_stone|cobblestone|mossy_cobblestone|deepslate|cobbled_deepslate|polished_deepslate|andesite|polished_andesite|diorite|polished_diorite|granite|polished_granite|tuff|polished_tuff|calcite|obsidian|crying_obsidian|bricks|cracked_stone_bricks|mossy_stone_bricks|cracked_deepslate_tiles|cracked_deepslate_bricks|glass|tinted_glass|netherrack|end_stone|purpur_block|quartz_block|snow_block|clay|mud|packed_mud|dirt|coarse_dirt|grass_block|soul_sand|soul_soil|prismarine|dark_prismarine|sea_lantern|glowstone|hay_block|[a-z_]+_(?:planks|log|wood|stem|hyphae|bricks|tiles|concrete|terracotta|wool|stained_glass|ore|block))$/.test(cell.block)
    && !/(?:command|structure|jigsaw|redstone|slime|honey|sand|gravel|powder|mushroom|sculk|coral|amethyst|copper_golem)/.test(cell.block);
}

function supportedBatch(bot,origin,group,limit){
  return new BuildDependencies({blocks:group},origin).readyBatch(bot,group,limit);
}

function bounds(cells, origin) {
  const out = {};
  for (const axis of ['x', 'y', 'z']) {
    out['min' + axis.toUpperCase()] = Math.min(...cells.map(c => origin[axis] + c['d' + axis]));
    out['max' + axis.toUpperCase()] = Math.max(...cells.map(c => origin[axis] + c['d' + axis]));
  }
  return out;
}

// A small house often occupies a single tile. Split that tile into two distant
// strips, leaving the intervening cells for a later wave rather than handing
// adjacent placement spaces to two players at once.
function splitSeparated(cells) {
  let best = null;
  for (const axis of ['dx', 'dz']) {
    const values = [...new Set(cells.map(c => c[axis]))].sort((a,b) => a-b);
    for (const leftEnd of values) for (const rightStart of values) {
      if (rightStart-leftEnd <= 4) continue;
      const left = cells.filter(c => c[axis] <= leftEnd), right = cells.filter(c => c[axis] >= rightStart);
      const score = Math.min(left.length,right.length)*cells.length + left.length+right.length;
      if (!best || score > best.score) best = { score, parts: [left,right] };
    }
  }
  return best?.parts || null;
}

function allocateWave(blueprint, origin, bot, { tileSize = 8, batchSize = 64, workers = 2, deferred = new Set(), maxPlacements = Infinity, blockedBounds = [], requireSupport = false } = {}) {
  const groups = new Map();
  for (const cell of blueprint.blocks) {
    if (!parallelCell(cell, bot.registry)) continue;
    const pos = position(origin, cell), actual = bot.blockAt(pos);
    if (blockedBounds.some(b=>overlaps(b,{minX:pos.x,maxX:pos.x,minY:pos.y,maxY:pos.y,minZ:pos.z,maxZ:pos.z}))) continue;
    if (cell.block === 'grass_block') {
      const above = bot.blockAt(pos.offset(0, 1, 0));
      if (above && !['air', 'cave_air', 'void_air', 'water', 'lava'].includes(above.name) && (above.boundingBox === 'block' || /(?:_stairs|_slab)$/.test(above.name)) && !/(?:_leaves|glass|_fence|_fence_gate|_trapdoor|_door|_bars|_pane|_wall)$/.test(above.name)) continue;
    }
    if (deferred.has(key(pos)) || !actual || matchesBlock(actual, cell) || isCoveredDecayedGrass(bot, pos, cell, actual) || !['air', 'cave_air', 'void_air'].includes(actual.name)) continue;
    const id = `${requireSupport?Math.floor(cell.dy/8):cell.dy}:${Math.floor(cell.dx / tileSize)}:${Math.floor(cell.dz / tileSize)}`;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(cell);
  }
  const ordered = [...groups.values()].sort((a, b) => a[0].dy - b[0].dy || a[0].dx - b[0].dx || a[0].dz - b[0].dz);
  if (!ordered.length) return [];
  // Prefer the lowest layer that actually has live-supported tiles so workers
  // never stall on floating walls waiting for stairs/slabs/trapdoors underneath.
  const distinctLayers = [...new Set(ordered.map(g => g[0].dy))];
  let selected = [];
  for (const layer of distinctLayers) {
    if (selected.length >= workers) break;
    const layerGroups = ordered.filter(g => g[0].dy === layer);
    const candidateGroups = requireSupport ? layerGroups.filter(g => g.some(cell => hasLiveSupport(bot, origin, cell))) : layerGroups;
    for (const group of candidateGroups) {
      if (selected.length >= workers) break;
      if (selected.some(other => overlaps(bounds(other, origin), bounds(group, origin)))) continue;
      selected.push(group);
    }
    while (selected.length && selected.length < workers && selected.length < maxPlacements) {
      const index = selected.findIndex(group => {
        const parts = splitSeparated(group);
        return parts && (!requireSupport || parts.every(p => p.some(cell => hasLiveSupport(bot, origin, cell))));
      });
      if (index < 0) break;
      selected.splice(index, 1, ...splitSeparated(selected[index]));
    }
    // Keep scanning upward when requireSupport is on and fewer than `workers`
    // non-overlapping tiles were found, so all builders work side-by-side.
    if (!requireSupport && selected.length) break;
  }
  if (!selected.length) return [];
  const wave = [];
  let allocated = 0;
  for (let index=0; index<selected.length && allocated<maxPlacements; index++) {
    const share = Math.ceil((maxPlacements-allocated)/(selected.length-index));
    const limit=Math.min(batchSize,share);
    const cells = requireSupport?supportedBatch(bot,origin,selected[index],limit):selected[index].slice(0,limit);
    if (!cells.length) continue;
    wave.push({ cells, bounds: bounds(cells,origin) }); allocated += cells.length;
  }
  return wave;
}

// At most four participants: examine all matchings to avoid sending Xyaa
// across the build while a builder already beside that section crosses back.
function assignNearest(jobs, participants) {
  let best=jobs, cost=Infinity;
  function search(order,remaining,total){
    if(!remaining.length){if(total<cost){cost=total;best=order;}return;}
    const pos=participants[order.length].connection.getBot().entity.position;
    for(let i=0;i<remaining.length;i++){
      const job=remaining[i],b=job.bounds,target=new Vec3((b.minX+b.maxX+1)/2,b.maxY+2,(b.minZ+b.maxZ+1)/2);
      search([...order,job],remaining.filter((_,index)=>index!==i),total+pos.distanceTo(target));
    }
  }
  search([],jobs,0);return best;
}

module.exports = { key, position, parallelCell, overlaps, allocateWave, bounds, assignNearest };
