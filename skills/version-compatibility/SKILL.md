---
name: version-compatibility
description: Check block and protocol support before executing plans.
triggers: [unsupported block,version compatibility,minecraft version,protocol]
always: false
enabled: true
priority: 1
---

# Version Compatibility

Target category 42 in docs/SKILL_TARGET_COVERAGE.json. Use this only for matching objectives.

Tools available for related work: `get_player_status`, `inspect_block`, `get_inventory`.

Use the connected bot's version and registry when selecting blocks and items. Check schematics for unsupported palettes before building.

Do not assume client version equals bot protocol. Stop on unsupported block states or server rule mismatches.
