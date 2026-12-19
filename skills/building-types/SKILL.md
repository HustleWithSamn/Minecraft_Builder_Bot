---
name: building-types
description: Select a generator or plan for a requested structure type.
triggers: [castle,cathedral,mansion,tower,bridge,windmill,village]
always: false
enabled: true
priority: 1
---

# Building Types

Target category 20 in docs/SKILL_TARGET_COVERAGE.json. Use this only for matching objectives.

Tools available for related work: `list_build_generators`, `build_blueprint`, `inspect_build_area`, `scan_structure`.

List available generators first. Match the objective to a supported generator or compose a bounded custom plan with explicit dimensions.

Verify the full requested type and features. A small generic house cannot satisfy a mansion or castle request.
