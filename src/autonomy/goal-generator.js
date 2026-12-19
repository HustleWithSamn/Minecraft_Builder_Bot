'use strict';

const crypto = require('crypto');
const { buildCompactPromptState } = require('../bot/events');
const { summarizeInventory, getEquippedSlots } = require('../tools/inventory');
const { parseGoalSpec } = require('../memory/voyager-learner');

const GOAL_TOOL = {
  type: 'function',
  function: {
    name: 'choose_autonomous_goal',
    description: 'Choose one concrete, achievable next Minecraft survival objective from observed world state.',
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'One short gameplay objective for the bot to execute next.' },
        reason: { type: 'string', description: 'Specific observed evidence that makes this goal useful now.' },
      },
      required: ['goal', 'reason'],
      additionalProperties: false,
    },
  },
};

const INFRASTRUCTURE_ERRORS = new Set([
  'RATE_LIMITED', 'INSUFFICIENT_CREDITS', 'INVALID_API_KEY', 'MISSING_API_KEY',
  'PROVIDER_ERROR', 'NETWORK_ERROR', 'TIMEOUT', 'SERVER_ERROR', 'BAD_REQUEST',
  'CONNECTION_LOST', 'BOT_DISCONNECTED', 'INVALID_PROVIDER', 'MISSING_MODEL',
  'MODEL_OUTPUT_LIMIT', 'CRAFT_SYNC_TIMEOUT', 'CRAFT_NOT_VERIFIED',
]);
const ROUTE_ERRORS = new Set([
  'NO_REACHABLE_BLOCKS', 'NO_MORE_REACHABLE_BLOCKS', 'RESOURCE_NOT_FOUND',
  'BLOCK_NOT_FOUND', 'NO_PATH', 'NAVIGATION_TIMEOUT', 'BOT_STUCK',
]);

function isInfrastructureFailure(code) {
  return INFRASTRUCTURE_ERRORS.has(String(code || '').toUpperCase());
}

function compactObservation(bot, config) {
  const live = buildCompactPromptState(bot, config);
  if (live) {
    const nearbyBlocks = { ...live.nearbyBlocks };
    const stoneId = bot?.registry?.blocksByName?.stone?.id;
    if (stoneId !== undefined && typeof bot.findBlocks === 'function') {
      try {
        const stone = bot.findBlocks({ matching: stoneId, maxDistance: 12, count: 8 }) || [];
        if (stone.length > 0) nearbyBlocks.stone = stone.length;
      } catch (_err) {
        // Loaded-chunk scans may be unavailable immediately after spawn.
      }
    }
    const nearbyEntities = Object.values(bot.entities || {})
      .filter(entity => entity?.position && entity !== bot.entity && entity.type !== 'player')
      .map(entity => ({
        name: entity.name || entity.displayName || entity.type || 'unknown',
        distance: Number(bot.entity.position.distanceTo(entity.position).toFixed(1)),
      }))
      .filter(entity => entity.distance <= 24)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 8);
    let groundBlock = null;
    try { groundBlock = bot.blockAt?.(bot.entity.position.floored().offset(0, -1, 0))?.name || null; } catch (_err) { /* unloaded */ }
    return {
      position: live.position,
      dimension: live.dimension,
      gameMode: live.gameMode,
      health: live.health,
      food: live.food,
      isDay: live.isDay,
      inventoryCounts: live.inventoryCounts,
      equipped: live.equipped,
      nearbyBlocks,
      nearbyHostiles: (live.nearbyHostiles || []).slice(0, 5),
      nearbyEntities,
      groundBlock,
    };
  }
  return {
    position: bot?.entity?.position || null,
    dimension: bot?.game?.dimension || 'overworld',
    gameMode: bot?.game?.gameMode ?? 'survival',
    health: bot?.health ?? 20,
    food: bot?.food ?? 20,
    inventoryCounts: summarizeInventory(bot).counts,
    equipped: getEquippedSlots(bot),
    nearbyBlocks: {},
    nearbyHostiles: [],
    nearbyEntities: [],
    groundBlock: null,
  };
}

function canonicalGoal(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function repeatsFailedResourceGoal(goal, previous) {
  const next = canonicalGoal(goal);
  const last = canonicalGoal(previous);
  if (!last) return false;
  if (next === last) return true;
  const harvestTarget = text => {
    const match = text.match(/\b(?:mine|collect|gather|chop|harvest)\s+(?:(?:\d+|nearby|reachable|natural|some|more)\s+)*([a-z]+)/);
    return match?.[1] || null;
  };
  const nextTarget = harvestTarget(next);
  return Boolean(nextTarget && nextTarget === harvestTarget(last));
}

function validGoal(value, { lastFailedTask = null } = {}) {
  const goal = String(value || '').replace(/\s+/g, ' ').trim();
  if (goal.length < 8 || goal.length > 180) return null;
  if (repeatsFailedResourceGoal(goal, lastFailedTask)) return null;
  if (/^(?:\/|@)|\b(?:gamemode|give command|teleport|op player|server console|execute command|kill player|attack player)\b/i.test(goal)) return null;
  if (!/\b(?:explore|scout|investigate|collect|gather|mine|dig|chop|craft|make|smelt|cook|eat|hunt|equip|wear|build|place|store|deposit|retrieve|return|go|move|find|locate|inspect|survey|sleep|trade|prepare|repair|defend)\b/i.test(goal)) return null;
  return goal;
}

function localGoal(observation, { lastFailedTask = null, curriculum = null, recentOutcomes = [] } = {}) {
  const inv = observation.inventoryCounts || {};
  const nearby = observation.nearbyBlocks || {};
  const has = name => (Number(inv[name]) || 0) > 0;
  const hasPickaxe = ['wooden', 'stone', 'iron', 'diamond', 'netherite'].some(t => has(`${t}_pickaxe`));
  const hasStonePickaxe = ['stone', 'iron', 'diamond', 'netherite'].some(t => has(`${t}_pickaxe`));
  const logCount = Object.entries(inv).reduce((sum, [name, count]) => sum + (name.endsWith('_log') ? Number(count) || 0 : 0), 0);
  const stacksUsed = Object.values(inv).reduce((sum, count) => sum + Math.ceil((Number(count) || 0) / 64), 0);
  const nearbyLog = Object.keys(nearby).find(name => name.endsWith('_log') && nearby[name] > 0);
  const lastFailure = [...recentOutcomes].reverse().find(item =>
    ['failed', 'paused'].includes(item.status) &&
    (!lastFailedTask || canonicalGoal(item.task) === canonicalGoal(lastFailedTask))
  );
  const failureCode = String(lastFailure?.failureCode || lastFailure?.errorCode || '').toUpperCase();
  const choose = (ruleId, task, reason) => ({
    ruleId, task, reason, source: 'local',
    key: `local:${crypto.createHash('sha256').update(canonicalGoal(task)).digest('hex').slice(0, 12)}`,
  });

  if (observation.health <= 8 || observation.food <= 10) {
    return choose('survival_recovery', 'Eat available food or gather safe food to restore health and hunger',
      `Survival need: health ${observation.health}, food ${observation.food}.`);
  }
  if (stacksUsed >= 32) {
    return choose('inventory_capacity', 'Store excess items in a chest or craft and place a chest first',
      `Inventory is nearly full at approximately ${stacksUsed} stacks.`);
  }
  if (lastFailedTask) {
    if (isInfrastructureFailure(failureCode)) return null;
    if (failureCode === 'MISSING_INGREDIENTS' || failureCode === 'INSUFFICIENT_TOOL_TIER') {
      if (!hasStonePickaxe && (inv.cobblestone || 0) >= 3) {
        return choose('recover_stone_tool', 'Craft a stone pickaxe from available cobblestone',
          `The previous task lacked materials or tool tier; ${inv.cobblestone} cobblestone is already available.`);
      }
      if (!hasPickaxe && logCount >= 2) {
        return choose('recover_wooden_tool', 'Craft a wooden pickaxe from available wood',
          `The previous task lacked materials or tool tier; ${logCount} logs are available.`);
      }
      if (nearbyLog && logCount < 6) {
        return choose('recover_wood', `Collect 6 ${nearbyLog} from nearby trees`,
          `The previous task lacked materials or tool tier and ${nearbyLog} is nearby.`);
      }
      return null;
    }
    const resourceGoal = /\b(?:mine|collect|gather|chop|harvest|stone|cobble|ore|logs?)\b/i.test(lastFailedTask);
    if (ROUTE_ERRORS.has(failureCode) || ((!failureCode || ['NO_PROGRESS', 'NO_PROGRESS_DETECTED'].includes(failureCode)) && resourceGoal)) {
      return choose('recover_route', 'Explore a fresh nearby route to scout new terrain',
        `The previous resource route failed${failureCode ? ` (${failureCode})` : ''}; avoid the same target area.`);
    }
    return null;
  }
  if (logCount < 6 && nearbyLog) {
    return choose('nearby_wood', `Collect 6 ${nearbyLog} from nearby reachable trees`,
      `${nearbyLog} is visible nearby and only ${logCount} logs are in inventory.`);
  }
  if (logCount < 6 && !hasPickaxe) {
    return choose('scout_wood', 'Explore nearby terrain along a new route',
      'No starter logs or pickaxe are available and no tree is visible nearby.');
  }
  if (!hasPickaxe) {
    return choose('craft_wooden_tool', 'Craft a crafting table and wooden pickaxe from available wood',
      'Wood is available, but no pickaxe is in inventory.');
  }
  if (!hasStonePickaxe && (inv.cobblestone || 0) >= 3) {
    return choose('craft_stone_tool', 'Craft a stone pickaxe from available cobblestone',
      `${inv.cobblestone} cobblestone is already in inventory; no more mining is needed for this tool.`);
  }
  if (!hasStonePickaxe && (nearby.stone || has('cobblestone'))) {
    return choose('stone_progression', 'Mine reachable natural stone for cobblestone and craft a stone pickaxe',
      'Stone or cobblestone is available, but a stone-tier pickaxe is missing.');
  }
  if (!hasStonePickaxe) {
    return choose('scout_stone', 'Explore nearby terrain along a new route',
      'A wooden pickaxe is available, but no stone is visible nearby.');
  }
  if ((nearby.iron_ore || nearby.deepslate_iron_ore) && !has('raw_iron') && !has('iron_ingot')) {
    return choose('nearby_iron', 'Collect nearby reachable iron ore for equipment progression',
      'Iron ore is detected nearby and stone-tier mining equipment is available.');
  }
  if (curriculum?.task && validGoal(curriculum.task)) {
    return choose('curriculum_gap', curriculum.task,
      curriculum.context || 'The next curriculum milestone is not yet satisfied.');
  }
  return choose('scout_default', 'Explore a new nearby area safely',
    'No immediate survival need or nearby progression resource was detected.');
}

function alreadyHasGoalStock(goal, observation) {
  const spec = parseGoalSpec(goal);
  if (!['gather', 'craft', 'smelt'].includes(spec.kind) || !Number.isFinite(spec.count) || spec.count < 2) return false;
  const inv = observation?.inventoryCounts || {};
  return spec.aliases.reduce((sum, alias) => sum + Math.max(0, Number(inv[alias]) || 0), 0) >= spec.count;
}

function goalSatisfiedByInventory(goal, observation) {
  if (!alreadyHasGoalStock(goal, observation)) return false;
  const text = canonicalGoal(goal);
  if (text.includes('mine 16 cobblestone and craft stone pickaxe stone axe stone sword and furnace')) {
    const inv = observation?.inventoryCounts || {};
    return ['stone_pickaxe', 'stone_axe', 'stone_sword', 'furnace']
      .every(item => (Number(inv[item]) || 0) >= 1);
  }
  return !/\band\s+(?:craft|smelt|build|place)\b/i.test(goal);
}

function parseModelChoice(result) {
  const call = (result?.toolCalls || []).find(item => item.name === 'choose_autonomous_goal' && item.arguments);
  if (call) return call.arguments;
  const content = String(result?.content || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(content); } catch (_err) { return null; }
}

class AutonomyGoalGenerator {
  constructor({ config, apiClient, logger } = {}) {
    this.config = config;
    this.apiClient = apiClient;
    this.logger = logger;
  }

  observe(bot) {
    return compactObservation(bot, this.config);
  }

  async choose({ observation, curriculum = null, recentOutcomes = [], lastFailedTask = null, abortSignal = null } = {}) {
    const effectiveLastFailedTask = goalSatisfiedByInventory(lastFailedTask, observation) ? null : lastFailedTask;
    const fallback = localGoal(observation, { curriculum, lastFailedTask: effectiveLastFailedTask, recentOutcomes });
    if (observation.health <= 8 || observation.food <= 10) return fallback;
    if (!this.apiClient?.chatCompletion || abortSignal?.aborted) return fallback;
    const recent = recentOutcomes.slice(-6).map(({ task, status, errorCode, failureCode, failedTool }) =>
      ({ task, status, errorCode, failureCode, failedTool }));
    try {
      const result = await this.apiClient.chatCompletion({
        messages: [
          {
            role: 'system',
            content: 'Choose the Minecraft bot\'s next SINGLE concrete Survival objective. Use only observed state. Nearby block scans can include blocks behind walls; verify accessibility during execution. Prioritize health and food, then reachable prerequisites, equipment, useful exploration, and learning. A curriculum milestone is a suggestion, not an order. If a goal failed, choose a different prerequisite, safer route, or new area instead of repeating it unchanged. Never invent observed resources or coordinates. Never choose player attacks, admin commands, or destructive edits to player builds. Return choose_autonomous_goal with a short goal and evidence-based reason.',
          },
          {
            role: 'user',
            content: JSON.stringify({ observation, curriculum: curriculum ? { task: curriculum.task, context: curriculum.context } : null, recentOutcomes: recent, avoidRepeating: effectiveLastFailedTask }),
          },
        ],
        tools: [GOAL_TOOL],
        toolChoice: 'auto',
        maxTokens: 320,
        temperature: 0.35,
        abortSignal,
      });
      if (abortSignal?.aborted) return null;
      const choice = parseModelChoice(result);
      const task = validGoal(choice?.goal, { lastFailedTask: effectiveLastFailedTask });
      if (task && alreadyHasGoalStock(task, observation)) return fallback;
      if (!task) return fallback;
      return {
        task,
        reason: String(choice.reason || '').replace(/\s+/g, ' ').trim().slice(0, 240) || 'Chosen from live state.',
        source: 'model',
        ruleId: 'model_goal',
        key: `model:${crypto.createHash('sha256').update(canonicalGoal(task)).digest('hex').slice(0, 12)}`,
      };
    } catch (err) {
      if (abortSignal?.aborted) return null;
      this.logger?.warn?.(`Autonomous goal reasoning unavailable (${err.code || err.message}); using local world-state choice.`);
      return fallback;
    }
  }
}

module.exports = { AutonomyGoalGenerator, compactObservation, localGoal, validGoal, isInfrastructureFailure };
