'use strict';

const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const { normalizeMinecraftName } = require('../utils/validation');
const { stopPathfinder } = require('../bot/plugins');
const { SKILL_GENERATOR_NAMES, generateSkillBlueprint } = require('../builder/skill-adapter');
const { matchesConstructionBlock: matchesBlock, parseProperties } = require('../builder/schematic-library');
const { resolveBlockContract, evaluateBlockSupport } = require('../builder/block-contract');
const { interactionGoal, referenceClickPoints, placementGoal, visibleReference, orderBuildBlocks, sleep: buildSleep, placeWithState, setOpenState, placeBlockSafely, isInteractiveBlock, snapshotBlock, clickWithinReach, getSupportConstraint, isHorizontalDirectionalBlock, inferDefaultFacing } = require('../builder/autobuild-policy');
const { isCreative, ensureBuildItem, reachBuildTarget, prepareCreativeBreak, throttleCreativeAction,
  setReachBounds, invalidateReachMap, currentReachMap, canStandReach } = require('../bot/creative');
const { createAccessPlanner } = require('./access-planner');
const { checkBlockBreakPermission, isNaturalTerrainBlock } = require('../utils/safety');
const { isNeighborProperty, isUsableReference, isSignChainReference, isBannerReference, signClickOffset, canRepairPlacedState, legalReferenceDirection, isCoveredDecayedGrass, isSnowCoveredSubstrate } = require('../builder/state-policy');
const {
  tryCreativeTemporarySupport,
  trySurvivalScaffolding,
  navigateCreativeBuildStep,
  navigateSurvivalBuildStep,
  prepareClearTargetCreative,
  prepareClearTargetSurvival,
} = require('./blueprint-modes');
const supportAttempts = new WeakMap();
// Remember cells that recently failed reachability per bot+blueprint so a new
// continue_project batch skips them first and builds the reachable blocks instead
// of stalling on the exact same sealed cells every batch.
const reachBackoffs = new WeakMap();
const REACH_BACKOFF_MS = 90000;
function getReachBackoffMap(bot, start, blueprint) {
  if (!bot) return new Map();
  let byProject = reachBackoffs.get(bot);
  if (!byProject) { byProject = new Map(); reachBackoffs.set(bot, byProject); }
  const projectKey = `${blueprint?.name || 'blueprint'}:${start.x},${start.y},${start.z}`;
  let map = byProject.get(projectKey);
  if (!map) { map = new Map(); byProject.set(projectKey, map); }
  const now = Date.now();
  for (const [k, until] of map.entries()) {
    if (now >= until) map.delete(k);
  }
  return map;
}

const REPLACEABLE_FOLIAGE = new Set([
  'short_grass',
  'tall_grass',
  'short_dry_grass',
  'tall_dry_grass',
  'grass',
  'fern',
  'large_fern',
  'dandelion',
  'poppy',
  'blue_orchid',
  'allium',
  'azure_bluet',
  'oxeye_daisy',
  'cornflower',
  'lily_of_the_valley',
  'pink_petals',
  'wildflowers',
  'sunflower',
  'lilac',
  'rose_bush',
  'peony',
  'bush',
  'firefly_bush',
  'dead_bush',
  'brown_mushroom',
  'red_mushroom',
  'moss_carpet',
  'glow_lichen',
  'snow',
  'vine',
  'leaf_litter',
  'cactus_flower',
]);

const NATURAL_CLEARABLE_BLOCKS = new Set([
  'dirt',
  'grass_block',
  'coarse_dirt',
  'rooted_dirt',
  'podzol',
  'mycelium',
  'mud',
  'muddy_mangrove_roots',
  'sand',
  'red_sand',
  'gravel',
  'stone',
  'cobblestone',
  'deepslate',
  'andesite',
  'diorite',
  'granite',
  'tuff',
  'clay',
  'snow_block',
  'ice',
  'netherrack',
  'soul_sand',
  'soul_soil',
  'bamboo',
  'sugar_cane',
  'cactus',
]);

function isNaturalSiteObstacle(block, { allowCobblestone = false } = {}) {
  if (!block) return false;
  const clean = normalizeMinecraftName(block.name);
  if (!allowCobblestone && clean === 'cobblestone') return false;
  if (isReplaceableGroundCover(block)) return true;
  if (NATURAL_CLEARABLE_BLOCKS.has(clean)) return true;
  if (clean.endsWith('_leaves') || clean.endsWith('_log') || clean.endsWith('_wood')) return true;
  return false;
}

const FOLIAGE_HAZARDS = new Set([
  'lava',
  'flowing_lava',
  'water',
  'flowing_water',
  'fire',
  'soul_fire',
  'magma_block',
  'campfire',
  'soul_campfire',
  'sweet_berry_bush',
  'cobweb',
]);

function isReplaceableGroundCover(block) {
  if (!block) return false;
  const clean = normalizeMinecraftName(block.name);
  if (REPLACEABLE_FOLIAGE.has(clean)) return true;
  return block.boundingBox === 'empty' && !['air', 'cave_air', 'void_air'].includes(clean) && !FOLIAGE_HAZARDS.has(clean);
}

/**
 * Generates coordinate-based structural blueprints and executes construction
 * deterministically with material accounting, area inspection, and verification.
 */
class BlueprintEngine {
  /**
   * Generate a blueprint from a template or custom block list.
   */
  static generateBlueprint(spec) {
    const type = normalizeMinecraftName(spec.template || spec.type || 'house');

    if (type === 'custom') {
      const blocks = (spec.blocks || []).map((b) => ({
        dx: Math.floor(Number(b.dx)),
        dy: Math.floor(Number(b.dy)),
        dz: Math.floor(Number(b.dz)),
        block: normalizeMinecraftName(b.block),
      }));
      return {
        name: spec.name || 'custom_structure',
        template: 'custom',
        dimensions: _computeBounds(blocks),
        blocks,
      };
    }

    if (type === 'floor' || type === 'platform') {
      const width = Math.max(1, Math.min(64, Math.floor(spec.width || 6)));
      const length = Math.max(1, Math.min(64, Math.floor(spec.length || 6)));
      const mat = normalizeMinecraftName(spec.material || spec.floorMaterial || 'oak_planks');
      const blocks = [];
      for (let x = 0; x < width; x++) {
        for (let z = 0; z < length; z++) {
          blocks.push({ dx: x, dy: 0, dz: z, block: mat });
        }
      }
      return {
        name: spec.name || `${width}x${length}_platform`,
        template: 'platform',
        dimensions: { width, height: 1, length },
        blocks,
      };
    }

    if (type === 'wall') {
      const length = Math.max(2, Math.min(32, Math.floor(spec.length || 8)));
      const height = Math.max(2, Math.min(10, Math.floor(spec.height || 3)));
      const axis = spec.axis === 'z' ? 'z' : 'x';
      const mat = normalizeMinecraftName(spec.material || spec.wallMaterial || 'cobblestone');
      const blocks = [];
      for (let y = 0; y < height; y++) {
        for (let i = 0; i < length; i++) {
          blocks.push({
            dx: axis === 'x' ? i : 0,
            dy: y,
            dz: axis === 'z' ? i : 0,
            block: mat,
          });
        }
      }
      return {
        name: spec.name || `${length}x${height}_wall`,
        template: 'wall',
        dimensions: {
          width: axis === 'x' ? length : 1,
          height,
          length: axis === 'z' ? length : 1,
        },
        blocks,
      };
    }

    // Default: house / wooden_house / cabin / shelter
    const isShelter = type === 'shelter' || type === 'hut';
    const width = Math.max(5, Math.min(18, Math.floor(spec.width || (isShelter ? 5 : 8))));
    const length = Math.max(5, Math.min(18, Math.floor(spec.length || (isShelter ? 5 : 8))));
    const wallHeight = Math.max(3, Math.min(8, Math.floor(spec.height || 4)));

    const wallMat = normalizeMinecraftName(spec.wallMaterial || 'oak_planks');
    const floorMat = normalizeMinecraftName(spec.floorMaterial || 'cobblestone');
    const roofMat = normalizeMinecraftName(spec.roofMaterial || 'oak_planks');
    const pillarMat = normalizeMinecraftName(spec.pillarMaterial || 'oak_log');
    const windowMat = normalizeMinecraftName(spec.windowMaterial || 'glass_pane');
    const doorMat = normalizeMinecraftName(spec.doorMaterial || 'oak_door');

    const includeWindows = spec.includeWindows !== false;
    const includeDoor = spec.includeDoor !== false;
    const includeRoof = spec.includeRoof !== false;
    const includeCraftingTable = spec.includeCraftingTable !== false;
    const includeFurnace = spec.includeFurnace !== false;
    const includeChest = spec.includeChest !== false;
    const includeTorch = spec.includeTorch !== false;

    const blocks = [];
    const doorX = Math.floor(width / 2);

    // 1. Floor at dy = 0
    for (let x = 0; x < width; x++) {
      for (let z = 0; z < length; z++) {
        blocks.push({ dx: x, dy: 0, dz: z, block: floorMat });
      }
    }

    // 2. Walls (dy = 1 .. wallHeight)
    for (let y = 1; y <= wallHeight; y++) {
      for (let x = 0; x < width; x++) {
        for (let z = 0; z < length; z++) {
          const isEdgeX = x === 0 || x === width - 1;
          const isEdgeZ = z === 0 || z === length - 1;
          if (!isEdgeX && !isEdgeZ) continue;

          // Door opening on front wall (z = 0, x = doorX, y = 1 and 2)
          if (includeDoor && z === 0 && x === doorX && (y === 1 || y === 2)) {
            if (y === 1) {
              blocks.push({ dx: x, dy: y, dz: z, block: doorMat, meta: 'door' });
            }
            continue;
          }

          // Corner pillars
          if (isEdgeX && isEdgeZ) {
            blocks.push({ dx: x, dy: y, dz: z, block: pillarMat });
            continue;
          }

          // Windows at y = 2 on centered wall segments (avoid corners and door)
          const isWindowHeight = y === 2;
          const isFrontWindow =
            isWindowHeight &&
            z === 0 &&
            x > 1 &&
            x < width - 2 &&
            Math.abs(x - doorX) >= 2 &&
            x % 2 === 1;
          const isBackWindow =
            isWindowHeight &&
            z === length - 1 &&
            x > 1 &&
            x < width - 2 &&
            x % 2 === 0;
          const isSideWindow =
            isWindowHeight &&
            isEdgeX &&
            z > 1 &&
            z < length - 2 &&
            z % 2 === 0;

          if (includeWindows && (isFrontWindow || isBackWindow || isSideWindow)) {
            blocks.push({ dx: x, dy: y, dz: z, block: windowMat });
            continue;
          }

          blocks.push({ dx: x, dy: y, dz: z, block: wallMat });
        }
      }
    }

    // 3. Roof at dy = wallHeight + 1
    if (includeRoof) {
      const roofY = wallHeight + 1;
      for (let x = 0; x < width; x++) {
        for (let z = 0; z < length; z++) {
          blocks.push({ dx: x, dy: roofY, dz: z, block: roofMat });
        }
      }
    }

    // 4. Interior utility stations against back wall (z = length - 2)
    const interiorZ = Math.max(1, length - 2);
    if (includeCraftingTable && width >= 5) {
      blocks.push({ dx: 1, dy: 1, dz: interiorZ, block: 'crafting_table' });
    }
    if (includeFurnace && width >= 5) {
      blocks.push({ dx: 2, dy: 1, dz: interiorZ, block: 'furnace' });
    }
    if (includeChest && width >= 5) {
      blocks.push({ dx: width - 2, dy: 1, dz: interiorZ, block: 'chest' });
    }
    if (includeTorch && width >= 5 && length >= 5) {
      blocks.push({ dx: 1, dy: 2, dz: 1, block: 'torch' });
      blocks.push({ dx: width - 2, dy: 2, dz: interiorZ, block: 'torch' });
    }

    return {
      name: spec.name || `${width}x${length}_house`,
      template: type,
      dimensions: {
        width,
        height: includeRoof ? wallHeight + 2 : wallHeight + 1,
        length,
      },
      blocks,
    };
  }

  /**
   * Async blueprint resolver: routes architectural templates to the 23
   * minecraft-builder-skill generators while preserving survival templates
   * (wooden_house, shelter, platform, custom).
   */
  static async resolveBlueprint(spec = {}, version = '1.21.11') {
    if (spec.compact !== undefined) {
      return require('../builder/compact-blueprint').compileCompactBlueprint(spec, version);
    }
    let type = normalizeMinecraftName(spec.template || spec.type || 'house');
    if (type === 'cottage') type = 'house';

    const localOnly = new Set(['wooden_house', 'shelter', 'hut', 'platform', 'floor', 'custom']);
    const useSkill = !localOnly.has(type) && SKILL_GENERATOR_NAMES.includes(type);
    if (useSkill) {
      return generateSkillBlueprint(type, spec, version);
    }
    return BlueprintEngine.generateBlueprint(spec);
  }

  /**
   * Count all materials needed to construct a blueprint.
   */
  static calculateMaterialRequirements(blueprint) {
    const counts = {};
    let totalBlocks = 0;
    for (const entry of blueprint.blocks || []) {
      const base = normalizeMinecraftName(entry.block);
      if (!base || base === 'air') continue;
      totalBlocks += 1;
      if (entry.skipPlacement) continue;
      const itemName = entry.item === undefined ? base : normalizeMinecraftName(entry.item || '');
      if (!itemName) continue;
      counts[itemName] = (counts[itemName] || 0) + (entry.itemCount || 1);
      for (const [extra,count] of Object.entries(require('../builder/placement-configuration').extraMaterials(base,entry.properties))) counts[extra]=(counts[extra]||0)+count;
    }
    return {
      totalBlocks,
      materials: counts,
    };
  }

  /**
   * Compare blueprint requirements against bot inventory and return missing materials.
   */
  static checkInventoryMaterials(blueprint, inventoryMap, bot = null) {
    const { totalBlocks, materials } = BlueprintEngine.calculateMaterialRequirements(blueprint);
    const missing = {};
    const available = {};
    for (const [mat, needed] of Object.entries(materials)) {
      const held = inventoryMap[mat] || 0;
      available[mat] = held;
      if (held < needed && !(isCreative(bot) && bot.creative?.setInventorySlot && bot.registry?.itemsByName?.[mat])) {
        missing[mat] = needed - held;
      }
    }
    return {
      hasAllMaterials: Object.keys(missing).length === 0,
      totalBlocks,
      required: materials,
      available,
      missing,
      source: isCreative(bot) ? 'creative_inventory' : 'survival_inventory',
    };
  }

  /**
   * Inspect a world area starting at origin for hazards, terrain, and protected zones.
   */
  static inspectBuildArea(bot, origin, blueprint, { memoryManager, ownZonePrefix = null, allowedProtectionNames = [] } = {}) {
    const start = new Vec3(Math.floor(origin.x), Math.floor(origin.y), Math.floor(origin.z));
    const dims = blueprint.dimensions || _computeBounds(blueprint.blocks || []);

    let solidGroundCount = 0;
    let airBelowCount = 0;
    let obstructionCount = 0;
    let hazardCount = 0;
    let protectedHit = null;
    const {plannedFluids,isPlannedFluid}=require('../builder/planned-fluids');
    const expectedFluids=plannedFluids(blueprint);

    for (let x = 0; x < dims.width; x++) {
      for (let z = 0; z < dims.length; z++) {
        const groundBlock = bot.blockAt(start.offset(x, -1, z));
        if (!groundBlock || groundBlock.boundingBox === 'empty') {
          airBelowCount += 1;
        } else {
          solidGroundCount += 1;
        }

        for (let y = 0; y < dims.height; y++) {
          const p = start.offset(x, y, z);
          if (memoryManager) {
            const check = memoryManager.isProtectedPosition(p, bot.game?.dimension || 'overworld', { ignoredZoneNames: allowedProtectionNames });
            const isOwnZone =
              ownZonePrefix &&
              String(check.reason || '').toLowerCase().startsWith(String(ownZonePrefix).toLowerCase());
            if (check.protected && !isOwnZone && !protectedHit) {
              protectedHit = { pos: { x: p.x, y: p.y, z: p.z }, reason: check.reason };
            }
          }
          const blk = bot.blockAt(p);
          if (!blk) continue;
          if (['lava', 'flowing_lava', 'fire', 'soul_fire','water','flowing_water'].includes(blk.name) && !isPlannedFluid(expectedFluids,x,y,z,blk)) {
            hazardCount += 1;
          } else if (blk.boundingBox !== 'empty' && !isReplaceableGroundCover(blk)) {
            obstructionCount += 1;
          }
        }
      }
    }

    return {
      origin: { x: start.x, y: start.y, z: start.z },
      dimensions: dims,
      solidGroundCount,
      airBelowCount,
      obstructionCount,
      hazardCount,
      protectedConflict: protectedHit,
      suitable: !protectedHit && hazardCount === 0,
    };
  }

  /**
   * Execute a blueprint block-by-block in bottom-up order.
   */
  static async executeBlueprint(
    bot, origin, blueprint, options = {}
  ) {
    return require('./construction-action-context').withConstructionActions(bot, { ...options, origin, blueprint },
      () => BlueprintEngine._executeWithActions(bot, origin, blueprint, options));
  }

  static async _executeWithActions(bot, origin, blueprint, options = {}) {
    if (!options.abortSignal?.aborted && options.memoryManager?.teamCoordinator) {
      const result = await options.memoryManager.teamCoordinator.dispatch(bot, origin, blueprint, options);
      if (result) return result;
    }
    const previous = bot.pathfinder?.movements;
    if (previous && bot.pathfinder.setMovements) {
      const buildMovements = Object.assign(Object.create(Object.getPrototypeOf(previous)), previous, {
        canDig: false, allow1by1towers: false, allowParkour: false, scafoldingBlocks: [], scaffoldingBlocks: [],
      });
      bot.pathfinder.setMovements(buildMovements);
    }
    try {
      const { config, memoryManager, logger, abortSignal, clearMode, deadlineAt } = options;
      const start = new Vec3(Math.floor(origin.x), Math.floor(origin.y), Math.floor(origin.z));
      const ownZonePrefix = options.ownZonePrefix || `build_${blueprint.name}_${start.x}_${start.y}_${start.z}`.toLowerCase();
      if (clearMode && clearMode !== 'none') {
        const clearBudgetMs = deadlineAt ? Math.max(0, Math.min(35000, deadlineAt - Date.now() - 15000)) : 45000;
        if (clearBudgetMs > 0) {
          await BlueprintEngine.clearBuildArea(bot, start, blueprint, {
            config,
            memoryManager,
            logger,
            abortSignal,
            ownZonePrefix,
            clearMode,
            deadlineAt: Date.now() + clearBudgetMs,
          });
        }
      }
      return await BlueprintEngine._executeBlueprint(bot, origin, blueprint, options);
    } finally {
      stopPathfinder(bot);
      if (previous && bot.pathfinder.setMovements) bot.pathfinder.setMovements(previous);
    }
  }

  static async _executeBlueprint(
    bot,
    origin,
    blueprint,
    { config, memoryManager, logger, abortSignal, survivalBestEffort = false, maxPlacements = Infinity, deadlineAt = null, registerStructure = true, accessBlueprint = null, teamWorker = false } = {}
  ) {
    const start = new Vec3(Math.floor(origin.x), Math.floor(origin.y), Math.floor(origin.z));
    const maxBlocks = config?.safety?.maxBuildBlocks || 400;

    if ((blueprint.blocks || []).length > maxBlocks) {
      return {
        ok: false,
        errorCode: 'BLUEPRINT_TOO_LARGE',
        error: `Blueprint requires ${blueprint.blocks.length} blocks, exceeding MAX_BUILD_BLOCKS (${maxBlocks}).`,
      };
    }

    // Sort by placement phase (solid structural blocks before doors/torches/signs), then bottom-to-top
    const ordered = orderBuildBlocks(blueprint.blocks.filter(step => !step.skipPlacement).map(step=>
      isCreative(bot)&&step.block==='grass_block'&&bot.blockAt(start.offset(step.dx,step.dy,step.dz))?.name!=='grass_block'&&require('../builder/state-policy').hasOpaqueGrassCover(bot,start.offset(step.dx,step.dy,step.dz))
        ? {...step,block:'dirt',item:'dirt',properties:{}} : step));

    let placed = 0;
    let alreadyCorrect = 0;
    const failed = [];
    const changes = [];
    let pauseReason = null;
    let attempts = 0;
    const batchStartedAt = Date.now();
    const timings = { selectionMs: 0, navigationMs: 0, placementMs: 0, navigationFailures: 0, accessSample: [] };
    let lastProgressAt = batchStartedAt;
    let lastPlacementAt = 0;
    const delayMs = config?.safety?.buildPlacementDelayMs ?? 0;
    const defaultDeadline = Date.now() + (config?.safety?.buildBatchDurationMs ?? 150000);
    const deadline = Number.isFinite(deadlineAt) ? Math.min(defaultDeadline, deadlineAt) : defaultDeadline;

    // In strict mode, refuse designs with stateful blocks rather than altering orientations.
    if (!survivalBestEffort && !isCreative(bot)) {
      const unsupported = ordered.filter(step =>
        Object.keys(step.properties || parseProperties(step.rawBlockState)).length > 0 &&
        !matchesBlock(bot.blockAt(start.offset(step.dx, step.dy, step.dz)), step));
      if (unsupported.length) return { ok: false, errorCode: 'UNSUPPORTED_BLOCK_STATES',
        error: 'This survival builder cannot reliably place the required block states. No blocks changed; use a full-block schematic or paste this design using WorldEdit.',
        unsupported: [...new Set(unsupported.map(s => s.block))] };
    }

    // Place supported cells first, revisiting deferred/overhang cells once neighbors exist.
    const pending = ordered.filter(step => {
      const pos = start.offset(step.dx, step.dy, step.dz), live = bot.blockAt(pos);
      if (matchesBlock(live, step, { ignoreProperties: survivalBestEffort, placement: true }) || isCoveredDecayedGrass(bot, pos, step, live)) {
        alreadyCorrect++;
        return false;
      }
      return true;
    }).map((step) => ({ step, deferredOnce: false }));
    const perCellAttempts = new Map();
    if (!supportAttempts.has(bot)) supportAttempts.set(bot, new Set());
    const reachBackoff = teamWorker ? new Map() : getReachBackoffMap(bot, start, blueprint);
    const triedSupports = supportAttempts.get(bot);
    const leftoverSupports = [];
    let supportAttemptCount = 0, configuredStates = 0;
    let recoveredAccess = false, failuresSincePlacement = 0;
    const fixtureAccessTried=new Set();
    const fixtureOpenings=new Map();
    // Reachability, learned approach choices, temporary supports and hatches.
    const access = createAccessPlanner(bot, { start, blueprint: accessBlueprint || blueprint, config, memoryManager,
      enabled: isCreative(bot), setReachBounds, invalidateReachMap, currentReachMap, canStandReach, logger });
    const maxSupportAttempts = access.enabled ? (config?.safety?.maxTemporarySupports ?? 48) : 4;
    let supportsExhausted = false, hatchCount = 0;
    const hatchTried = new Set();
    if (!teamWorker) await access.cleanStrays({ abortSignal, deadline });
    while (pending.length) {
      if (placed >= maxPlacements || Date.now() >= deadline) { pauseReason = 'BATCH_LIMIT'; break; }
      if (Date.now() - lastProgressAt >= 10000) {
        logger?.info?.(`Build progress: ${placed} placed this batch; ${pending.length} queued; navigation ${Math.round(timings.navigationMs / 1000)}s, placement ${Math.round(timings.placementMs / 1000)}s; ${timings.navigationFailures} access failures.`);
        lastProgressAt = Date.now();
      }
      const selectionStartedAt = Date.now();
      let naturalFirstIdx = -1;
      // Rank policy:
      //  0 = fresh, reachable
      //  1 = deferred once within this batch
      //  2 = short-TTL transient reachBackoff (in-session, 90s)
      //  3 = persistent hopeless (reachable stand exists, failed >=3x with unchanged 3x4x3 surroundings; never opens a hatch)
      //  4 = truly sealed (no stand in ReachMap; eligible for openHatch)
      //  5 = restore-last hatch (opened own block; restored after interior targets)
      let naturalFirstRank = 9;
      let naturalFirstDistSq = Infinity;
      let naturalFirstPhase = Infinity;
      let naturalFirstLayer = Infinity;
      let nearbyIdx = -1;
      let nearbyDistSq = Infinity;
      let readyCandidates = 0;
      const nowMs = Date.now();
      for (let index = 0; index < pending.length; index++) {
        const candidate = pending[index].step;
        const cKey = `${candidate.dx},${candidate.dy},${candidate.dz}`;
        const backedOff = (reachBackoff.get(cKey) || 0) > nowMs;
        let rank = backedOff ? 2 : pending[index].deferredOnce ? 1 : 0;
        const pos = start.offset(candidate.dx, candidate.dy, candidate.dz);
        const liveCandidate = bot.blockAt(pos);
        if (matchesBlock(liveCandidate, candidate, { ignoreProperties: survivalBestEffort, placement: true }) || isCoveredDecayedGrass(bot, pos, candidate, liveCandidate) || isSnowCoveredSubstrate(bot, pos, candidate, liveCandidate)) {
          naturalFirstIdx = index;
          nearbyIdx = -1;
          break;
        }
        const reference = findReferenceBlock(bot, pos, candidate.properties, candidate.block);
        if (!reference) continue;
        readyCandidates++;
        const phase = candidate.phase || getSupportConstraint(candidate.block, candidate.properties).phase || 0;
        let distSq = bot.entity?.position ? bot.entity.position.distanceSquared(pos.offset(0.5, 0.5, 0.5)) : index;
        const standing = access.assess(pos, candidate, reference, cKey);
        if (standing) {
          rank = Math.max(rank, standing.rank);
          if (standing.pathLength !== null) distSq = standing.pathLength * standing.pathLength;
        }
        if (
          naturalFirstIdx < 0 ||
          rank < naturalFirstRank ||
          (standing && rank === naturalFirstRank && phase === naturalFirstPhase && candidate.dy === naturalFirstLayer && distSq < naturalFirstDistSq) ||
          (rank === naturalFirstRank && (phase < naturalFirstPhase || (phase === naturalFirstPhase && candidate.dy < naturalFirstLayer)))
        ) {
          naturalFirstIdx = index;
          naturalFirstRank = rank;
          naturalFirstDistSq = distSq;
          naturalFirstPhase = phase;
          naturalFirstLayer = candidate.dy;
        } else if (
          rank === naturalFirstRank &&
          naturalFirstDistSq > 3.6 * 3.6 &&
          phase === naturalFirstPhase &&
          candidate.dy === naturalFirstLayer &&
          distSq <= 4.0 * 4.0 &&
          distSq < nearbyDistSq
        ) {
          nearbyIdx = index;
          nearbyDistSq = distSq;
        }
        // Bound the search on very large saved plans. Keep scanning while only
        // deferred/backed-off cells have been seen so fresh cells run first.
        if (naturalFirstRank === 0 && (readyCandidates >= 128 || (readyCandidates >= 48 && naturalFirstDistSq <= 3.6 * 3.6))) break;
      }
      const readyIndex = nearbyIdx >= 0 ? nearbyIdx : naturalFirstIdx;
      timings.selectionMs += Date.now() - selectionStartedAt;
      // Before retrying a cell that already failed, make new cells buildable.
      const onlyProblemCells = access.enabled && readyIndex >= 0 && naturalFirstRank >= 2 && naturalFirstRank < 5;
      if (onlyProblemCells && !teamWorker && !supportsExhausted && supportAttemptCount < maxSupportAttempts &&
          config?.safety?.allowBlockBreaking !== false && typeof bot.dig === 'function') {
        const orphans = access.orphans(pending, findReferenceBlock);
        if (orphans.length) {
          const before = orphans.slice();
          const supportRes = await tryCreativeTemporarySupport(
            bot,
            { start, blueprint, pending: orphans, triedSupports, supportAttemptCount, maxSupportAttempts, config, memoryManager, logger, abortSignal, deadline, survivalBestEffort },
            { findTemporarySupport, findReferenceBlock }
          );
          supportAttemptCount += supportRes.attemptsUsed;
          placed += supportRes.placedDelta;
          changes.push(...supportRes.changes);
          leftoverSupports.push(...supportRes.leftoverSupports);
          if (supportRes.cancelled) return { ok: false, errorCode: 'CANCELLED', placed, alreadyCorrect, changes };
          access.changed();
          if (supportRes.supported) {
            const done = before.find(entry => !orphans.includes(entry));
            pending.splice(pending.indexOf(done), 1);
            continue;
          }
        }
        supportsExhausted = true;
      }
      // Still only truly sealed cells (rank 4, never reachable hopeless cells at rank 3):
      // open a hatch in our own plain blocks and restore it last.
      if (onlyProblemCells && naturalFirstRank === 4 && !teamWorker && hatchCount < 4) {
        const hatchTarget = pending[readyIndex].step;
        const hatchKey = `${hatchTarget.dx},${hatchTarget.dy},${hatchTarget.dz}`;
        if (!hatchTried.has(hatchKey)) {
          hatchTried.add(hatchKey);
          if (await access.openHatch(start.offset(hatchTarget.dx, hatchTarget.dy, hatchTarget.dz),
            hatchTarget, { abortSignal, deadline, pending })) {
            hatchCount++;
            continue;
          }
        }
      }
      if (readyIndex < 0) {
        if (supportAttemptCount >= maxSupportAttempts) { pauseReason = 'BATCH_LIMIT'; break; }
        if (!teamWorker && isCreative(bot) && config?.safety?.allowBlockBreaking !== false && typeof bot.dig === 'function') {
          const supportRes = await tryCreativeTemporarySupport(
            bot,
            { start, blueprint, pending, triedSupports, supportAttemptCount, maxSupportAttempts, config, memoryManager, logger, abortSignal, deadline, survivalBestEffort },
            { findTemporarySupport, findReferenceBlock }
          );
          supportAttemptCount += supportRes.attemptsUsed;
          placed += supportRes.placedDelta;
          changes.push(...supportRes.changes);
          leftoverSupports.push(...supportRes.leftoverSupports);
          if (supportRes.cancelled) {
            return { ok: false, errorCode: 'CANCELLED', placed, alreadyCorrect, changes };
          }
          if (supportRes.supported) continue;
        }
        // Temporary scaffolding fallback for elevated overhangs when spare scaffold material is available
        if (!isCreative(bot) && typeof bot.dig === 'function' && config?.safety?.allowBlockBreaking !== false) {
          const scaffoldRes = await trySurvivalScaffolding(
            bot,
            { start, pending, survivalBestEffort },
            { findBlockItemInInventory }
          );
          placed += scaffoldRes.placedDelta;
          changes.push(...scaffoldRes.changes);
          if (scaffoldRes.scaffoldFixed) continue;
        }

        pauseReason = 'NO_REFERENCE_BLOCK';
        const pendingPositions = new Set(pending.map(({ step }) => `${step.dx},${step.dy},${step.dz}`));
        for (const { step } of pending) {
          const neighbors = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
          const waitingFor = neighbors
            .filter(([dx, dy, dz]) => pendingPositions.has(`${step.dx + dx},${step.dy + dy},${step.dz + dz}`))
            .slice(0, 3)
            .map(([dx, dy, dz]) => ({ x: start.x + step.dx + dx, y: start.y + step.dy + dy, z: start.z + step.dz + dz }));
          failed.push({ pos: start.offset(step.dx, step.dy, step.dz), block: step.block,
            reason: waitingFor.length ? 'Support blocks are also pending' : 'No adjacent support block', waitingFor });
        }
        break;
      }
      const [entry] = pending.splice(readyIndex, 1);
      const { step, deferredOnce } = entry;
      const cellKey = `${step.dx},${step.dy},${step.dz}`;
      const cellTry = (perCellAttempts.get(cellKey) || 0) + 1;
      perCellAttempts.set(cellKey, cellTry);
      const deferOrFail = (reasonCode, reasonText, extra = {}) => {
        if (['BUILD_UNREACHABLE', 'BUILD_ACCESS_STALLED', 'FLIGHT_BLOCKED', 'FLIGHT_NOT_VERIFIED', 'FLIGHT_TIMEOUT'].includes(reasonCode)) {
          reachBackoff.set(cellKey, Date.now() + REACH_BACKOFF_MS);
        }
        if (!deferredOnce && cellTry < 2 && pending.length > 0) {
          pending.push({ step, deferredOnce: true });
          return false;
        }
        failed.push({ pos: start.offset(step.dx, step.dy, step.dz), block: step.block, errorCode: reasonCode, ...extra, reason: reasonText });
        if (!pauseReason) pauseReason = reasonCode;
        return true;
      };
      if (abortSignal?.aborted) {
        stopPathfinder(bot);
        return {
          ok: false,
          errorCode: 'CANCELLED',
          error: 'Build cancelled by user/system.',
          placed,
          alreadyCorrect,
          failedCount: failed.length,
        };
      }

      const targetPos = start.offset(step.dx, step.dy, step.dz);
      const existing = bot.blockAt(targetPos);

      if (matchesBlock(existing, step, { ignoreProperties: survivalBestEffort, placement: true }) || isCoveredDecayedGrass(bot, targetPos, step, existing)) {
        alreadyCorrect += 1;
        continue;
      }
      if (!existing) { failed.push({ pos: targetPos, block: step.block, reason: 'Chunk not loaded' }); pauseReason = 'CHUNK_NOT_LOADED'; break; }

      // Soil can change after project preflight (including trampling). Reconcile
      // the current source cell with the existing native conversion path rather
      // than treating ordinary dirt as a foreign structure or clearing it.
      const soil = require('../builder/placement-configuration');
      if (!teamWorker && isCreative(bot) && soil.isTillableBase(existing,step) &&
          checkBlockBreakPermission(bot,existing,config,memoryManager,{allowedProtectionNames:[
            `build_${(accessBlueprint||blueprint).name}_${start.x}_${start.y}_${start.z}`.toLowerCase()]}).allowed) {
        try {
          await reachBuildTarget(bot,targetPos,{config,abortSignal,deadlineAt:deadline,walkingTimeoutMs:6000,
            placementGoal:interactionGoal(bot,targetPos),logger});
          await soil.finishPlacement(bot,targetPos,step,step.properties||{}, {abortSignal});
          if(bot.blockAt(targetPos)?.name===step.block){configuredStates++;continue;}
        } catch(err) {
          if(err.code==='CANCELLED'||abortSignal?.aborted)throw err;
          deferOrFail(err.code||'SOIL_CONVERSION_DEFERRED',err.message);
          continue;
        }
      }

      // Skip replacing non-air solid blocks unless replaceable ground cover or unprotected natural terrain in Creative.
      const clearableTerrain =
        existing &&
        isCreative(bot) &&
        isNaturalTerrainBlock(existing.name) &&
        checkBlockBreakPermission(bot, existing, config, memoryManager).allowed;
      // A door of ours that was left open (walked or flown through, or an
      // interrupted run) only needs closing; it is not a foreign obstruction.
      if (existing && !survivalBestEffort && isCreative(bot) && typeof bot.activateBlock === 'function' &&
          step.block.endsWith('_door') && existing.name === step.block) {
        const wanted = step.properties || parseProperties(step.rawBlockState);
        const live = existing.getProperties?.() || {};
        if (wanted.open !== undefined && String(live.open) !== String(wanted.open) &&
            Object.entries(wanted).every(([k, v]) => k === 'open' || k === 'powered' || String(live[k]) === String(v))) {
          try {
            await reachBuildTarget(bot, targetPos, { abortSignal, config, deadlineAt: deadline,
              placementGoal: interactionGoal(bot, targetPos), walkingTimeoutMs: 12000, timeoutMs: 4000, logger });
            await setOpenState(bot, existing, wanted, { config, abortSignal, deadlineAt: deadline });
          } catch (_err) { /* reported below if the door still differs */ }
          if (matchesBlock(bot.blockAt(targetPos), step, { placement: true })) { configuredStates += 1; continue; }
        }
      }
      // The right plant is already there and only its growth stage differs.
      // Placing into it can only fail, so report it and carry on with the batch.
      if (existing && existing.name === step.block && existing.name !== 'air') {
        const wanted = step.properties || parseProperties(step.rawBlockState) || {};
        const live = existing.getProperties?.() || {};
        if (wanted.age !== undefined && String(live.age) !== String(wanted.age) &&
            Object.entries(wanted).every(([k, v]) => k === 'age' || String(live[k]) === String(v))) {
          failed.push({ pos: targetPos, block: step.block, errorCode: 'GROWTH_STATE_PENDING',
            reason: `Planted; growth stage is ${live.age}, the design expects ${wanted.age}.` });
          continue;
        }
      }
      if (
        existing &&
        existing.boundingBox !== 'empty' &&
        !isReplaceableGroundCover(existing) &&
        !clearableTerrain &&
        !['water', 'air', 'cave_air', 'void_air'].includes(existing.name)
      ) {
        if (!deferOrFail('POSITION_OCCUPIED', `Occupied by ${existing.name}`)) continue;
        break;
      }

      const itemKey = step.item || step.block;
      let item;
      try {
        item = await ensureBuildItem(bot, itemKey, { abortSignal });
      } catch (err) {
        failed.push({ pos: targetPos, block: itemKey, reason: err.message });
        pauseReason = err.code || 'CREATIVE_ITEM_REJECTED';
        break;
      }
      if (!item) {
        failed.push({ pos: targetPos, block: itemKey, reason: `Missing ${itemKey} in inventory` });
        pauseReason = 'MISSING_BUILD_MATERIALS'; break;
      }

      const properties = step.properties || parseProperties(step.rawBlockState);
      const goal = placementGoal(bot, targetPos, properties, step.block);
      const preRef = (goal && visibleReference(bot, goal, step.block, properties)) || findReferenceBlock(bot, targetPos, properties, step.block);
      if (goal?.facesPos && !goal.facesPos.length) {
        deferOrFail('NO_REFERENCE_BLOCK', 'No clickable reference surface for the requested block state; navigation was skipped.');
        continue;
      }
      const withinPreReach = goal ? Boolean(visibleReference(bot, goal, step.block, properties)) : preRef ? clickWithinReach(bot, preRef.referenceBlock, preRef.faceVector) : false;

      // Move within placement range (and eye-to-click reach) bounded strictly by batch deadline
      const remainingBeforeNav = deadline - Date.now();
      if (remainingBeforeNav <= 0) {
        pending.unshift(entry);
        pauseReason = 'BATCH_LIMIT';
        break;
      }
      const dist = bot.entity.position.distanceTo(targetPos);
      bot._lastBuildStand = null;
      const failuresBefore = timings.navigationFailures;
      const navRes = isCreative(bot)
        ? await navigateCreativeBuildStep(bot, {
            targetPos, step, entry, cellKey, preRef, goal, start, blueprint: accessBlueprint || blueprint, pending,
            fixtureAccessTried, fixtureOpenings, recoveredAccess, failuresSincePlacement,
            failed, timings, config, memoryManager, logger, abortSignal, deadline, deferOrFail,
            teamWorker: Boolean(teamWorker), reachBackoff,
            standScore: access.scorer(step, targetPos),
            // A walking search costs up to 20s; spend less on cells already known to be sealed.
            walkingTimeoutMs: naturalFirstRank >= 3 ? 6000 : 20000,
          })
        : await navigateSurvivalBuildStep(
            bot,
            { targetPos, entry, pending, goal, dist, withinPreReach, remainingBeforeNav, deadline, abortSignal, deferOrFail },
            { isInsideBotHitbox, stepOutOfBlock }
          );
      if (isCreative(bot)) {
        recoveredAccess = navRes.recoveredAccess;
        failuresSincePlacement = navRes.failuresSincePlacement;
      }
      if (timings.navigationFailures > failuresBefore) access.failed(targetPos);
      if (navRes.pauseReason) pauseReason = navRes.pauseReason;
      if (navRes.status === 'continue') continue;
      if (navRes.status === 'break') break;

      const refCandidates = goal
        ? [visibleReference(bot, goal, step.block, properties)].filter(Boolean)
        : findReferenceCandidates(bot, targetPos, properties, step.block);
      const ref = refCandidates[0] || null;
      if (!ref) {
        deferOrFail(goal ? 'NO_VISIBLE_FACE' : 'NO_REFERENCE_BLOCK', goal ? 'No reachable visible support face' : 'No adjacent solid reference block');
        continue;
      }
      if (!goal && !clickWithinReach(bot, ref.referenceBlock, ref.faceVector)) {
        const altInReach = refCandidates.find((c) => clickWithinReach(bot, c.referenceBlock, c.faceVector));
        if (!altInReach) {
          deferOrFail('BUILD_UNREACHABLE', 'Out of reach after navigation; no placement sent');
          continue;
        }
      }

      const placementStartedAt = Date.now();
      try {
        if (abortSignal?.aborted) {
          stopPathfinder(bot);
          return { ok: false, errorCode: 'CANCELLED', placed, alreadyCorrect };
        }
        await buildSleep(Math.max(0, lastPlacementAt + delayMs - Date.now()), abortSignal);
        if (abortSignal?.aborted) return { ok: false, errorCode: 'CANCELLED', placed, alreadyCorrect, changes };
        // Live servers reject block placement onto non-replaceable plants/flowers or tall grass; clear foliage first.
        const currentExisting = bot.blockAt(targetPos);
        if (
          !teamWorker &&
          currentExisting &&
          isReplaceableGroundCover(currentExisting) &&
          typeof bot.dig === 'function' &&
          config?.safety?.allowBlockBreaking !== false
        ) {
          try {
            await prepareCreativeBreak(bot);
            await bot.dig(currentExisting);
          } catch (_digErr) {
            // Continue; placeBlock may still overwrite thin snow/short grass
          }
        }
        if (bot.heldItem?.name !== item.name) await bot.equip(item, 'hand');
        const before = snapshotBlock(bot.blockAt(targetPos));
        const orderedRefs = goal
          ? [ref]
          : refCandidates.filter((c) => clickWithinReach(bot, c.referenceBlock, c.faceVector));
        const usableRefs = orderedRefs.length > 0 ? orderedRefs : [ref];
        for (let retry = 0; retry < 2; retry++) {
          if (abortSignal?.aborted) break;
          attempts++;
          let placementError;
          const live = bot.blockAt(targetPos);
          if (matchesBlock(live, step, { ignoreProperties: survivalBestEffort, placement: true })) { placed++; break; }
          if (!live || (!['air', 'cave_air', 'void_air'].includes(live.name) && !isReplaceableGroundCover(live))) {
            throw new Error(`Target occupied by ${live?.name || 'unloaded'} during retry`);
          }
          if (!isCreative(bot) && isInsideBotHitbox(bot, targetPos)) {
            await stepOutOfBlock(bot, targetPos, { abortSignal, deadlineAt: deadline });
            if (isInsideBotHitbox(bot, targetPos)) {
              throw new Error('Bot standing inside target block');
            }
          }
          const activeRef = usableRefs[Math.min(retry, usableRefs.length - 1)];
          const effectiveProperties = { ...properties };
          if (!effectiveProperties.facing) {
            const inferred = step.preferredFacing || (isHorizontalDirectionalBlock(step.block) ? inferDefaultFacing(bot, targetPos, step.block) : null);
            if (inferred) effectiveProperties.facing = inferred;
          }
          try { await placeWithState(bot, activeRef.referenceBlock, activeRef.faceVector, step, effectiveProperties, activeRef.delta, { abortSignal, deferInteractions: !survivalBestEffort }); }
          catch (err) { placementError = err; }
          lastPlacementAt = Date.now();
          const actual = bot.blockAt(targetPos);
          if (actual && actual.name !== before?.name) changes.push({ position: { x: targetPos.x, y: targetPos.y, z: targetPos.z }, before, after: snapshotBlock(actual) });
          if (matchesBlock(actual, step, { ignoreProperties: survivalBestEffort, placement: true })) { placed++; break; }
          if (actual && !['air', 'cave_air', 'void_air'].includes(actual.name) && !isReplaceableGroundCover(actual)) {
            const stateErr = new Error(placementError?.message || 'Placed block or state differs from blueprint; stopped without replace loop');
            stateErr.doNotDefer = true;
            throw stateErr;
          }
          if (retry === 1) throw placementError || new Error('Server did not confirm the requested block');
          await buildSleep(Math.max(delayMs, 100), abortSignal);
        }
      } catch (err) {
        if (err.doNotDefer) {
          failed.push({ pos: targetPos, block: step.block, expected: { ...properties }, actual: snapshotBlock(bot.blockAt(targetPos)), reason: err.message });
          pauseReason = 'PLACEMENT_NOT_VERIFIED';
          access.rejected(step, targetPos);
          break;
        }
        access.rejected(step, targetPos);
        if (!deferOrFail('PLACEMENT_NOT_VERIFIED', err.message, { expected: { ...properties }, actual: snapshotBlock(bot.blockAt(targetPos)) })) continue;
        break;
      } finally {
        timings.placementMs += Date.now() - placementStartedAt;
      }
      failuresSincePlacement=0;
      reachBackoff.delete(cellKey);
      access.placed(step, targetPos);
      if(fixtureOpenings.has(cellKey)&&matchesBlock(bot.blockAt(targetPos),step,{ignoreProperties:survivalBestEffort,placement:true})){
        for(const restore of fixtureOpenings.get(cellKey))pending.push({step:restore,deferredOnce:false});
        fixtureOpenings.delete(cellKey);
      }
    }

    // Allow neighbor-computed block states (stair corners, fences, walls, panes) to settle before final check.
    if (placed > 0 && ordered.some(step => /(?:_stairs|_fence|_pane|_wall)$/.test(step.block) || step.block === 'iron_bars')) {
      await buildSleep(100, abortSignal);
    }

    if(leftoverSupports.length) {
      access.addStrays(leftoverSupports);
      for(const pos of leftoverSupports)failed.push({pos,block:'cobblestone',errorCode:'TEMPORARY_SUPPORT_CLEANUP_PENDING',reason:'A temporary support could not be removed; exact coordinate retained for cleanup.'});
      pauseReason='TEMPORARY_SUPPORT_CLEANUP_PENDING';
    }
    // Finish physical assembly before opening gates. Opening each gate as it
    // is placed removes the click surface needed for the adjacent gate.
    if (!pending.length && !failed.length && !survivalBestEffort) {
      const gates = ordered.filter(step => step.block.endsWith('_fence_gate'));
      gates.sort((a,b) => bot.entity.position.distanceSquared(start.offset(a.dx,a.dy,a.dz)) - bot.entity.position.distanceSquared(start.offset(b.dx,b.dy,b.dz)));
      let gateExitAttempted=false;
      for (const step of gates) {
        const pos = start.offset(step.dx,step.dy,step.dz), props = step.properties || parseProperties(step.rawBlockState);
        if (matchesBlock(bot.blockAt(pos),step)) continue;
        if (abortSignal?.aborted) return {ok:false,errorCode:'CANCELLED',placed,correctedStates:configuredStates};
        if (Date.now()+1500>=deadline) {pauseReason='STATE_CONFIGURATION_BATCH';break;}
        let done = await setOpenState(bot,bot.blockAt(pos),props,{config,abortSignal,deadlineAt:deadline,logger});
        if(!done&&!gateExitAttempted&&!teamWorker&&isCreative(bot)&&Date.now()+3000<deadline){
          gateExitAttempted=true;
          const beforeExit=bot.entity.position.clone();
          const exit=await require('./build-access').ensureBuildAccess(bot,{origin:start,blueprint:accessBlueprint||blueprint},
            {config,memoryManager,logger,abortSignal,forceExit:true,allowedProtectionNames:[`build_${(accessBlueprint||blueprint).name}_${start.x}_${start.y}_${start.z}`.toLowerCase()]});
          if(exit.ok&&(exit.changed||bot.entity.position.distanceTo(beforeExit)>0.25))
            done=await setOpenState(bot,bot.blockAt(pos),props,{config,abortSignal,deadlineAt:deadline,logger});
        }
        if (done && matchesBlock(bot.blockAt(pos),step)) configuredStates++;
        else {failed.push({pos,block:step.block,expected:props,actual:snapshotBlock(bot.blockAt(pos)),errorCode:'GATE_CONFIGURATION_NOT_VERIFIED',reason:'Gate interaction was not confirmed after assembly; no block was destroyed.'});pauseReason='GATE_CONFIGURATION_NOT_VERIFIED';break;}
      }
    }

    // Failed support fingerprints survive empty batches; only changed local
    // geometry permits another attempt at the same support path.
    access.save();

    // Verify placed blocks & register structure protection
    let verifiedCount = 0;
    for (const step of ordered) {
      const targetPos = start.offset(step.dx, step.dy, step.dz);
      const blk = bot.blockAt(targetPos);
      if (matchesBlock(blk, step, { ignoreProperties: survivalBestEffort }) || isCoveredDecayedGrass(bot, targetPos, step, blk) || isSnowCoveredSubstrate(bot, targetPos, step, blk)) {
        verifiedCount += 1;
      } else if (!pending.length && pauseReason !== 'STATE_CONFIGURATION_BATCH' && failed.length < 5 && !survivalBestEffort && matchesBlock(blk, step, { placement: true })) {
        failed.push({
          pos: targetPos,
          block: step.block,
          expected: step.properties || parseProperties(step.rawBlockState),
          actual: snapshotBlock(blk),
          reason: 'Neighbor-dependent state did not match after all placement dependencies were processed. Do not mine and replace this correctly oriented block.',
        });
        pauseReason ||= 'NEIGHBOR_STATE_MISMATCH';
      }
    }

    if (registerStructure && memoryManager && placed > 0) {
      const dims = blueprint.dimensions || _computeBounds(blueprint.blocks);
      memoryManager.addProtectedZone({
        name: `build_${blueprint.name}_${start.x}_${start.y}_${start.z}`,
        dimension: bot.game?.dimension || 'overworld',
        min: start,
        max: start.offset(dims.width - 1, dims.height - 1, dims.length - 1),
        reason: `Constructed ${blueprint.name}`,
      });
      if (logger) {
        logger.info(`Registered protected zone for "${blueprint.name}" at (${start.x}, ${start.y}, ${start.z}).`);
      }
    }

    const complete = failed.length === 0 && verifiedCount === ordered.length;
    const temporaryReachFailures = failed.length > 0 && failed.every(f => [
      'BUILD_UNREACHABLE', 'BUILD_ACCESS_STALLED', 'FLIGHT_BLOCKED', 'FLIGHT_NOT_VERIFIED', 'FLIGHT_TIMEOUT', 'NO_VISIBLE_FACE', 'POSITION_OCCUPIED_BY_BOT', 'GROWTH_STATE_PENDING',
    ].includes(f.errorCode));
    // A deadline after real progress is a saved batch, not permission for the
    // model to replace the schematic workflow. Keep diagnostics for retry.
    const inProgress = !failed.length && pauseReason === 'STATE_CONFIGURATION_BATCH' ||
      ['BATCH_LIMIT', 'BUILD_ACCESS_STALLED'].includes(pauseReason) && (!failed.length || (placed > 0 && temporaryReachFailures));
    if (registerStructure && complete && memoryManager) {
      memoryManager.saveConstructedStructure?.({
        name: `build_${blueprint.name}_${start.x}_${start.y}_${start.z}`.toLowerCase(),
        blueprintName: blueprint.name,
        template: blueprint.template || null,
        dimension: bot.game?.dimension || 'overworld',
        origin: { x: start.x, y: start.y, z: start.z },
        dimensions: blueprint.dimensions || _computeBounds(blueprint.blocks),
        blocks: ordered.slice(0, 400).map((s) => ({
          dx: s.dx,
          dy: s.dy,
          dz: s.dz,
          block: s.block,
          ...(s.properties && Object.keys(s.properties).length ? { properties: s.properties } : {}),
        })),
      });
    }

    if (changes.length > 0 && memoryManager) {
      memoryManager.recordBuildEditHistory?.({
        dimension: bot.game?.dimension || 'overworld',
        description: `Built ${blueprint.name} (${changes.length} change(s))`,
        changes,
      });
    }

    return {
      ok: complete || inProgress,
      complete,
      status: complete ? 'complete' : inProgress ? 'in_progress' : 'paused',
      pauseReason,
      attempts,
      timings: { ...timings, elapsedMs: Date.now() - batchStartedAt },
      temporarySupports: { attempts: supportAttemptCount, leftover: leftoverSupports.length, hatchesOpened: hatchCount },
      changeCount: changes.length,
      changes: changes.slice(-5),
      remainingBlocks: ordered.length - verifiedCount,
      ...(!complete && !inProgress
        ? {
            errorCode: pauseReason==='BUILD_ACCESS_STALLED'?'BUILD_ACCESS_STALLED':'BUILD_INCOMPLETE',
            error: `Build incomplete: ${verifiedCount}/${ordered.length} blocks verified; ${failed.length} placement failures${pauseReason ? ` (${pauseReason})` : ''}.${failed[0]?.pos ? ` First blocker: ${failed[0].block} at (${failed[0].pos.x},${failed[0].pos.y},${failed[0].pos.z}); ${failed[0].reason}${failed[0].expected ? `; expected ${JSON.stringify(failed[0].expected)}, actual ${JSON.stringify(failed[0].actual)}` : ''}.` : ''}`,
          }
        : {}),
      blueprint: blueprint.name,
      origin: { x: start.x, y: start.y, z: start.z },
      bounds: {
        minX: start.x,
        minY: start.y,
        minZ: start.z,
        maxX: start.x + (blueprint.dimensions || _computeBounds(blueprint.blocks)).width - 1,
        maxY: start.y + (blueprint.dimensions || _computeBounds(blueprint.blocks)).height - 1,
        maxZ: start.z + (blueprint.dimensions || _computeBounds(blueprint.blocks)).length - 1,
      },
      totalPlanned: ordered.length,
      placed,
      correctedStates: configuredStates,
      alreadyCorrect,
      verifiedCount,
      failedCount: failed.length,
      failedSample: failed.slice(0, 20).map(failure => {
        if (!failure.pos) return failure;
        const step = ordered.find(s => start.x + s.dx === failure.pos.x && start.y + s.dy === failure.pos.y && start.z + s.dz === failure.pos.z);
        if (!step) return failure;
        const pos = new Vec3(failure.pos.x, failure.pos.y, failure.pos.z);
        const contract = resolveBlockContract(step);
        const support = evaluateBlockSupport(contract, pos, p => bot.blockAt(p));
        return { ...failure, expected: failure.expected ?? contract.properties,
          actual: snapshotBlock(bot.blockAt(pos)),
          dependency: { permanent: support.dependency || null,
            adjacent: [[0,-1,0],[0,1,0],[-1,0,0],[1,0,0],[0,0,-1],[0,0,1]].map(offset => {
              const p = pos.offset(...offset);
              return { position: { x: p.x, y: p.y, z: p.z }, actual: snapshotBlock(bot.blockAt(p)) };
            }) } };
      }),
    };
  }

  /**
   * Pre-clear/nuke natural terrain or arbitrary non-protected obstacles inside a build footprint
   * top-down so falling sand/gravel/leaves clear cleanly and blueprint blocks have open space.
   */
  static async clearBuildArea(
    bot,
    origin,
    blueprint,
    { config, memoryManager, logger, abortSignal, ownZonePrefix = null, clearMode = 'terrain', maxClears = 1500, deadlineAt = null } = {}
  ) {
    if (!bot || typeof bot.dig !== 'function' || config?.safety?.allowBlockBreaking === false || clearMode === 'none') {
      return { ok: true, skipped: true, clearedCount: 0, remainingCount: 0, changes: [] };
    }
    const start = new Vec3(Math.floor(origin.x), Math.floor(origin.y), Math.floor(origin.z));
    const dims = blueprint?.dimensions || _computeBounds(blueprint?.blocks || []);
    const { equipBestToolForBlock } = require('../tools/mining');

    // Index all planned target blocks (including skipPlacement upper halves of doors/beds) so clearBuildArea never destroys them
    const plannedMap = new Map();
    for (const step of blueprint?.blocks || []) {
      plannedMap.set(`${step.dx},${step.dy},${step.dz}`, step);
    }

    const targets = [];
    // Scan top-down (high dy -> 0) so gravity blocks & canopies clear cleanly
    for (let dy = dims.height - 1; dy >= 0; dy--) {
      for (let dx = 0; dx < dims.width; dx++) {
        for (let dz = 0; dz < dims.length; dz++) {
          const p = start.offset(dx, dy, dz);
          const blk = bot.blockAt(p);
          if (!blk || ['air', 'cave_air', 'void_air'].includes(blk.name)) continue;
          if (FOLIAGE_HAZARDS.has(normalizeMinecraftName(blk.name))) continue;

          if (memoryManager) {
            const check = memoryManager.isProtectedPosition(p);
            const isOwnZone = ownZonePrefix && String(check.reason || '').toLowerCase().startsWith(String(ownZonePrefix).toLowerCase());
            if (check.protected && !isOwnZone) continue;
          }

          const planned = plannedMap.get(`${dx},${dy},${dz}`);
          if (planned && matchesBlock(blk, planned, { ignoreProperties: true })) continue;

          if (clearMode === 'terrain' && !isNaturalSiteObstacle(blk)) continue;
          targets.push({ pos: p, block: blk });
        }
      }
    }

    let clearedCount = 0;
    const changes = [];
    const clearDeadline = Number.isFinite(deadlineAt) ? deadlineAt : Date.now() + 90000;
    for (const entry of targets) {
      if (abortSignal?.aborted || clearedCount >= maxClears || Date.now() >= clearDeadline) break;
      const live = bot.blockAt(entry.pos);
      if (!live || ['air', 'cave_air', 'void_air'].includes(live.name)) continue;

      try {
        const readyToClear = isCreative(bot)
          ? await prepareClearTargetCreative(bot, entry.pos, { abortSignal, config })
          : await prepareClearTargetSurvival(bot, entry.pos, live);
        if (!readyToClear) continue;

        if (abortSignal?.aborted) break;
        const before = snapshotBlock(live);
        await bot.dig(live);
        const after = bot.blockAt(entry.pos);
        if (!after || ['air', 'cave_air', 'void_air'].includes(after.name)) {
          clearedCount += 1;
          changes.push({ position: { x: entry.pos.x, y: entry.pos.y, z: entry.pos.z }, before, after: snapshotBlock(after) });
        }
      } catch (_err) {
        if (abortSignal?.aborted) break;
        // Skip stubborn cell and continue clearing remaining footprint
      }
    }

    if (changes.length > 0 && memoryManager) {
      memoryManager.recordBuildEditHistory?.({
        dimension: bot.game?.dimension || 'overworld',
        description: `Pre-build site clear (${clearedCount} block(s), mode=${clearMode})`,
        changes,
      });
    }
    if (logger && clearedCount > 0) {
      logger.info(`Cleared ${clearedCount} obstacle block(s) inside build area (mode=${clearMode}) at (${start.x}, ${start.y}, ${start.z}).`);
    }

    return {
      ok: true,
      clearedCount,
      remainingCount: Math.max(0, targets.length - clearedCount),
      changes: changes.slice(-10),
    };
  }

  /**
   * Dedicated block-state correction pass: toggles openable states in-place when possible,
   * rebuilds incomplete 2-block objects (doors/beds) atomically, or breaks and replaces
   * wrong-orientation blocks with computed look angles and face deltas.
   */
  static async correctMismatchedStates(
    bot,
    origin,
    mismatches,
    { config, memoryManager, logger, abortSignal, maxCorrections = 40, deadlineAt = null, survivalBestEffort = false, skipKeys = null } = {}
  ) {
    const CONTROLLABLE_STATE_KEYS = new Set([
      'facing', 'half', 'axis', 'type', 'open', 'part', 'face', 'hanging', 'orientation', 'rotation', 'layers',
    ]);
    const start = new Vec3(Math.floor(origin.x), Math.floor(origin.y), Math.floor(origin.z));
    if (!Array.isArray(mismatches) || mismatches.length === 0) {
      return { ok: true, correctedCount: 0, remainingCount: 0, changes: [], remaining: [] };
    }

    let correctedCount = 0;
    const remaining = [];
    const changes = [];
    const handledKeys = new Set();
    const budget = Math.max(1, Math.min(maxCorrections, mismatches.length));

    for (const issue of mismatches) {
      if (abortSignal?.aborted || (Number.isFinite(deadlineAt) && Date.now() >= deadlineAt)) {
        remaining.push(issue);
        continue;
      }
      const cell = issue.cell;
      const targetPos = cell
        ? start.offset(cell.dx, cell.dy, cell.dz)
        : new Vec3(Math.floor(issue.x), Math.floor(issue.y), Math.floor(issue.z));
      const key = `${targetPos.x},${targetPos.y},${targetPos.z}`;
      if(cell&&matchesBlock(bot.blockAt(targetPos),cell))continue;
      if (handledKeys.has(key) || skipKeys?.has(key) || !cell) {
        remaining.push(issue);
        continue;
      }
      if (correctedCount + remaining.length >= budget) {
        remaining.push(issue);
        continue;
      }

      const props = cell.properties || parseProperties(cell.rawBlockState);
      const live = bot.blockAt(targetPos);

      // 1. Toggle open/closed doors, trapdoors, fence gates in-place without breaking (skip in survivalBestEffort; try once per key)
      if (
        !survivalBestEffort &&
        live &&
        live.name === cell.block &&
        props.open !== undefined &&
        typeof bot.activateBlock === 'function'
      ) {
        const liveProps = live.getProperties?.() || {};
        const oppositeFacing = { north: 'south', south: 'north', east: 'west', west: 'east' }[props.facing];
        const differsOnlyByOpen = Object.entries(props).every(
          ([k, v]) => k === 'open' || isNeighborProperty(cell.block, k) ||
            (cell.block.endsWith('_fence_gate') && k === 'facing' && liveProps.facing === oppositeFacing) || String(liveProps[k]) === String(v)
        );
        if (differsOnlyByOpen && (String(liveProps.open) !== String(props.open) ||
            (cell.block.endsWith('_fence_gate') && props.facing && props.facing !== liveProps.facing))) {
          skipKeys?.add(key);
          try {
            if (isCreative(bot) && !cell.block.endsWith('_fence_gate')) await reachBuildTarget(bot, targetPos, { abortSignal, config, deadlineAt, placementGoal:interactionGoal(bot,targetPos), walkingTimeoutMs:12000, timeoutMs:4000, logger });
            await setOpenState(bot, live, props, { abortSignal, config, deadlineAt, logger });
            const after = bot.blockAt(targetPos);
            if (matchesBlock(after, cell, { placement: !cell.block.endsWith('_fence_gate') })) {
              handledKeys.add(key);
              if(cell.block.endsWith('_door')&&['lower','upper'].includes(props.half)){
                const partner=targetPos.offset(0,props.half==='lower'?1:-1,0);
                if(bot.blockAt(partner)?.name===cell.block){
                  handledKeys.add(`${partner.x},${partner.y},${partner.z}`);
                  const pairDeadline=Math.min(deadlineAt||Infinity,Date.now()+1200);
                  while(String(bot.blockAt(partner)?.getProperties?.().open)!==String(props.open)&&Date.now()<pairDeadline&&!abortSignal?.aborted)await buildSleep(25,abortSignal);
                  if(abortSignal?.aborted||String(bot.blockAt(partner)?.getProperties?.().open)!==String(props.open)){
                    remaining.push({...issue,reason:'Door interaction was not confirmed on both halves; no second toggle sent.'});continue;
                  }
                }
              }
              correctedCount += 1;
              continue;
            }
          } catch (_err) {
            // Leave a precise, resumable interaction blocker; don't rebuild it.
          }
          remaining.push(cell.block.endsWith('_fence_gate')?{...issue,reason:'Gate interaction access or acknowledgement was not confirmed.'}:issue);
          continue;
        }
      }

      // Skip breaking already-placed blocks in survival_best_effort mode, or when differences are purely auto-computed properties (shape, distance, waterlogged, etc.).
      if (survivalBestEffort && issue.reason !== 'Missing automatic half') {
        remaining.push(issue);
        continue;
      }
      if (live && live.name === cell.block && issue.reason !== 'Missing automatic half') {
        const liveProps = live.getProperties?.() || {};
        // Never dig an already-waterlogged block to fix non-open properties (would lose the water source).
        if (String(props.waterlogged) === 'true' && String(liveProps.waterlogged) === 'true') {
          remaining.push(issue);
          continue;
        }
        const hasControllableDiff = Object.entries(props).some(
          ([k, v]) => CONTROLLABLE_STATE_KEYS.has(k) && !isNeighborProperty(cell.block, k) && String(liveProps[k]) !== String(v)
        );
        if (!hasControllableDiff) {
          remaining.push(issue);
          continue;
        }
        if (!canRepairPlacedState(cell)) {
          // Never erase container contents or sign text to fix an orientation.
          // Automatic halves and safe in-place open toggles use separate paths.
          remaining.push(issue);
          continue;
        }
      }

      if (typeof bot.dig !== 'function' || config?.safety?.allowBlockBreaking === false) {
        remaining.push(issue);
        continue;
      }

      // 2. Atomic 2-block object anchor resolution (doors & beds)
      let anchorPos = targetPos;
      let anchorCell = cell;
      if (issue.reason === 'Missing automatic half') {
        if (cell.block.endsWith('_door') && props.half === 'upper') {
          anchorPos = targetPos.offset(0, -1, 0);
          anchorCell = { ...cell, dy: cell.dy - 1, properties: { ...props, half: 'lower' } };
        } else if (cell.block.endsWith('_bed') && props.part === 'head') {
          const offsets = { north: new Vec3(0, 0, 1), south: new Vec3(0, 0, -1), east: new Vec3(-1, 0, 0), west: new Vec3(1, 0, 0) };
          const footOffset = offsets[props.facing] || new Vec3(0, 0, 1);
          anchorPos = targetPos.plus(footOffset);
          anchorCell = { ...cell, dx: cell.dx + footOffset.x, dy: cell.dy, dz: cell.dz + footOffset.z, properties: { ...props, part: 'foot' } };
        }
      }
      const anchorKey = `${anchorPos.x},${anchorPos.y},${anchorPos.z}`;
      if (handledKeys.has(anchorKey) || skipKeys?.has(anchorKey)) {
        remaining.push(issue);
        continue;
      }

      const itemKey = anchorCell.item || anchorCell.block;
      let item;
      try {
        item = await ensureBuildItem(bot, itemKey, { abortSignal });
      } catch (err) {
        remaining.push({...issue,reason:`Repair material unavailable (${err.code||'ERROR'}): ${err.message}`});
        continue;
      }
      if (!item) {
        remaining.push(issue);
        continue;
      }

      // Mark key attempted BEFORE digging so we never repeatedly break & re-place the same cell across retries/batches.
      skipKeys?.add(key);
      skipKeys?.add(anchorKey);

      const anchorBlock = bot.blockAt(anchorPos);
      if (anchorBlock && !['air', 'cave_air', 'void_air'].includes(anchorBlock.name)) {
        try {
          if (isCreative(bot)) {
            await reachBuildTarget(bot, anchorPos, { abortSignal, config, deadlineAt, placementGoal:interactionGoal(bot,anchorPos), walkingTimeoutMs:12000, timeoutMs:4000, logger });
          } else if (bot.pathfinder?.goto && bot.entity.position.distanceTo(anchorPos) > 4.2) {
            let navTimer = null;
            await Promise.race([
              bot.pathfinder.goto(new goals.GoalNear(anchorPos.x, anchorPos.y, anchorPos.z, 2)),
              new Promise((_, reject) => { navTimer = setTimeout(() => reject(new Error('Correction dig nav timed out')), 4500); }),
            ]).catch(() => stopPathfinder(bot)).finally(() => { if (navTimer) clearTimeout(navTimer); });
          }
          await prepareCreativeBreak(bot);
          const before = snapshotBlock(anchorBlock);
          await bot.dig(anchorBlock);
          changes.push({ position: { x: anchorPos.x, y: anchorPos.y, z: anchorPos.z }, before, after: snapshotBlock(bot.blockAt(anchorPos)) });
        } catch (err) {
          remaining.push({...issue,reason:`Repair access/break failed (${err.code||'ERROR'}): ${err.message}`});
          continue;
        }
      }

      const anchorProps = anchorCell.properties || parseProperties(anchorCell.rawBlockState);
      const goal = placementGoal(bot, anchorPos, anchorProps, anchorCell.block);
      const ref = (goal && visibleReference(bot, goal, anchorCell.block, anchorProps)) || findReferenceBlock(bot, anchorPos, anchorProps, anchorCell.block);
      if (!ref) {
        remaining.push({...issue,reason:'Repair needs a valid support face after removing the incorrect block.'});
        continue;
      }
      if (isCreative(bot)) {
        try {
          await reachBuildTarget(bot, anchorPos, { ...ref, abortSignal, config, deadlineAt, placementGoal:goal, walkingTimeoutMs:12000, timeoutMs:4000, logger });
        } catch (err) {
          remaining.push({...issue,reason:`Repair placement access failed (${err.code||'ERROR'}): ${err.message}`});
          continue;
        }
      } else if (!clickWithinReach(bot, ref.referenceBlock, ref.faceVector)) {
        remaining.push(issue);
        continue;
      }

      try {
        if (bot.heldItem?.name !== item.name) await bot.equip(item, 'hand');
        const beforePlace = snapshotBlock(bot.blockAt(anchorPos));
        await placeWithState(bot, ref.referenceBlock, ref.faceVector, anchorCell, anchorProps, ref.delta, {abortSignal});
        const after = bot.blockAt(targetPos);
        const afterAnchor = bot.blockAt(anchorPos);
        if (afterAnchor && afterAnchor.name !== beforePlace?.name) {
          changes.push({ position: { x: anchorPos.x, y: anchorPos.y, z: anchorPos.z }, before: beforePlace, after: snapshotBlock(afterAnchor) });
        }
        handledKeys.add(key);
        handledKeys.add(anchorKey);
        if (matchesBlock(after, cell)) {
          correctedCount += 1;
        } else {
          remaining.push({...issue,reason:`Repair placed a different state: ${JSON.stringify(snapshotBlock(after))}`});
        }
      } catch (err) {
        remaining.push({...issue,reason:`Repair placement failed (${err.code||'ERROR'}): ${err.message}`});
      }
    }

    if (changes.length > 0 && memoryManager) {
      memoryManager.recordBuildEditHistory?.({
        dimension: bot.game?.dimension || 'overworld',
        description: `Corrected ${correctedCount} block state(s)`,
        changes,
      });
    }

    if (logger && correctedCount > 0) {
      logger.info(`State correction pass repaired ${correctedCount} block(s); ${remaining.length} state mismatch(es) left.`);
    }
    return {
      ok: remaining.length === 0,
      correctedCount,
      remainingCount: remaining.length,
      changes,
      remaining,
    };
  }
}

function findTemporarySupport(bot, target, properties, blockName = null) {
  if (!require('../builder/block-contract').resolveBlockContract({ block: blockName, properties }, { registry: bot.registry }).temporarySupport.allowed) return null;
  const half = properties?.half || properties?.type;
  const support = getSupportConstraint(blockName, properties || {});
  const directions = [new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, 1, 0)];
  for (const dir of directions) {
    if (!legalReferenceDirection(blockName, properties, dir)) continue;
    if (support.referenceOffset && !dir.equals(new Vec3(...support.referenceOffset))) continue;
    if ((half === 'top' && dir.y === -1) || (half === 'bottom' && dir.y === 1)) continue;
    const pos = target.plus(dir);
    const live = bot.blockAt(pos);
    if (!live || !['air', 'cave_air', 'void_air'].includes(live.name) || isInsideBotHitbox(bot, pos)) continue;
    const ref = findReferenceBlock(bot, pos, null, 'cobblestone');
    if (ref) return { pos, ref };
  }
  // Search outward from legal target supports. Reverse the found path so every
  // temporary block is placed against an already-existing/verified predecessor.
  const queue = [], seen = new Set([target.toString()]);
  for (const dir of directions) {
    if (!legalReferenceDirection(blockName, properties, dir)) continue;
    if (support.referenceOffset && !dir.equals(new Vec3(...support.referenceOffset))) continue;
    if ((half==='top' && dir.y===-1)||(half==='bottom' && dir.y===1)) continue;
    queue.push([target.plus(dir)]);
  }
  const queued = new Set(queue.map(path=>path[0].toString()));
  for(let i=0;i<queue.length && i<1024;i++) {
    const path=queue[i],pos=path[path.length-1],key=pos.toString();
    if(seen.has(key))continue;
    seen.add(key);
    const live=bot.blockAt(pos);
    if(!live||!['air','cave_air','void_air'].includes(live.name)||isInsideBotHitbox(bot,pos))continue;
    if(findReferenceBlock(bot,pos,null,'cobblestone'))return {pos:path[0],chain:path.slice().reverse().map(pos=>({pos}))};
    if(path.length>=8)continue;
    for(const dir of directions) {
      const next=pos.plus(dir),nextKey=next.toString();
      if(!seen.has(nextKey)&&!queued.has(nextKey)){queued.add(nextKey);queue.push([...path,next]);}
    }
  }
  return null;
}

function findBlockItemInInventory(bot, blockName) {
  const items = bot.inventory?.items() || [];
  const exact = items.find((i) => normalizeMinecraftName(i.name) === blockName);
  if (exact) return exact;
  // Allow any plank/log variant if generic fallback needed? Keep strict unless exact match exists.
  return null;
}

function isInsideBotHitbox(bot, targetPos) {
  const feet = bot.entity?.position?.floored?.();
  if (!feet) return false;
  return feet.x === targetPos.x && feet.z === targetPos.z && (targetPos.y === feet.y || targetPos.y === feet.y + 1);
}

async function stepOutOfBlock(bot, targetPos, { abortSignal = null, deadlineAt = null, maxAttempts = 4 } = {}) {
  if (!isInsideBotHitbox(bot, targetPos) || typeof bot.pathfinder?.goto !== 'function') {
    return !isInsideBotHitbox(bot, targetPos);
  }
  const feet = bot.entity?.position?.floored?.();
  const baseY = feet ? feet.y : targetPos.y;
  const candidateOffsets = [
    [1, 0], [-1, 0], [0, 1], [0, -1],
    [2, 0], [-2, 0], [0, 2], [0, -2],
    [1, 1], [-1, -1], [1, -1], [-1, 1],
  ];
  let stepAttempts = 0;
  for (const dy of [0, -1, 1]) {
    for (const [dx, dz] of candidateOffsets) {
      if (abortSignal?.aborted || stepAttempts >= maxAttempts) return !isInsideBotHitbox(bot, targetPos);
      if (Number.isFinite(deadlineAt) && Date.now() >= deadlineAt) return !isInsideBotHitbox(bot, targetPos);
      const standPos = new Vec3(targetPos.x + dx, baseY + dy, targetPos.z + dz);
      if (standPos.x === targetPos.x && standPos.z === targetPos.z && (targetPos.y === standPos.y || targetPos.y === standPos.y + 1)) {
        continue;
      }
      const standBlock = bot.blockAt?.(standPos);
      const headBlock = bot.blockAt?.(standPos.offset(0, 1, 0));
      const floorBlock = bot.blockAt?.(standPos.offset(0, -1, 0));
      const clearFeet = !standBlock || standBlock.boundingBox === 'empty';
      const clearHead = !headBlock || headBlock.boundingBox === 'empty';
      const solidFloor = !floorBlock || floorBlock.boundingBox === 'block';
      if (!clearFeet || !clearHead || !solidFloor) continue;
      stepAttempts += 1;
      const stepTimeoutMs = Number.isFinite(deadlineAt)
        ? Math.min(1800, Math.max(250, deadlineAt - Date.now()))
        : 1800;
      let stepTimer = null;
      try {
        await Promise.race([
          bot.pathfinder.goto(new goals.GoalBlock(standPos.x, standPos.y, standPos.z)),
          new Promise((_, reject) => {
            stepTimer = setTimeout(() => reject(new Error('Step-out timed out')), stepTimeoutMs);
          }),
        ]);
      } catch (_err) {
        stopPathfinder(bot);
      } finally {
        if (stepTimer) clearTimeout(stepTimer);
      }
      if (!isInsideBotHitbox(bot, targetPos)) return true;
    }
  }
  return !isInsideBotHitbox(bot, targetPos);
}

function findReferenceCandidates(bot, targetPos, properties = null, blockName = null) {
  const support = getSupportConstraint(blockName, properties || {}, bot, targetPos);
  if (support.referenceOffset) {
    const dir = new Vec3(...support.referenceOffset), neighbor = bot.blockAt(targetPos.plus(dir));
    if (isSignChainReference(neighbor, blockName, properties)) return [{ referenceBlock: neighbor, faceVector: dir.scaled(-1), delta: new Vec3(...signClickOffset(properties.facing)) }];
    return isUsableReference(neighbor) ? [{ referenceBlock: neighbor, faceVector: dir.scaled(-1) }] : [];
  }
  if (support.bottomOnly) {
    const belowPos = targetPos.offset(0, -1, 0);
    const below = bot.blockAt(belowPos);
    if (!below) return [];
    const belowName = normalizeMinecraftName(below.name);
    if (support.validBaseBlocks) {
      if (!support.validBaseBlocks.has(belowName)) return [];
      return [{ referenceBlock: below, faceVector: new Vec3(0, 1, 0) }];
    }
    if (isUsableReference(below)||isBannerReference(below,blockName)) {
      const faceVector=new Vec3(0,1,0);
      return [{ referenceBlock: below, faceVector,delta:referenceClickPoints(below,faceVector,properties||{},blockName)[0] }];
    }
    return [];
  }

  const preferTop = properties?.half === 'top' || properties?.type === 'top';
  const offsets = preferTop
    ? [
        new Vec3(0, 1, 0),
        new Vec3(1, 0, 0),
        new Vec3(-1, 0, 0),
        new Vec3(0, 0, 1),
        new Vec3(0, 0, -1),
        new Vec3(0, -1, 0),
      ]
    : [
        new Vec3(0, -1, 0), // Place on top of block below (most natural)
        new Vec3(1, 0, 0),
        new Vec3(-1, 0, 0),
        new Vec3(0, 0, 1),
        new Vec3(0, 0, -1),
        new Vec3(0, 1, 0),
      ];

  const normal = [];
  const interactive = [];
  for (const dir of offsets) {
    if (!legalReferenceDirection(blockName, properties, dir)) continue;
    const neighborPos = targetPos.plus(dir);
    if ((preferTop && dir.y === -1) || ((properties?.half === 'bottom' || properties?.type === 'bottom') && dir.y === 1)) continue;
    const neighbor = bot.blockAt(neighborPos);
    if (isUsableReference(neighbor)) {
      const faceVector = dir.scaled(-1);
      const points = referenceClickPoints(neighbor,faceVector,properties || {},blockName);
      if (!points.length) continue;
      const candidate = {
        referenceBlock: neighbor,
        faceVector,
        delta: points[0],
      };
      if (isInteractiveBlock(neighbor.name)) interactive.push(candidate);
      else normal.push(candidate);
    }
  }
  return [...normal, ...interactive];
}

function findReferenceBlock(bot, targetPos, properties = null, blockName = null) {
  return findReferenceCandidates(bot, targetPos, properties, blockName)[0] || null;
}

function _computeBounds(blocks) {
  if (!blocks || blocks.length === 0) return { width: 1, height: 1, length: 1 };
  let maxX = 0;
  let maxY = 0;
  let maxZ = 0;
  for (const b of blocks) {
    if (b.dx > maxX) maxX = b.dx;
    if (b.dy > maxY) maxY = b.dy;
    if (b.dz > maxZ) maxZ = b.dz;
  }
  return { width: maxX + 1, height: maxY + 1, length: maxZ + 1 };
}

module.exports = {
  findReferenceBlock,
  BlueprintEngine,
  REPLACEABLE_FOLIAGE,
  isReplaceableGroundCover,
  isNaturalSiteObstacle,
  findReferenceCandidates,
  stepOutOfBlock,
  isInsideBotHitbox,
};
