---
name: geometry-spatial-intelligence
description: Translate dimensions and coordinates into bounded build plans.
triggers: [geometry,coordinates,rotate structure,mirror structure,dimension,footprint]
always: false
enabled: true
priority: 1
---

# Geometry Spatial Intelligence

Target category 15 in docs/SKILL_TARGET_COVERAGE.json. Use this only for matching objectives.

Tools available for related work: `inspect_build_area`, `build_blueprint`, `inspect_schematic`.

Define origin, width, length, height and facing. Compute the bounded volume before building and inspect the planned space for collisions.

Verify target coordinates and actual block states after placement. Arbitrary freeform geometry is not proven by this skill.
