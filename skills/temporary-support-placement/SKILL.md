---
name: temporary-support-placement
description: Place floating blocks, sideways-grain wood and ceiling parts that have nothing to click.
triggers: [NO_REFERENCE_BLOCK, no support, floating block, stripped_spruce_wood, temporary support, scaffold, grain axis]
always: false
enabled: true
priority: 3
---

# Temporary supports
- Logs and wood take their axis from the clicked face. `axis=y` needs a click on the block below or above; `axis=x` needs east or west; `axis=z` north or south. A neighbor on another side cannot be used.
- When no legal neighbor exists, the builder places a short cobblestone chain, places the real block, then removes the chain. This is normal for beams over open rooms.
- `TEMPORARY_SUPPORT_CLEANUP_PENDING` means a cobblestone block is still in the world at the reported position. Retry `continue_project`; if it remains, tell the operator the coordinates.
- Do not replace the block with a different state to avoid a support.
- Supports are only for empty targets without a legal click face. Correct or occupied blocks use verification/state repair instead. Failed support paths are not reset by an empty batch. Every intended support coordinate is saved before placement; resume cleans recorded leftovers before conflict checks. Unrecorded cobblestone stays protected.
