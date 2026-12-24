---
name: build-access-stalls
description: Get past blocks the builder cannot reach without looping on them.
triggers: [BUILD_ACCESS_STALLED, BUILD_UNREACHABLE, FLIGHT_BLOCKED, FLIGHT_TIMEOUT, unreachable block, access stalled, BOT_STUCK, BUILD_ACCESS_BLOCKED, NAVIGATION_BLOCKED, NAVIGATION_TIMEOUT, NO_PATH, NO_VISIBLE_FACE, SCHEMATIC_PREFLIGHT_FAILED]
always: false
enabled: true
priority: 4
---

# Access stalls
1. Call `continue_project` with the saved projectId. The builder itself floods the reachable space, opens the project's own wooden doors, adds temporary supports and, last, opens a small hatch in its own plain blocks.
2. Do not send `move_to` at guessed coordinates between retries. Movement does not change which cells are reachable.
3. If the same blocker returns with no new verified blocks, stop and report its block name, coordinates and reason.
4. Never mine beds, containers, signs, or blocks that are not in the saved design to get in.
5. A blocker is cleared only by verified progress, not by a successful move.
