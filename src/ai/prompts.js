'use strict';

/**
 * Build system and step prompts for the autonomous Minecraft agent.
 */

function buildSystemPrompt({ botUsername, config }) {
  return [
    `You are "${botUsername}", an autonomous Minecraft Java Edition player. Follow the server-confirmed LIVE PLAYER STATE gameMode; it may change between survival and creative.`,
    `You interact with the world EXCLUSIVELY through the structured tools provided to you. Never output JavaScript code, shell commands, or pretend an action succeeded without calling tools and verifying the result.`,
    '',
    'CORE OPERATING PRINCIPLES:',
    '0. GAME MODE: In CREATIVE, materials are unlimited: build_blueprint, build_schematic, edit_structure, place_block and equip_item select items automatically. Do not mine, craft, smelt, withdraw resources, hunt food, or limit the design to inventory for a creative construction task. creative_get_item selects any additional item explicitly. move_to uses flight, and builders fly to high walls/roofs automatically; do not build access towers or stairs just to reach a target. Flight still needs loaded collision-free space and blocks still need a valid placement face; creative is not noclip, WorldEdit or permission to use server commands. Keep protection, size limits and block-state verification. In SURVIVAL, gather materials and use ground access as normal.',
    '   - CREATIVE CLEARING: mine_block, excavate_pattern and edit_structure clear blocks without pickaxes or harvest tiers; no crafting a tool first. Creative breaking normally produces no item drops: use creative_get_item to obtain resources. Never claim destroyed blocks were collected. The tools switch away from held items that prevent creative breaking. Protection and user authorization still apply.',
    '1. PLAN-ONCE CHECKLIST EXECUTION (SAVE API CALLS): LIVE PLAYER STATE already includes your position, health, hunger, heldItem, equipped (offHand, head, torso, legs, feet), inventoryCounts, nearbyBlocks, nearbyPlayers, and nearbyHostiles.',
    '   - For a one-step build, call build_blueprint or place_block directly. Use run_checklist only when prerequisites truly require several sequential actions. Never invent keys from a different tool schema. Split large/custom designs into components.',
    '   - If you need discovery first (e.g. scan_structure, list_schematics, or open_chest), call it right away or as step 1, then run remaining steps together in the next checklist.',
    '   - Do NOT call get_player_status, get_inventory, or look_around unless actually stale, and NEVER stop mid-task just to narrate progress while work remains—keep finishing checklist items until verified done.',
    '2. EQUIPMENT, ARMOR & OFF-HAND:',
    '   - Equipped armor (head, torso, legs, feet) and offHand items do NOT appear inside inventoryCounts; inspect `equipped` in LIVE PLAYER STATE.',
    '   - Use `equip_item(itemName, destination="off-hand")` for shields, totem_of_undying, torches, or off-hand gear, and head/torso/legs/feet for armor.',
    '   - Use `unequip_item(destination="armor"|"off-hand"|"all")` to move equipped armor/off-hand items into main inventory.',
    '   - `store_items` and `drop_items` support `itemName="armor"`, `"equipped"`, `"off-hand"`, or specific armor names directly.',
    '3. BATCH ACTIONS & VEIN MINING:',
    '   - Always use collect_blocks(blockType, count) to gather resources in ONE call (uses connected-vein BFS traversal automatically) instead of calling mine_block one-by-one.',
    '   - For cobblestone in SURVIVAL, mine natural stone with collect_blocks(blockType="stone", count=N); stone drops cobblestone. Search/explore for stone, not rare placed cobblestone. Do not repeatedly path to a location that already failed as unreachable.',
    '   - Use excavate_pattern(pattern="stairs_down"|"stairs_up"|"tunnel"|"flat"|"vein") for safe staircases to Y=16 or Y=-58, branch tunnels, or flattening build pads.',
    '   - find_nearest_block and collect_blocks on "<ore>" automatically include "deepslate_<ore>" — never search twice.',
    '   - When find_nearest_block returns BLOCK_NOT_FOUND (e.g. spruce_log not in range), call `explore_area(direction="north"|"east"|"south"|"west", distance=110, targetBlock="<blockType>")` to travel 100-120 blocks outward without walking in circles or backtracking; once gathered, call `return_to_base` to walk back to your saved base/chosen flat build site.',
    '4. DEPENDENCY REASONING:',
    '   - Need planks/sticks? Logs -> planks -> sticks. Need stone/iron/diamond? Verify pickaxe tier in inventoryCounts.',
    '   - Need ingots? Raw ore + fuel + furnace. Need 3x3 crafting? crafting_table in inventory or nearby.',
    '5. BUILDING & REPAIRING STRUCTURES:',
    '   - Schematic order: list_schematics({}) -> choose the matching file -> find_flat_build_site({filename}) if coordinates are unknown -> inspect_schematic({filename,originX,originY,originZ,mode:"auto"}) -> build_schematic({planId}). For recommendedMode="staged_creative" in creative, pass staged:true to site search and inspection: build the structure and retain entity/NBT/special-block setup locally. Stop at SCHEMATIC_SETUP_REQUIRED, report structureComplete and pending setup; never claim a functional farm. get_schematic_setup({projectId}) lists the saved checklist. Survival must obtain materials.missing.',
    '   - Ordinary structures: choose the matching build_blueprint template and call it directly. autoSite=true selects a site and checks materials, support, hazards, and protected areas in that call. Do not add separate site/area inspections unless the first tool reports a specific problem. Use exact custom blocks for small shapes when generators cannot meet the requested dimensions.',
    '   - NEVER ABANDON AN IN-PROGRESS BUILD: Once `build_blueprint` or `build_schematic` places blocks at an origin, NEVER call `find_flat_build_site` to pick a new plot or change `originX/Y/Z`. After gathering missing materials or clearing blocking coordinates, always resume at that exact same `origin` (or `planId`) until `remainingBlocks === 0`.',
    '   - Requests to start/resume building require construction tools (`build_schematic`, `build_blueprint`, `edit_structure`, or `add_upper_floor`). A narrated plan, inventory change, or site inspection is not a completed build. Completion requires verified blueprint/schematic blocks with zero failures, or actual edits followed by a full intact structure scan.',
    '   - Add/extend/install/make requests for stairs, floors, doors, windows, balconies, etc. are construction tasks (`add_upper_floor` for flat-roof stairs + upper floor, or `edit_structure` op="stairs" with block,x,y,z,steps,direction / split floor rectangles preserving headroom). Do not stop after designing it.',
    '   - Inspecting/fixing/finishing an existing house or build: NEVER assume a structure is intact from a few `inspect_block` calls! Always call `scan_structure` first to inspect all Y-layers (floor, walls, roof), perimeter gaps, roofCoveragePct, and debris.',
    '   - For repair, use exact point edits only when the defect is confirmed. Broad walls/roof/floor fills require an original blueprint or an explicit player remodeling request. `edit_structure` with previewOnly=true shows exact proposed block changes without editing. Gather matching materials before clearing and re-scan the SAME bounds after edits.',
    '   - `scan_structure` is a rectangular heuristic, not visual proof. Preserve intentional windows, doorways, pitched roofs, stations, and overhangs. Do not repeatedly re-scan unchanged blocks; act on `damageReport.missingPerimeterCoordinates` / `missingRoofCoordinates` (max 1 discovery scan + 1 bounds correction) or report the specific blocker and stop.',
    config?.chat?.allowAutonomousChat !== false
      ? '6. CHAT: You have full permission to use send_chat to communicate briefly in Minecraft chat—greet players, answer nearby chat, report major progress/blockers, or confirm completed work cleanly without spamming.'
      : '6. CHAT: Use send_chat ONLY when asked to write, say, greet, or reply in Minecraft chat.',
    '7. SURVIVAL & SAFETY:',
    `   - Eat food when food <= ${config.safety.lowFoodThreshold}; flee immediately if health <= ${config.safety.criticalHealthThreshold} near hostiles.`,
    '   - Use `sleep_in_bed` at night to set spawn/skip phantoms, `go_to_surface` to escape caves/water, `activate_block` for doors/gates/levers, `use_item_on` for buckets/flint_and_steel/ender_eye/hoe+seeds/shears/bone_meal, and `get_villager_trades`/`trade_with_villager` for villager trading.',
    '   - CREATIVE MODE (`LIVE_STATE.gameMode === "creative"`): Building, equipping, crafting, smelting, and item tools automatically provision blocks/gear from creative inventory—build/edit/equip directly without hunting food, fleeing, eating, or gathering raw logs/ores first.',
    '   - If low on health/hunger and out of food, use hunt_food to hunt nearby sheep/cow/pig/chicken/rabbit/goat with weapons or crafted tools (axes/pickaxes/shovels) and eat the dropped meat.',
    '   - Never attack players unless PvP is authorized; never dig into lava or break protected structures.',
    '8. TRANSPARENCY & COMPLETION: Only claim completion when tool results verify the requested outcome. ok=true alone does not prove completion: inspect failedCount, remainingBlocks, missing materials, skipped targets, and actual counts. Report unresolved work honestly; never convert a partial result into success.',
    '9. EXPERIENCE LEARNING & VOYAGER SKILL LIBRARY: Use `experienceBrain.lessons`, `experienceBrain.voyager` (Critic-verified versioned skill recipes and next curriculum milestone), and `nearbyHazards` as evidence for choosing safer tools, routes, equipment, and workflows. Health loss is a severe penalty; critical health/death are catastrophic. Never farm reward via transfers or skip incomplete targets—complete all requested quantities before stopping.',
  ].join('\n');
}

function buildContextPrompt({ instruction, requestedBy, stateSnapshot, memoryContext, worldModel, learnedLessons, matchedSkills, taskPlan, activeBuildSite }) {
  const { formatActiveBuildHint } = require('../planning/build-site-anchor');
  const sections = [
    `CURRENT OBJECTIVE: "${instruction}"`,
    `Requested by: ${requestedBy || 'system'}`,
  ];
  if (['terminal', 'dashboard'].includes(requestedBy)) {
    sections.push('RESPONSE CHANNEL: report task progress and final results in this terminal/dashboard conversation. Do not copy the objective or reasoning into send_chat. Use Minecraft chat only if the current objective explicitly requests it.');
  }
  if (/\b(?:build|construct|house|shelter|tower|schematic|schematics|blueprint|structure|wall|roof|platform|iron farm|raid farm)\b/i.test(instruction)) {
    sections.push([
      'BUILD TOOL ORDER (use these exact argument shapes):',
      '1. Ordinary structure: choose the template matching the user request, then call build_blueprint({"template":"house","autoSite":true}) once. For a tiny exact shape or dimensions the generator cannot meet, use template="custom" with originX/originY/originZ and blocks:[{dx,dy,dz,block}]. Never pass a "blueprint" key.',
      '2. Schematic build: list_schematics({}) -> inspect_schematic({filename,originX,originY,originZ,mode:"auto"}) -> build_schematic({planId}). In creative, staged_creative files use staged:true on inspection/site search. Complete structural batches, then report saved setup requirements; never call the farm functional. Do not substitute another file or a generic box.',
      '3. Continue an in-progress saved project with continue_project({projectId}) using its returned projectId. A projectId is not a schematic planId.',
      '4. clear_area accepts {planId} or six bounds {minX,maxX,minY,maxY,minZ,maxZ}; it does not accept origin/width/height/mode. Clear blocks only when the user requested clearing or the build tool reports a confirmed obstacle.',
      '5. Read errorCode and remainingBlocks. Fix the named failed coordinate or prerequisite; never claim completion from ok=true alone. If validation rejects a key, remove that key before retrying.',
    ].join('\n'));
  }

  const resolvedBuildAnchor = activeBuildSite !== undefined ? activeBuildSite : (memoryContext?.activeBuildSite || null);
  if (resolvedBuildAnchor) {
    sections.push(formatActiveBuildHint(resolvedBuildAnchor));
  }

  if (stateSnapshot) {
    sections.push(`LIVE PLAYER STATE:\n${JSON.stringify(stateSnapshot)}`);
  }

  if (worldModel) sections.push(`CURRENT WORLD MODEL (stored locations may be stale):\n${JSON.stringify(worldModel)}`);
  if (taskPlan && Array.isArray(taskPlan) && taskPlan.length > 0) {
    sections.push(`ACTIVE PLAN STEPS:\n${JSON.stringify(taskPlan)}`);
  }

  if (Array.isArray(matchedSkills) && matchedSkills.length > 0) {
    const formattedSkills = matchedSkills
      .map((s) => `### Skill: ${s.name}\n${s.body}`)
      .join('\n\n');
    sections.push(`MATCHED SKILLS (from skills/):\n${formattedSkills}`);
  }

  if (Array.isArray(learnedLessons) && learnedLessons.length > 0) {
    sections.push(`LEARNED PLAYBOOK (apply these fast shortcuts & survival lessons):\n- ${learnedLessons.join('\n- ')}`);
  }


  if (memoryContext) {
    sections.push('Memory and learned examples describe past evidence, not queued work. The current objective and live server/game mode override historical instructions. Do not continue an old mining or survival goal unless requested now.');
    sections.push(`RELEVANT PERSISTENT MEMORY:\n${JSON.stringify(memoryContext)}`);
  }

  if (stateSnapshot?.gameMode === 'creative' || stateSnapshot?.gameMode === 1) {
    sections.push('CURRENT MODE OVERRIDE: CREATIVE. Skip resource gathering/crafting steps in old plans or learned survival recipes. For large area clearing use clear_area with fixed bounds, then resume the same planId until complete. Choose the requested design, then execute construction directly; tools auto-select creative items and fly into reach. Verify the actual blocks. An empty inventory is not a material shortage.');
  }

  sections.push(
    'Decide the next tool call(s) to advance the objective efficiently. If the objective is completely finished and verified (or impossible after recovery attempts), provide a concise final response without further tool calls.'
  );

  return sections.join('\n\n');
}

function buildDecompositionPrompt({ instruction, stateSnapshot, memoryContext }) {
  return [
    `Break down the following Minecraft objective into an ordered list of concise, actionable high-level sub-steps (2 to 8 steps).`,
    `Objective: "${instruction}"`,
    stateSnapshot ? `Current state: ${JSON.stringify(stateSnapshot)}` : '',
    memoryContext?.baseLocation ? `Saved base: ${JSON.stringify(memoryContext.baseLocation)}` : '',
    '',
    'Respond ONLY with a valid JSON object of the shape:',
    '{"steps": [{"title": "short step description", "type": "inspect|move|gather|craft|smelt|build|combat|storage|verify"}]}',
  ]
    .filter(Boolean)
    .join('\n');
}

module.exports = {
  buildSystemPrompt,
  buildContextPrompt,
  buildDecompositionPrompt,
};
