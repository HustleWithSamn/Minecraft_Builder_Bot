'use strict';

const { isCreative } = require('../bot/creative');

function editProperties(target) {
  return { ...(target.facing ? { facing: target.facing } : {}),
    ...(target.block.endsWith('_bed') ? { part: 'foot' } : {}),
    ...(target.half ? { [target.block.endsWith('_slab') ? 'type' : 'half']: target.half } : {}) };
}

// Check the whole edit before saving a new component or clearing any blocks.
function creativeEditPreflight(bot, expanded, { project, task } = {}) {
  if (!isCreative(bot)) return null;
  const issues = [];
  for (const target of expanded.placeTargets) {
    const def = bot.registry?.blocksByName?.[target.block];
    if (!Array.isArray(def?.states)) continue; // Minimal mock/unknown catalog cannot certify states.
    for (const [property, value] of Object.entries(editProperties(target))) {
      const state = def.states.find(s => s.name === property);
      if (!state || state.values?.length && !state.values.map(String).includes(String(value))) {
        issues.push({ block: target.block, x: target.x, y: target.y, z: target.z, property, value, allowed: state?.values || [],
          hint: state ? 'Use a catalog state value.' : `Omit ${property}; ${target.block} has no such state.` });
      }
    }
  }
  if (issues.length) return { ok: false, complete: false, errorCode: 'INVALID_BUILD_BLOCK_STATES',
    error: `No edits started: ${issues.length} unsupported block state(s). ${issues[0].hint}`, issues: issues.slice(0, 20) };
  const instruction = task?.instruction || project?.instruction || '';
  const floating = [...instruction.matchAll(/\b(?:floating|aerial|sky(?:block|house)?|mid.?air)\b/gi)].some(match =>
    !/\b(?:not|never|no|without|don['’]?t)\b/i.test(instruction.slice(0, match.index).split(/[.!?;,\n]|\bbut\b/i).at(-1)));
  if (floating) return null;
  const designs = (project?.components || []).filter(c => !c.supersededBy && c.data?.origin && c.data.blueprint?.dimensions);
  if (!expanded.placeTargets.length || !designs.length) return null;
  const above = designs.find(({ data: d }) => expanded.placeTargets.every(p =>
    p.x >= d.origin.x && p.x < d.origin.x + d.blueprint.dimensions.width &&
    p.z >= d.origin.z && p.z < d.origin.z + d.blueprint.dimensions.length &&
    p.y > d.origin.y + d.blueprint.dimensions.height));
  if (!above) return null;
  const d = above.data;
  return { ok: false, complete: false, errorCode: 'BUILD_HEIGHT_UNVERIFIED',
    error: `No edits started: proposed cells float above the saved design. Its origin is Y=${d.origin.y}, top Y=${d.origin.y + d.blueprint.dimensions.height - 1}. Inspect the intended floor/room; flight altitude is not a build foundation.`,
    savedOrigin: d.origin, savedDimensions: d.blueprint.dimensions, proposedMinY: Math.min(...expanded.placeTargets.map(p => p.y)) };
}

module.exports = { creativeEditPreflight, editProperties };
