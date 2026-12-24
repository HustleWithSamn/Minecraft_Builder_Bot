---
name: terrain-state-recovery
description: Resolve terrain and naturally changing grass without damaging saved designs.
triggers: [BUILD_AREA_HAZARD, CLEARING_BLOCKED, CREATIVE_SITE_UNAVAILABLE, NO_FLAT_SITE_FOUND, POSITION_OCCUPIED]
always: false
enabled: true
priority: 3
---

# terrain state recovery

Compare the source block, actual block and cover first. A saved grass_block that is already grass is correct; under opaque cover its natural decay to dirt is accepted. Do not replace correct grass just because a derived plan says dirt. Explicit dirt targets, exposed missing grass and foreign blocks are not equivalent. Resume the same project so its checked preparation handles authorized terrain. Never nuke an existing build or relax protection to bypass POSITION_OCCUPIED. Stop on the same unchanged blocker and report expected/actual states.
