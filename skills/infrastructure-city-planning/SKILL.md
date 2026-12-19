---
name: infrastructure-city-planning
description: Coordinate roads and multiple builds without overlap.
triggers: [road,city,village,bridge network,transportation network,street]
always: false
enabled: true
priority: 1
---

# Infrastructure City Planning

Target category 21 in docs/SKILL_TARGET_COVERAGE.json. Use this only for matching objectives.

Tools available for related work: `find_flat_build_site`, `inspect_build_area`, `build_blueprint`, `continue_project`.

Map existing protected sites and choose connected but non-overlapping footprints. Build one segment at a time and persist progress.

Verify each segment and its connection to neighbors. Rail systems and multi-settlement routing lack dedicated end-to-end tests.
