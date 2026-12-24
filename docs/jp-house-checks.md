# JP house placement checks for Xyaa

This change belongs to `D:\vibeCode\mancraftbottrain\minecraft-bot`. The separate `minecraft-bot-easy` interface is not imported into this project.

`JP-House1-from-abfielder.litematic` contains 4,188 cells, 50 block types and 189 state variants. The checks cover its exact palette rather than testing only a small generic house.

## Fixed placement paths

- Filled cauldrons: place a cauldron, supply the correct bucket, and verify the resulting state. Partial water levels remain explicitly unsupported rather than being silently filled to the wrong level.
- Potted plants: place the pot and insert the exact source plant. The material list now includes both items.
- Double slabs: place and merge both halves; verify the same-cell update without waiting for an unrelated neighbor event.
- Logs and chains: restrict reference faces to the required axis, including temporary supports.
- Trapdoors: choose a side that produces the requested facing, preserve the requested half and verify open/closed state.
- Doors and banners/signs: supply hinge cursor offsets and the requested rotation before placement.
- Hanging lanterns/signs: use their permanent ceiling support and defer them until supports exist.
- Nether wart: require soul sand, keep source maturity as a separate setup requirement and verify natural growth without destroying the plant.
- Copper golem statues: cycle the pose through native interactions and verify acknowledgement.
- Resumed composite blocks: finish an interrupted pot/cauldron/slab in place inside the saved project; do not clear it as a generic obstruction.
- Default empty inventories, empty components and visually blank sign text: preserve the source metadata without treating each record as a manual setup blocker. Nonempty content, colored/glowing signs and custom components stay explicit requirements.
- House completion: verify mature crops and final geometry without applying iron-farm production checks to an ordinary house.

Existing chest inventories, sign text, foreign structures and emergency controls remain protected. Saved schematic geometry and coordinates are retained. Filled container contents and custom sign/banner configuration are not certified by block placement tests.

## Checks

```powershell
npm run audit:jp-house
npm run audit:jp-house -- --live
node --test tests/jp-house-placement.test.js
```

The live audit connects the configured original bot for a **read-only** site survey and disconnects afterward. It never spends AI requests or edits the world. Its report is [jp-house-audit.json](jp-house-audit.json).

The explicit bounded live construction check is:

```powershell
node scripts/test-jp-house-live.js --build --batches=4
```

It uses the normal protected schematic tools, existing original memory and a clear surveyed site. It does not clear terrain or call an AI model. It saves unfinished work and exact blockers to [jp-house-live-build.json](jp-house-live-build.json). **Do not start a second Xyaa while Xyaa is already connected.** Resume the recorded project from the original CLI instead of creating another new test house.

The initial bounded run verified 115 blocks at `(0,70,146)`; its historical report is [jp-house-first-live-build.json](jp-house-first-live-build.json). The saved project is `6da16939-60c1-425b-8a46-b1e87b620043`.

On **2026-12-19**, the live continuation verified **4,179/4,179 placement cells**, including all 16 stacked banners, the five final lanterns, and restoration of temporary access panels. See [jp-house-structure-verified.json](jp-house-structure-verified.json). Structural completion is separate from the crop-growth checklist: a later verification confirmed one of three nether-wart maturity requirements, leaving two pending. On **2026-12-21**, the attempted follow-up could not resolve the configured Aternos hostname (`EAI_AGAIN`), so no fresh growth or world-state verification was recorded. Historical verification does not certify a changed world.

The final decorative-placement fixes use actual fence-top geometry, banner selection outlines without adding collision, protected temporary floor access for the low-clearance lantern, and exact restoration of opened source cells. All original geometry, coordinates and saved memory are retained.

For an explicit bounded resume of that same project:

```powershell
node scripts/test-jp-house-live.js --build --resume=6da16939-60c1-425b-8a46-b1e87b620043 --batches=4
```

Placement contract tests model native clicks and interactions; they are not a complete live-server build. Final neighbor states, crop maturity, stored configuration, access and full source geometry still require live verification.

For a setup verification without new construction or AI requests:

```powershell
node scripts/test-jp-house-live.js --verify-only --resume=6da16939-60c1-425b-8a46-b1e87b620043
```

Stop any connected Xyaa session first. The verification result remains pending when the server cannot be reached or a required crop has not matured; these conditions never mark the checklist complete.

## Name and memory

The original `.env` already selects `Xyaa` and `data/memory.db`. Learned patterns, project progress and several learning tables use a server/port/username scope. A renamed bot does not automatically inherit that scope. Static skill files are shared within the same configured skill folder, while gameplay memory remains in the configured database and learnings files. The separate interface copy has its own data folder, so switching to it does not copy Xyaa's learning. Returning to this original folder as Xyaa uses the original saved data; nothing is erased by renaming.

Gameplay interaction details were cross-checked against the [door hinge rules](https://minecraft.wiki/w/Doors), [banner rotation states](https://minecraft.wiki/w/Banners) and [statue pose controls](https://minecraft.wiki/w/Oxidized_Copper_Golem_Statue). Runtime behavior is still checked through native acknowledgements.
