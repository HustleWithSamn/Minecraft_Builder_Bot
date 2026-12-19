# Building workflow

New terminal sessions start with a clean task context. Saved projects and learning remain in SQLite. Use `/resume` to continue an old project explicitly. `/stop` cancels work and free roam; `/kill` disconnects and blocks API requests.

## Start with small builds

Test in a loaded, clear area in creative mode:

1. `Make a 1x1 stone platform on the ground nearby.`
2. `Build a stone wall 3 blocks wide and 1 block high nearby.`
3. `Build a hollow 3x3x3 stone box nearby.`

These requests must produce verified blocks. A plan, scan, or chat message does not complete construction. The automated simulation covers the terminal command handler, task manager, schema correction, placement, and final verification for these shapes and a custom two-block structure. It also covers a provider returning a nested block array as a JSON string. It does not prove live server reachability or permissions.

## Tool order

The caller selects a separate creative or survival policy from the live game mode. Creative schematic tasks expose one phase at a time: list files, survey for the selected file, inspect that site's coordinates, then build the returned immutable plan. The caller carries the filename, staged flag, coordinates and plan ID forward. Generic clearing tools are unavailable in that workflow. A rejected site is excluded from subsequent surveys, and its cached survey is invalidated. No project is registered for an occupied creative preview. Survival retains gathering, crafting, food and equipment dependencies and does not inherit creative phase state.

| Request | Order |
| --- | --- |
| New generated structure | `build_blueprint` with a matching template and `autoSite:true` |
| Exact small shape | `build_blueprint` with `template:"custom"`, all three origin coordinates, and a nonempty `blocks` array |
| Schematic | `list_schematics({})`, select a matching supported file, choose a site if needed, `inspect_schematic`, then `build_schematic` with its returned `planId` |
| Saved project | `/resume`, then local `continue_project` with the saved `projectId` |
| Explicit area clearing | `clear_area` with six min/max coordinates; continue with its returned `planId` |

Schemas are authoritative. `build_blueprint` has no `blueprint` key. `clear_area` has no `originX`, `width`, or `mode` keys. Validation reports the offending fields, accepted values, and the tool's actual `expectedArguments` schema. The model must correct its next call before execution; the bot does not silently discard unknown destructive options.

Nested arrays/objects encoded as valid JSON strings are decoded only where the schema declares that type. Missing coordinates, unknown fields, invalid modes, and size limits still fail validation.

## Completion and blockers

After the model starts a saved site-preparation batch, subsequent scouting, clearing and foundation batches run locally through the tool registry. They keep cancellation, world checks and progress persistence, and cost no additional model requests. Completion hands control back to schematic inspection. Blockers stop the local stage; the saved batch budget pauses with `/resume` available. This preparation budget is separate from the later saved construction batches.

Resume the same saved design while a batch is in progress. Completion requires server-confirmed target blocks with no remaining failures. Missing materials, rejected placement, inaccessible blocks, and unavailable schematic entities remain errors with their actual cause.

The bundled iron and raid farms contain entity data that player block placement cannot reproduce. Creative staged builds now use `staged:true` in site search and schematic inspection, followed by the returned `planId` in `build_schematic`. The structural blueprint and full setup manifest are stored in SQLite. Fluid/special blocks become setup requirements. Records with only block coordinates need no extra configuration; entity and NBT requirements stay pending. `get_schematic_setup({projectId})` pages through world coordinates; `includeConfiguration:true` exposes the source configuration. Finishing the structure pauses the task with `SCHEMATIC_SETUP_REQUIRED`; it does not certify farm operation. Automatic exact entity spawning and NBT application are not implemented.

## Terminal output

If the normal creative schematic survey finds no flat footprint, the workflow offers `prepare_creative_build_site({filename})`. It scouts in a saved random cardinal direction, selects loaded natural terrain, clears within the schematic footprint, and fills foundation gaps in verified batches. Repeat the same tool/filename until complete; it then returns the prepared coordinates for inspection. Existing structures, protected blocks, hazards and unloaded cells stop preparation. Scout attempts and foundation depth are bounded, and cancellation stops further work. The chosen footprint and progress are retained in the task's local memory.

Task start, plan decisions, tool errors, completion, and pause/stop events remain visible. `/verbose on` enables detailed thoughts and learning events; `/verbose off` hides them. `/thoughts`, `/learnings`, and `/brain` inspect details on demand. Terminal requests are not public Minecraft chat announcements.
