---
name: medieval-interior-and-garden-building
description: Build full-interior medieval schematics cleanly by prioritizing enclosed waterlogging, soil/crop order, wall-mounted fixtures, candles, potted plants, and staged entity setup without looping.
triggers: [medieval house, medieval_house, full interior, farmland, waterlogged trapdoor, candles, grindstone, wall button, berry bush, potted plant, garden plot, wheat farm, lectern, brewing stand]
always: false
enabled: true
priority: 4
---

# Medieval Interior and Gardens

1. Preserve the saved schematic, site and progress. Inspect loaded blocks; never substitute a generated house.
2. Hydrate required waterlogged cells before farmland. The enclosed-water adapter needs a floor and four sealed sides. Verify the target; unplanned spills remain hazards.
3. Hoe soil; shovel paths. Creative may replace exact source soil after failed conversion. After two failures, defer that category.
4. Use setup_schematic phase=configuration for books, bottle slots and crop maturity. Bone-meal existing crops; replant only missing source plants on valid soil.
5. Keep fixture facing, half and permanent supports. Click the actual supporting face; never remove fixture supports.
6. Stack candles to source count; use flint_and_steel for lit=true. Defer after two configuration failures.
7. Insert the correct plant into flower_pot. Azaleas map to azalea/flowering_azalea. Java pots may hang below iron_chain without a floor, using a real click reference.
8. Retain entity/NBT, books and brewing bottles in setupManifest. Unresolved setup pauses with SCHEMATIC_SETUP_REQUIRED; structure alone does not verify a farm.
9. Gates need a reachable visible face. continue_project may open two exact plain source cells, then restore them. Preserve bookshelves, gates and foreign builds.
10. Dry-source farmland naturally hydrates near water. Construction accepts valid hydration and records environmentChanges; exact audits stay strict. Never retill healthy soil to chase moisture=0. Wrong soil or missing required hydration still fails.
