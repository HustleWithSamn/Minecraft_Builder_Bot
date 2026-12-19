---
name: build-design-and-architecture
description: Architectural palettes, roof styles, depth, mob-proof lighting, and site prep across schematics and procedural generators.
triggers: [design, architecture, palette, medieval, modern, rustic, japanese, castle, roof, window, door, decorate, lighting, interior, exterior, village, city, base, house, tower, bridge, cottage]
always: false
enabled: true
priority: 2
---

# Build Design & Survival Architecture

1. **Site:** Use `find_flat_build_site` or `inspect_build_area`. Require zero airBelowCount/hazardCount and no protectedConflict. Preserve existing buildings.
2. **Exact schematics vs procedural designs:**
   - Schematics: `list_schematics -> inspect_schematic -> build_schematic(planId)`. Keep the planId to resume.
   - Procedural: `build_blueprint`; choose 2-4 cohesive materials, set facing, light interiors/entrances every ~6 blocks.
3. **Preserve existing architecture:** Never mistake `scan_structure` bounds for a flat roof or wall box; preserve pitched roofs, overhangs, windows, doors, and crafting/storage stations.
4. **Finishing touches:** Add doors, lighting, beds, and storage separately after building a basic cabin shell.
5. **Verify:** Check entrance access, roof, windows, doors, lighting and interior against the design. Report unfinished or wrongly oriented blocks before claiming completion.

## Compact custom designs
Use existing inspect_build_area -> build_blueprint with template="custom" and compact={p,l} instead of blocks. p maps symbols to Java block states; l contains {y,rows}. Example: {"p":{"S":"stone"},"l":[{"y":0,"rows":["S*4~3"]}]} makes a 4x3 pad. Tokens need spaces; * repeats cells, ~ repeats rows, dot skips untouched cells. Explicit palette air requests protected clearing. Origin is the minimum drawn corner; facing uses existing generator rotation (south unchanged). States rotate too. Max 256 per axis, 100000 cells/volume; no NBT or commands. Keep the same design from inspection to building. Named schematics still use their original workflow.
