---
name: environmental-awareness
description: Observe terrain, hazards and nearby entities before acting.
triggers: [observe,inspect block,scan surroundings,biome,weather,light level,nearby mobs]
always: false
enabled: true
priority: 1
---

# Environmental Awareness

Target category 2 in docs/SKILL_TARGET_COVERAGE.json. Use this only for matching objectives.

Tools available for related work: `look_around`, `inspect_block`, `inspect_blocks`, `find_nearest_block`, `find_nearest_entity`, `get_player_status`.

Observe with look_around, inspect relevant blocks or entities, then separate observed facts from guesses. Recheck before moving into unloaded or dangerous terrain.

If a chunk is unloaded or data is missing, stop and move to a loaded vantage point. Verify decisions with a fresh observation.
