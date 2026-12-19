---
name: early-survival
description: Day-one and early-game Minecraft survival loop: safety first, wood-to-stone tools, furnace, food, and night shelter.
triggers: [start, survive, survival, first, night, early, beginner, starter, shelter, bed, wood, stone, tools, camp, progression, basic, wooden]
always: false
enabled: true
priority: 2
---

# Early-Game Survival Loop

Work in survival mode only. First call `get_player_status` and `get_inventory`; if the mode is creative or adventure, report the mismatch and stop this survival workflow. Follow the user's requested scope instead of automatically progressing to every milestone.

1. **Stay alive:** Check health, food, threats and time. Use `eat_food` when hungry and food is available. If critically hurt near hostiles, use `flee`; seek food only when safe and hunting is allowed.
2. **Wood:** Inspect nearby trees and choose a reachable log type. Use `collect_blocks({blockType:"oak_log",count:N})` with the requested quantity or the minimum needed for the next craft. On `NO_REACHABLE_BLOCKS`, use `explore_area` once in a new direction, then re-observe. Confirm the inventory count before crafting.
3. **Crafting:** Use `plan_crafting_dependencies` for requested items. Craft planks, sticks and a crafting table with `craft_item` only as needed; verify each inventory change.
4. **Stone:** Craft a wooden pickaxe before mining natural `stone`. Use `collect_blocks({blockType:"stone",count:N})`; ordinary stone drops `cobblestone`. Verify cobblestone count, then craft only the requested stone tools or furnace.
5. **Night shelter:** Save a base with `save_location` if the user wants to return. Inspect a safe footprint before `build_blueprint({template:"shelter"})`. Use `sleep_in_bed` when a bed is available; do not claim night safety until shelter or sleep is verified.

Stop and report partial progress when materials, access, server permissions or a safety check block the next step. Never claim collected items from mined block counts alone.
