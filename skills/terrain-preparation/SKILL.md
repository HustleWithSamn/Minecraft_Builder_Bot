---
name: terrain-preparation
description: Choose and prepare safe build footprints.
triggers: [terraform,level terrain,clear trees,prepare site,flatten land]
always: false
enabled: true
priority: 1
---

# Terrain Preparation

Target category 14 in docs/SKILL_TARGET_COVERAGE.json. Use this only for matching objectives.

Tools available for related work: `find_flat_build_site`, `inspect_build_area`, `clear_build_area`, `clear_area`.

Survey the full footprint, check protected zones and hazards, then clear only the approved bounds. Reinspect before placing the foundation.

Stop on protected structures, unloaded cells, or unexpected materials. Verify the cleared volume and ground level; broad terraforming is not proven.
