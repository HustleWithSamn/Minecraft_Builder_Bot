# Creative building checks

Run `npm run audit:build-modes` for the starter cabin, or `npm run audit:build-modes -- --all` for every local schematic. The local report is `logs/build-mode-audit.json`. Creative catalog/state findings and survival strict-state limitations are separate. This offline audit does not certify live placement, fluids, entities or a functional farm.

The observed starter-house task used `starter-cabin.schem` (164 blocks, origin Y=79, height 7). Its schematic component completed, then a generic addition proposed planks at Y=94 and attached a `facing` state to planks. These are planning/argument errors, rather than proof that planks cannot be placed in creative.

Creative edits now validate the entire batch's explicit facing/half states before clearing or saving a new edit. Invalid properties return `INVALID_BUILD_BLOCK_STATES` with the offending cells and catalog values. Slab `half: top/bottom` is verified against Minecraft's slab `type` property. Detached additions above a saved design return `BUILD_HEIGHT_UNVERIFIED` with its actual bounds; they must be surveyed and corrected rather than silently moved to invented coordinates. Explicit floating designs remain possible through the existing support rules. Saved edit resumes run the same checks.

Potted azalea and flowering azalea now use the real items `azalea` and `flowering_azalea` for both material accounting and native insertion. Every potted plant's configuration item is checked against the catalog in regression tests.

When geometry is verified but furnishings are missing, project verification now returns `geometryComplete` and the complete `missingFixtures` list, with required, observed and remaining quantities. Continuation provides an explicit furnishing action in the same project. Checklist summaries retain these details and actual creative inventory gains. Bed edits record both the foot and automatically placed head so the head overrides source air and is required at final verification. A request to exclude or preserve a fixture does not require adding one. These checks report missing work; they do not claim that the live furniture has been placed.

Remaining reported limitations include `piston_head` in the tree farm and super smelter (a derived block requiring piston/redstone setup), and the Himeji castle/trading hall schematics exceeding the configured loader volume. These are not counted as successful or fixed by skipping their cells.

Use `node --test tests/creative-edit-preflight.test.js` for focused regressions. Restart the running bot to load source changes; an offline audit does not alter its existing world or saved geometry.
