---
name: builder-generators
description: Build houses and structures via local .schem schematics (list/inspect/build_schematic) or 23 procedural wzhaoMS generators cleanly in survival.
triggers: [build, building, house, castle, tower, windmill, lighthouse, bridge, arch, dome, fountain, skyscraper, city, pyramid, wall, road, sphere, cylinder, cone, obelisk, bench, lamppost, tree, structure, schematic, schematics, blueprint, shelter, platform]
always: false
enabled: true
priority: 3
---

# Building and Resume

1. For an ordinary new structure, call `build_blueprint` directly with the matching `template` and `autoSite:true`. It selects a site and checks the area/materials. Do not add redundant discovery tools. Explicit coordinates use all three of `originX`, `originY`, `originZ`. Never pass a `blueprint` argument. Use `template:"custom", blocks:[{dx,dy,dz,block}]` for an exact tiny design.
2. For a schematic, call `list_schematics` -> `inspect_schematic(filename, originX, originY, originZ, mode)` -> gather `materials.missing` -> `build_schematic(planId)`. Keep the same origin and plan ID through pauses or restarts.
3. Use `strict` mode for simple survival schematics. `survival_best_effort` may leave incorrect orientations or other state issues. Report `stateIssues`, conflicts, missing materials, and unsupported placements instead of declaring success.
4. For `INVALID_ARGUMENTS`, use the returned `expectedArguments` schema and remove the named unknown keys. `clear_area` accepts six min/max bounds or its returned `planId`; it does not accept `originX`, `width`, or `mode`. For `NO_REFERENCE_BLOCK`, `BUILD_UNREACHABLE`, or `SCHEMATIC_CHANGED`, fix the reported blocker at the same site.
5. Finish only when `complete=true`, `remainingBlocks=0`, `failedCount=0`, and the world verification agrees.
