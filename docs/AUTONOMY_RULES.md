# Free-roam local decision rules

Free roam reads loaded Minecraft world data before each goal: position, health, hunger, inventory, nearby blocks and entities, ground block, and recent task results. The model may choose a goal from that state. These local rules handle urgent needs and provide a fallback when the model cannot provide a valid goal. `/autonomy status` shows the source, rule ID, chosen goal, and reason.

Rules run in this order. The first matching rule wins.

| Rule | Evidence | Next action |
| --- | --- | --- |
| `survival_recovery` | Health ≤ 8 or food ≤ 10 | Recover food and health before progression; skip a model goal choice. |
| `inventory_capacity` | Approximately 32 or more inventory stacks | Store excess items or prepare a chest. |
| `recover_stone_tool` | Missing ingredients/tool tier, at least 3 cobblestone, no stone-tier pickaxe | Use the cobblestone already collected to craft a stone pickaxe. |
| `recover_wooden_tool` | Missing ingredients/tool tier, enough logs, no pickaxe | Craft a wooden pickaxe. |
| `recover_wood` | Missing ingredients/tool tier, low logs, nearby tree | Gather the observed wood type. |
| `recover_route` | Resource search, pathfinding, or reachable-block failure | Scout a fresh route; do not retry the failed coordinates. Simple scouting can execute without a model request. |
| `nearby_wood`, `craft_wooden_tool`, `stone_progression`, `nearby_iron` | Observed inventory gap and nearby resource | Work on the smallest useful prerequisite supported by current state. |
| `scout_wood`, `scout_stone`, `scout_default` | No useful local resource is detected | Scout new terrain, then observe again. |
| `curriculum_gap` | No higher-priority rule and a valid unsatisfied milestone | Use the suggested progression milestone. |

Provider, account, or network failures pause free roam. They are not evidence that the bot should explore or change gameplay strategy. An unclassified gameplay failure has no automatic local recovery: the model may propose a different goal, and free roam pauses for review if it cannot. Player tasks take priority, and changing server scope clears old goal and failure history.

A nearby block scan only proves that a block exists in loaded chunks; it does not prove a safe route. Gameplay tools and completion checks verify the actual outcome. Only pure scouting goals use the local exploration shortcut. Goals promising to find or collect a resource still require their normal task checks.
