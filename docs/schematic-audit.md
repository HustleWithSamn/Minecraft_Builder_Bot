# Schematic audit

Minecraft data version: 26.1. Regenerate with npm run audit:schematics.

This checks every local file, block ID, item mapping and state value. It does not run Minecraft or certify functional farms. Full per-block states, attachment offsets, repair coverage and caveats are in schematic-audit.json.

| File | Block types | State variants | Catalog/load result |
| --- | ---: | ---: | --- |
| Bone_Meal_Farm-from-abfielder.litematic | 28 | 82 | No catalog errors |
| Himeji_Castle_2_0_66a4c9-from-abfielder.litematic | — | — | Litematica region is 86x96x97 (800832 cells), exceeding the supported 256-axis / 100000-volume limit. |
| Iron_farm_3-4kh-from-abfielder.litematic | 16 | 55 | No catalog errors |
| JP-House1-from-abfielder.litematic | 50 | 189 | No catalog errors |
| Medieval_House_With_Full_Interior-from-abfielder.litematic | 90 | 277 | No catalog errors |
| Raid_farm_1_21_1-1_21_3-from-abfielder.litematic | 45 | 125 | No catalog errors |
| Super_Smelter_81K_Items_Per_Hour-from-abfielder.litematic | 28 | 66 | piston_head: No creative inventory item piston_head |
| TheySix_-_CEX_V2_BoneMeal_Farm-from-abfielder.litematic | 23 | 95 | No catalog errors |
| big-from-abfielder.litematic | 29 | 129 | No catalog errors |
| shulker-farm.litematic | 22 | 87 | No catalog errors |
| starter-cabin.schem | 4 | 4 | No catalog errors |
| swordq-from-abfielder.litematic | 25 | 89 | No catalog errors |
| trading-hall-lo-cfil02hv.litematic | — | — | Litematica region is 115x31x115 (409975 cells), exceeding the supported 256-axis / 100000-volume limit. |
| tree_farm_klaar-from-abfielder.litematic | 29 | 63 | piston_head: No creative inventory item piston_head |
| tropica-3.schem | 32 | 99 | No catalog errors |

The iron farm has 13 structural block types with placement-contract tests and 3 manual block types (water, lava, bubble_column). Its 41 structural state variants cover packet-facing decisions, support-face selection, slab halves, gate opening and bed-foot/head consistency. Chest joining has a two-block executor regression. Neighbor-dependent states remain strict at final verification.

Other files have catalog coverage; unverified placement families and state/configuration caveats are identified in the JSON report. A valid item catalog is not proof of placement support. Villagers, zombies, inventory/sign data, fluids and redstone behavior still need explicit setup or live verification.

No oversized file, missing item or unsupported state is counted as a successful build.
