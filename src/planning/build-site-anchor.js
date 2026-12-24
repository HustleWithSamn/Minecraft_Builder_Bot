'use strict';

const { Vec3 } = require('vec3');

const { getStructureObjective } = require('../ai/objective');
const { isCreative, flyNear } = require('../bot/creative');
const { travelToPosition } = require('../tools/movement');

const DISTINCT_STRUCTURE_WORDS = [
  'bridge',
  'tower',
  'castle',
  'skyscraper',
  'city',
  'arch',
  'dome',
  'sphere',
  'cylinder',
  'cone',
  'pyramid',
  'wall',
  'road',
  'fountain',
  'lamppost',
  'bench',
  'obelisk',
  'lighthouse',
  'windmill',
  'statue',
  'portal',
  'farm',
  'house',
  'cottage',
  'barn',
  'shop',
  'warehouse',
  'base',
  'village',
  'bunker',
  'greenhouse',
  'stable',
  'dock',
  'pier',
  'temple',
  'church',
  'mansion',
];

function sameOrigin(a, b) {
  return Boolean(
    a &&
    b &&
    Math.floor(a.x) === Math.floor(b.x) &&
    Math.floor(a.y) === Math.floor(b.y) &&
    Math.floor(a.z) === Math.floor(b.z)
  );
}

function normalizeSchematicRef(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\.(?:litematic|schem|schematic|nbt)$/i, '')
    .replace(/-from-[^-.\s]+$/i, '');
}

/**
 * Returns true when an active build anchor belongs to the requested schematic
 * (or when no specific schematic filename was provided).
 */
function matchesActiveBuildTarget(savedSite, requestedFilename) {
  if (!requestedFilename) return true;
  if (!savedSite) return false;
  const reqRaw = String(requestedFilename).trim().toLowerCase();
  const reqNorm = normalizeSchematicRef(reqRaw);
  const candidates = [savedSite.filename, savedSite.blueprintName]
    .filter(Boolean)
    .map((entry) => String(entry).trim().toLowerCase());
  return candidates.some(
    (entry) => entry === reqRaw || (reqNorm && normalizeSchematicRef(entry) === reqNorm)
  );
}

function isRejectedBuildOrigin(origin, task) {
  const rejected = task?.progress?.creativeSchematic?.rejectedSites;
  if (!origin || !Array.isArray(rejected) || rejected.length === 0) return false;
  return rejected.some((site) =>
    sameOrigin(
      { x: site.originX ?? site.x, y: site.originY ?? site.y, z: site.originZ ?? site.z },
      origin
    )
  );
}

function isRelocationRequested(instruction) {
  return /\b(new\s+(?:spot|site|location|place|plot)|somewhere\s+else|different\s+(?:spot|site|location|place|plot)|move\s+(?:the\s+)?build|start\s+over|abandon\s+(?:the\s+|this\s+)?build|cancel\s+(?:the\s+|this\s+)?build|reset\s+(?:the\s+)?build|(?:remove|clear|delete|drop|forget|ignore)\s+(?:all\s+)?(?:active|old|previous|saved|unfinished)\s+builds?)\b/i.test(
    String(instruction || '')
  );
}

function shouldResumePersistedBuild(task, savedSite) {
  if (!savedSite || !savedSite.origin) return false;
  if (savedSite.remainingBlocks !== undefined && savedSite.remainingBlocks <= 0) return false;

  const instruction = String(task?.instruction || '');
  if (isRelocationRequested(instruction)) return false;

  const lower = instruction.toLowerCase();
  const requestedFiles = [
    ...(lower.match(/[a-z0-9][a-z0-9._-]*\.(?:litematic|schem|schematic|nbt)\b/g) || []),
    ...(task?.progress?.creativeSchematic?.filename
      ? [String(task.progress.creativeSchematic.filename).toLowerCase()]
      : []),
  ];
  if (requestedFiles.some((file) => !matchesActiveBuildTarget(savedSite, file))) {
    return false;
  }

  if ((task?.rerunAttempt || 0) > 0) return true;

  const explicitResume = /\b(resume|continue|keep\s+building|keep\s+going|finish|complete|back\s+to)\b/i.test(instruction);
  if (!savedSite.committed) {
    return explicitResume;
  }

  // If the user explicitly specifies a new location ("here", "standing on", or different coordinates),
  // do not force them back to the old build anchor.
  if (/\b(right\s+here|from\s+here|here|standing\s+on|this\s+(?:spot|location|place|area))\b/i.test(instruction) && !explicitResume) {
    return false;
  }
  const coordMatch = instruction.match(/(-?\d+)\s+(-?\d+)\s+(-?\d+)/);
  if (coordMatch) {
    const [, cx, cy, cz] = coordMatch.map(Number);
    if (!sameOrigin({ x: cx, y: cy, z: cz }, savedSite.origin)) {
      return false;
    }
  }

  if (explicitResume) return true;

  const obj = getStructureObjective(instruction);
  if (obj !== 'build' && obj !== 'repair') return false;

  const normalizedInstruction = lower.replace(/[_-]+/g, ' ');
  const savedLabel = [savedSite.blueprintName, savedSite.template, savedSite.filename]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  const normalizedSavedLabel = savedLabel.replace(/[_-]+/g, ' ');

  for (const kind of DISTINCT_STRUCTURE_WORDS) {
    if (
      new RegExp(`\\b${kind}s?\\b`, 'i').test(normalizedInstruction) &&
      !normalizedSavedLabel.includes(kind)
    ) {
      return false;
    }
  }
  return true;
}

function hydrateTaskBuildAnchor({ task = null, memoryManager = null, dimension = 'overworld' } = {}) {
  if (task?.progress?.activeBuildSite) {
    const existing = task.progress.activeBuildSite;
    const selectedFile = task.progress?.creativeSchematic?.filename;
    if (isRelocationRequested(task.instruction) || (selectedFile && !matchesActiveBuildTarget(existing, selectedFile))) {
      task.progress.activeBuildSite = null;
      return null;
    }
    return existing;
  }
  if (!memoryManager || typeof memoryManager.getActiveBuildSite !== 'function') {
    return null;
  }
  if (task && isRelocationRequested(task.instruction)) {
    memoryManager.clearActiveBuildSite?.();
    return null;
  }
  const saved = memoryManager.getActiveBuildSite(dimension);
  if (!saved || !saved.origin) return null;
  if (task && !shouldResumePersistedBuild(task, saved)) {
    return null;
  }
  if (task) {
    task.progress ||= {};
    task.progress.activeBuildSite = saved;
  }
  return saved;
}

function getActiveBuildSite({ task = null, memoryManager = null, dimension = 'overworld' } = {}) {
  if (task) {
    return hydrateTaskBuildAnchor({ task, memoryManager, dimension });
  }
  return memoryManager?.getActiveBuildSite?.(dimension) || null;
}

function anchorPendingBuildSite({ task = null, memoryManager = null, dimension = 'overworld', site } = {}) {
  if (!site || !site.origin) return null;
  const existing = getActiveBuildSite({ task, memoryManager, dimension });
  if (existing && existing.committed && !sameOrigin(existing.origin, site.origin)) {
    return existing;
  }
  const normalized = {
    ...(existing || {}),
    ...site,
    dimension,
    committed: Boolean(existing?.committed || site.committed),
    origin: {
      x: Math.floor(site.origin.x),
      y: Math.floor(site.origin.y),
      z: Math.floor(site.origin.z),
    },
    updatedAt: new Date().toISOString(),
  };
  if (task) {
    task.progress ||= {};
    task.progress.activeBuildSite = normalized;
  }
  memoryManager?.setActiveBuildSite?.(normalized);
  return normalized;
}

function recordBuildProgress({ task = null, memoryManager = null, dimension = 'overworld', site = null, complete = false } = {}) {
  if (complete) {
    if (task?.progress) {
      task.progress.activeBuildSite = null;
    }
    memoryManager?.clearActiveBuildSite?.();
    return null;
  }
  if (!site || !site.origin) return null;
  const existing = task?.progress?.activeBuildSite || memoryManager?.getActiveBuildSite?.(dimension);
  const committed = Boolean(
    existing?.committed ||
    site.committed ||
    (site.placed || 0) > 0 ||
    (site.verifiedCount || 0) > 0 ||
    (site.alreadyCorrect || 0) > 0
  );
  const normalized = {
    ...(existing && sameOrigin(existing.origin, site.origin) ? existing : {}),
    ...site,
    dimension,
    committed,
    origin: {
      x: Math.floor(site.origin.x),
      y: Math.floor(site.origin.y),
      z: Math.floor(site.origin.z),
    },
    updatedAt: new Date().toISOString(),
  };
  if (task) {
    task.progress ||= {};
    task.progress.activeBuildSite = normalized;
  }
  memoryManager?.setActiveBuildSite?.(normalized);
  return normalized;
}

function clearUncommittedAnchor({ task = null, memoryManager = null, dimension = 'overworld' } = {}) {
  const existing = task?.progress?.activeBuildSite || memoryManager?.getActiveBuildSite?.(dimension);
  if (existing && !existing.committed) {
    if (task?.progress) {
      task.progress.activeBuildSite = null;
    }
    memoryManager?.clearActiveBuildSite?.();
    return true;
  }
  return false;
}

// A flight destination must be loaded, so a distant site is approached in hops
// through chunks the client already has. Without this a bot that wandered off
// could neither resume the project nor fly back to load it.
async function hopTowardSite(bot, origin, { config = {}, abortSignal = null, deadlineAt = Date.now() + 45000 } = {}) {
  const { flyTo, clearBody } = require('../bot/creative');
  for (let hop = 0; hop < 16 && !bot.blockAt(origin) && Date.now() < deadlineAt; hop++) {
    if (abortSignal?.aborted) throw Object.assign(new Error('Travel to the build site cancelled.'), { code: 'CANCELLED' });
    const from = bot.entity.position;
    const flat = new Vec3(origin.x - from.x, 0, origin.z - from.z);
    const length = Math.hypot(flat.x, flat.z);
    if (length < 8) return;
    let moved = false;
    search: for (let distance = Math.min(48, length); distance >= 6; distance -= 6) {
      for (const lift of [0, 8, 16, 28]) {
        const waypoint = new Vec3(from.x + (flat.x / length) * distance, Math.max(from.y, origin.y + 6) + lift, from.z + (flat.z / length) * distance);
        if (!bot.blockAt(waypoint) || !clearBody(bot, waypoint)) continue;
        try {
          await flyTo(bot, waypoint, { abortSignal, timeoutMs: 10000, maxDistance: config?.safety?.maxNavigationDistance || 250 });
          moved = true;
          break search;
        } catch (err) {
          if (!['FLIGHT_BLOCKED', 'FLIGHT_TIMEOUT', 'FLIGHT_NOT_VERIFIED'].includes(err.code)) throw err;
        }
      }
    }
    if (!moved) return;
    await new Promise(resolve => setTimeout(resolve, 500)); // Let the next chunks arrive.
  }
}

async function ensureNearBuildOrigin(bot, origin, { config = {}, abortSignal = null } = {}) {
  const pos = bot?.entity?.position;
  if (!pos || !origin) return;
  const dist = pos.distanceTo(origin);
  if (dist <= 28) return;
  const loaded = Boolean(bot.blockAt?.(origin));
  if (isCreative(bot)) {
    if (!loaded) await hopTowardSite(bot, origin, { config, abortSignal });
    if (!loaded || dist > 32) {
      await flyNear(bot, origin.offset(0.5, 2, 0.5), {
        range: 6,
        abortSignal,
        timeoutMs: Math.min(30000, config?.safety?.toolExecutionTimeoutMs || 25000),
        maxDistance: Math.max(dist + 16, config?.safety?.maxNavigationDistance || 250),
      });
    }
    return;
  }
  if ((!loaded || dist > 36) && typeof bot.pathfinder?.goto === 'function') {
    const res = await travelToPosition(bot, origin, {
      arriveRange: 6,
      config,
      abortSignal,
      label: `build site (${Math.floor(origin.x)}, ${Math.floor(origin.y)}, ${Math.floor(origin.z)})`,
    });
    if (res && !res.ok && res.error) {
      throw Object.assign(new Error(res.error), { code: res.errorCode || 'NAVIGATION_BLOCKED' });
    }
  }
}

function formatActiveBuildHint(site) {
  if (!site || !site.origin) return '';
  const name = site.blueprintName || site.template || site.filename || 'structure';
  const rem = Number.isFinite(site.remainingBlocks) ? `${site.remainingBlocks} block(s) remaining` : 'incomplete';
  const planNote = site.planId ? `, planId="${site.planId}"` : '';
  const originStr = `(${Math.floor(site.origin.x)}, ${Math.floor(site.origin.y)}, ${Math.floor(site.origin.z)})`;
  return [
    `ACTIVE BUILD ANCHOR (UNFINISHED — DO NOT ABANDON OR RELOCATE):`,
    `"${name}" at exact origin ${originStr} [${site.dimension || 'overworld'}] (${rem}${planNote}).`,
    `Return to ${originStr} (via return_to_base or move_to) and resume ${site.planId ? `build_schematic(planId="${site.planId}")` : `build_blueprint(originX=${Math.floor(site.origin.x)}, originY=${Math.floor(site.origin.y)}, originZ=${Math.floor(site.origin.z)})`} until remainingBlocks === 0. NEVER start a second copy at a new location.`,
  ].join(' ');
}

module.exports = {
  sameOrigin,
  matchesActiveBuildTarget,
  isRejectedBuildOrigin,
  isRelocationRequested,
  shouldResumePersistedBuild,
  hydrateTaskBuildAnchor,
  getActiveBuildSite,
  anchorPendingBuildSite,
  recordBuildProgress,
  clearUncommittedAnchor,
  ensureNearBuildOrigin,
  formatActiveBuildHint,
};
