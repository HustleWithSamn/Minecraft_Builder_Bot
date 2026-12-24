---
name: state-mismatch-repair
description: Handle wrong orientation or block state without destroying data.
triggers: [PLACEMENT_NOT_VERIFIED, NEIGHBOR_STATE_MISMATCH, wrong state, wrong facing, BUILD_BLOCK_STATES, BLOCK_CONFIGURATION_NOT_VERIFIED, BLOCK_FACING_MISMATCH, PLACEMENT_ERROR, PROJECT_STATE_MISMATCH, PROJECT_STATE_REPAIR_INCOMPLETE]
always: false
enabled: true
priority: 3
---

# Wrong states
1. Compare expected and actual from the report.
2. Stair corners and fence, pane or wall links follow neighbors: place the neighbors first, do not mine.
3. Doors and gates that differ only in `open` are toggled, not broken.
4. Crop or berry age needs growth: leave the plant intact and report the remaining growth requirement. Do not claim exact mature-state verification early.
5. Never dig a container, sign or bed to fix orientation.
