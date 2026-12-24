# Access brain: how the builder reaches the last cells

## Why the medieval house stalled

1. Stripped logs only accept a support that matches their axis. Temporary supports
   ran only when nothing else was ready, capped at 4 per batch, so they starved.
2. Closed wooden doors sealed the interior from flight planning.
3. After wandering off, the site was unloaded and resume scanned it before flying back.
4. Every candidate spot got its own route search, which ran out of time on sealed cells.

## What changed

| Part | File | What it does |
| --- | --- | --- |
| Reach map | `src/bot/reach-map.js` | One flood of free space answers "can I stand near this block?" for every cell |
| Planner | `src/planning/access-planner.js` | Reachable cells first, sealed ones last, temporary supports and hatches |
| Learner | `src/memory/access-learner.js` | Learns which standing spots work and remembers cells that keep failing |
| Doors | `src/bot/creative.js`, `src/team/worker-guard.js` | Opens and closes the project's own wooden doors |
| Travel | `src/planning/build-site-anchor.js` | Flies back in hops when the site is unloaded |

## Behaviour to know about

- Placement and final verification share `getSupportConstraint`/`checkFixtureSupport`. Ordinary containers and workstations need a legal click reference, not a permanent floor. Gravity blocks need a base; plants need their substrate; attached fixtures retain their required wall/ceiling support. Server state must still match the design before completion is recorded.

- The bot may break **its own plan's plain blocks** (1 or 2) as a temporary hatch. They are placed back last.
- Up to 48 temporary cobblestone supports per batch. Set `safety.maxTemporarySupports` in the config to change it.
- A support it cannot remove is listed in `access-brain.json` and retried at the next batch.
- Support coordinates are saved before placement, and resume cleans recorded leftovers before checking for project obstructions. Unrecorded cobblestone is never treated as disposable scaffolding.
- Helper bots may open and close non-iron doors while they hold a lease. They still cannot use chests or other blocks.
- `allowBlockBreaking: false` turns off hatches and supports.
- Temporary click supports are considered only for empty targets without an existing legal reference face. Already placed blocks and occupied cells are excluded; wrong block states use the state-repair path.
- Failed support paths stay suppressed across batches until their local block fingerprint changes. An empty batch does not reset this history.
- Team builders retain the full source geometry for doors and access planning while their placement lease remains restricted to their assigned cells.
- Flight retries, reach surveys and walking fallback share the caller's navigation deadline; retries do not start a fresh navigation budget.

## The learner

It lives in `access-brain.json` next to the SQLite database. It starts empty, gains trust
over its first 100 placements and learns only while the bot is placing blocks. It changes
the order in which spots are tried and never overrides a safety check. It does not retrain
the language model. Delete the file to reset it.

## Offline simulator

```powershell
node scripts/simulate-build.js data/your-world-snapshot.json 12
```

Take a snapshot with `scripts/snapshot-medieval-project.js`. The simulator has no walking
physics, server lag or placement rejection, so live results will be worse than simulated ones.

## Ideas to do next, most useful first

1. **Growth and decay acceptance:** decide whether grown wheat, young berry bushes and grass
   that turned to dirt count as finished. Today strict verification reports them as missing.
2. **Flower pots:** place the pot, then the plant, and check both steps.
3. **Live metrics:** log placements per minute and failures by reason for each batch, so each change can be compared.
4. **Shared learning:** let helper bots record into the same learner.
5. **Practice builds:** run the simulator over every file in `schematics/` to find block types that stall before a live run.
6. **Build order:** place interiors before closing walls and roofs, using the reach map to predict what a layer will seal.
7. **Failure to skill:** turn a repeated failure reason into a draft skill file for you to review.
