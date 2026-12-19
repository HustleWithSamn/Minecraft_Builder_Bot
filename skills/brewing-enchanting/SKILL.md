---
name: brewing-enchanting
description: Track ingredients and effects before specialized processing.
triggers: [brew potion,enchant item,anvil,grindstone,enchanting table]
always: false
enabled: false
priority: 1
---

# Brewing Enchanting

Target category 29 in docs/SKILL_TARGET_COVERAGE.json. Planning reference only; this skill is disabled until executable support and tests exist.

Tools available for related work: `get_inventory`, `look_around`.

Inspect ingredients, equipment and nearby stations. Do not report a potion or enchantment complete without an inventory state change.

Guidance only: brewing and enchanting station tools are missing.
