---
name: roof-construction
description: Design supported roofs and verify full coverage.
triggers: [roof,pitched roof,gable roof,dome roof,roofline]
always: false
enabled: true
priority: 1
---

# Roof Construction

Target category 17 in docs/SKILL_TARGET_COVERAGE.json. Use this only for matching objectives.

Tools available for related work: `build_blueprint`, `edit_structure`, `scan_structure`.

Choose a roof pattern and material supported by the generator. Check wall support and headroom; build in bounded batches.

Scan the entire roof for gaps, orientation and rain exposure. Do not claim a roof complete from a top-only scan.
