---
name: sealed-rooms-and-doors
description: Work inside finished rooms through doors without breaking the build.
triggers: [sealed room, inside the build, TEAM_CLEARANCE_BLOCKED, trapped, closed door, interior blocks]
always: false
enabled: true
priority: 3
---

# Sealed rooms
- Creative flight may open wooden doors that belong to the active design and closes them after passing. Iron doors and other players' doors are not used.
- A worker that reports `TEAM_CLEARANCE_BLOCKED` or "stayed inside the build" needs a door route or an operator to move it. The manager continues alone meanwhile.
- A hatch cut in the design's own plain blocks is restored after the inside cells are placed. Run `continue_project` until those cells verify.
