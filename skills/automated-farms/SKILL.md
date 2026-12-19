---
name: automated-farms
description: Specify farm inputs, outputs and repeated-operation checks.
triggers: [automatic farm,crop automation,mob farm,item collection farm]
always: false
enabled: false
priority: 1
---

# Automated Farms

Target category 26 in docs/SKILL_TARGET_COVERAGE.json. Planning reference only; this skill is disabled until executable support and tests exist.

Tools available for related work: `place_block`, `look_around`, `get_inventory`.

Define the crop or mob cycle, resources, collection path and safety boundary before construction.

Guidance only: repeated functional farm cycles and yield verification are unimplemented.
