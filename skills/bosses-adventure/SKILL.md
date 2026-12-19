---
name: bosses-adventure
description: Plan high-risk encounters without claiming untested boss mastery.
triggers: [wither,dragon boss,raid,ocean monument,warden,boss fight]
always: false
enabled: false
priority: 1
---

# Bosses Adventure

Target category 40 in docs/SKILL_TARGET_COVERAGE.json. Planning reference only; this skill is disabled until executable support and tests exist.

Tools available for related work: `find_nearest_entity`, `attack_entity`, `flee`, `get_inventory`.

Check gear, food, escape route and server permissions before any encounter. Prefer retreat when risk exceeds resources.

Guidance only: boss-specific mechanics and verified victory criteria are not implemented.
