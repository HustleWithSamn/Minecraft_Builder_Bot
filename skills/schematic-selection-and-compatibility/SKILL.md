---
name: schematic-selection-and-compatibility
description: Choose and inspect a local schematic for a requested design without mistaking an unrelated file for the original structure.
triggers: [schematic, schematics, litematic, find a schematic, choose a schematic, original plan, original design, blueprint file, building plan]
always: false
enabled: true
priority: 4
---

# Schematic Selection and Compatibility

1. For repair/continuation use the original saved design and coordinates. A similarly sized file is not evidence of the original structure.
2. New build: `list_schematics({})`, select a filename matching the requested design, compare dimensions and compatibility. Report if no matching file exists.
3. Use `find_flat_build_site({filename})` if coordinates are unknown, then `inspect_schematic({filename,originX,originY,originZ,mode:"auto"})`. Check conflicts, hazards, materials and unsupported features. Preserve occupied structures.
4. Execute `build_schematic({planId})` with the returned planId. Keep the same file and origin. Survival best-effort placement can leave incorrect states: report those honestly.
5. Creative `staged_creative` files: pass `staged:true` to site search and inspection. Build the structure; entities, NBT and special blocks remain saved in a setup manifest. Stop at `SCHEMATIC_SETUP_REQUIRED`. `get_schematic_setup({projectId})` or terminal `/setup` shows requirements. Never claim a functional farm or blindly repeat spawning attempts.
