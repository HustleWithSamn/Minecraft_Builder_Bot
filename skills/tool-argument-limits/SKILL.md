---
name: tool-argument-limits
description: Stay inside tool parameter limits so calls are not wasted.
triggers: [INVALID_ARGUMENTS, NAVIGATION_BLOCKED, parameter validation, move_to, get_schematic_setup]
always: false
enabled: true
priority: 2
---

# Limits
- `move_to`: `range` is 0 to 8. Targets farther than 250 blocks are refused; use waypoints.
- `get_schematic_setup`: `limit` is at most 10; page with `offset`.
- After `INVALID_ARGUMENTS`, fix only the rejected value and call once.
