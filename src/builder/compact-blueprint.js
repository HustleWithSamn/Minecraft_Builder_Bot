'use strict';

// Data compiler only. World access, placement, protection and persistence remain
// in the existing blueprint pipeline. No commands or executable input are used.
const { loadSkillModules, blueprintFromStructure } = require('./skill-adapter');
const MAX_CELLS = 100000;
const MAX_AXIS = 256;
const fail = message => { throw Object.assign(new Error(message), { code: 'INVALID_COMPACT_BLUEPRINT' }); };
const plain = value => value && typeof value === 'object' && !Array.isArray(value);

const COMPACT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['p', 'l'],
  description: 'Compact custom blueprint: p maps symbols to block-state strings; l contains {y,rows}. Space-separated S*4 repeats a symbol, row~3 repeats a row, dot skips untouched cells. Origin is the minimum drawn corner; facing uses the existing generator rotation convention (south = no rotation).',
  properties: {
    p: { type: 'object', minProperties: 1, maxProperties: 256, additionalProperties: { type: 'string', maxLength: 512 } },
    l: { type: 'array', minItems: 1, maxItems: 256, items: {
      type: 'object', additionalProperties: false, required: ['y', 'rows'],
      properties: {
        y: { type: 'integer', minimum: 0, maximum: 255 },
        rows: { type: 'array', minItems: 1, maxItems: 256, items: { type: 'string', minLength: 1, maxLength: 4096 } },
      },
    } },
  },
};

async function compileCompactBlueprint(spec, version) {
  const data = spec.compact;
  if (!plain(data) || Object.keys(data).some(k => !['p', 'l'].includes(k)) || !plain(data.p) || !Array.isArray(data.l)) fail('compact requires only p (palette) and l (layers).');
  if (spec.blocks !== undefined) fail('Supply compact or blocks, not both.');
  if (spec.template && spec.template !== 'custom') fail('compact requires template="custom".');
  if (!data.l.length || data.l.length > MAX_AXIS || !Object.keys(data.p).length || Object.keys(data.p).length > 256) fail('Invalid palette or layer count.');
  if (!require('minecraft-data')(version)) fail(`Unsupported Minecraft version ${version}.`);
  const { structure, blockstate, blockinfo } = await loadSkillModules();
  const palette = new Map();
  for (const [symbol, raw] of Object.entries(data.p)) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(symbol) || typeof raw !== 'string' || raw.length > 512) fail(`Invalid palette entry ${symbol}.`);
    let parsed;
    try { parsed = blockstate.parseBlock(raw); }
    catch (err) { fail(`Invalid palette entry ${symbol}: ${err.message}`); }
    if (parsed.nbt) fail('NBT is unsupported in compact blueprints; use the staged schematic workflow.');
    const check = blockinfo.validateBlockState(parsed, version);
    if (!check.ok) fail(check.errors.join('; '));
    palette.set(symbol, blockstate.formatBlock(parsed));
  }
  let struct = new structure.Structure({ name: spec.name || 'compact_structure' });
  let cells = 0, drawn = 0;
  const usedY = new Set();
  for (const layer of data.l) {
    if (!plain(layer) || Object.keys(layer).some(k => !['y', 'rows'].includes(k)) || !Number.isInteger(layer.y) || layer.y < 0 || layer.y >= MAX_AXIS || usedY.has(layer.y) || !Array.isArray(layer.rows) || !layer.rows.length || layer.rows.length > MAX_AXIS) fail('Each layer needs a unique y from 0..255 and 1..256 rows.');
    usedY.add(layer.y);
    let z = 0;
    for (const row of layer.rows) {
      if (typeof row !== 'string' || row.length > 4096) fail('Invalid row string.');
      const match = /^([^~]+?)(?:~([1-9][0-9]*))?$/.exec(row.trim());
      if (!match) fail(`Invalid row: ${row}`);
      const repeat = Number(match[2] || 1);
      if (!Number.isSafeInteger(repeat) || z + repeat > MAX_AXIS) fail('Row repetition exceeds 256 rows.');
      const runs = [];
      let width = 0;
      for (const token of match[1].trim().split(/\s+/)) {
        const run = /^(\.|[A-Za-z][A-Za-z0-9_]*)(?:\*([1-9][0-9]*))?$/.exec(token);
        if (!run || (run[1] !== '.' && !palette.has(run[1]))) fail(`Invalid or unknown palette token ${token}.`);
        const count = Number(run[2] || 1);
        if (!Number.isSafeInteger(count) || width + count > MAX_AXIS) fail('Expanded row exceeds 256 cells.');
        width += count;
        runs.push([run[1], count]);
      }
      cells += width * repeat;
      if (cells > MAX_CELLS) fail('Expanded blueprint exceeds 100000 cells (including skipped cells).');
      for (let r = 0; r < repeat; r++, z++) {
        let x = 0;
        for (const [symbol, count] of runs) for (let i = 0; i < count; i++, x++) {
          if (symbol !== '.') { struct.set(x, layer.y, z, palette.get(symbol)); drawn++; }
        }
      }
    }
  }
  if (!drawn) fail('Blueprint contains no drawn cells.');
  if (struct.bounds().size.reduce((a, b) => a * b, 1) > MAX_CELLS) fail('Blueprint bounding volume exceeds 100000 cells.');
  if (spec.facing) {
    const rotated = new structure.Structure({ name: struct.name });
    rotated.place(struct, 0, 0, 0, { facing: spec.facing });
    struct = rotated;
  }
  const blueprint = await blueprintFromStructure(struct, spec, version, 'custom', 'compact-blueprint');
  if (!blueprint.lint.ok || blueprint.blocks.length + blueprint.air.length > MAX_CELLS ||
      Object.values(blueprint.dimensions).some(n => n > MAX_AXIS) ||
      Object.values(blueprint.dimensions).reduce((a, b) => a * b, 1) > MAX_CELLS) fail('Blueprint failed lint validation or expanded beyond the cell limit.');
  return blueprint;
}

module.exports = { COMPACT_SCHEMA, compileCompactBlueprint };
