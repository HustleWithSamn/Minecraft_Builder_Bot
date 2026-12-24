# Staged setup and automatic repair

## Repair an existing farm

Restart the bot and enter:

```text
Continue setup for Iron_farm_3-4kh-from-abfielder.litematic at (-62,72,148) and repair all setup.
```

The explicit repair instruction enables `repair:true` and authorizes replacing
recorded mob losses only within this saved project. The worker revisits the
pod, waits for entity tracking, then checks again immediately before spawning.
Recorded entity positions may be mid-bob or mid-jump. Initial spawning and
replacement therefore resolve the click support up to four blocks below the
saved position, passing only through air/water/bubble columns. Lower supports
must match a structural block in the saved schematic; unloaded or foreign
supports are rejected. In this farm the egg is used on soul sand at Y=92,
spawning into the bubble column at Y=93, instead of treating the bubble block
below a saved Y=94.x zombie as an invalid floor. The water stays in place.
Occupied, ambiguous or inaccessible pods never receive a replacement. UUID
history and a before-action checkpoint are saved before each egg use.
The repair policy and setup handoff survive restart. A later ordinary
continuation preserves adopted hydraulic states and applied configuration;
replacement permission still requires a fresh explicit repair instruction.

Zombies are processed first. A temporary creative name tag is configured using
the protocol's creative-slot component encoding; the worker applies it through
native entity interaction and checks the live custom-name metadata. Native
name-tag semantics provide despawn persistence; this is not an NBT readback.
All names must be observed before their configuration is marked applied.
Failed name updates have bounded retries. Names do not prevent sunlight damage;
the schematic's roof and shelter must still be correct.

Water source, lava and bubble states remain strict. Existing water at a planned
flowing-water cell can be adopted as a hydraulic snapshot difference. Its exact
expected/observed states remain in `flowWarnings`; this does not certify stream
direction or collection performance. No buckets are poured into flowing cells.

Empty exported inventories, zero cooldown/cooking timers, and cosmetic sign
text are archived as optional configuration without clearing live inventories
or claiming the sign text was copied. Old-world UUIDs, brain/home memories,
gossip, transient health/timing, random attributes and the incidental zombie
shovel are not replayed. Adult villager/zombie names and persistence form the
supported farm profile. Nonempty inventories, special equipment, baby mobs,
unknown settings and effects remain explicit unsupported requirements.

When required setup is applied, the result is `setupComplete:true` and
`SCHEMATIC_FUNCTION_TEST_REQUIRED` rather than an unfinished manual-NBT list.
The task pauses ready for production testing. `functionalVerified:false`
remains until golem spawning and iron collection are independently verified.
Repair batches continue locally without model calls and preserve existing
structures, temporary openings, cancellation and emergency-stop controls.

## Ordinary setup without repair

Restart the bot after updating, then enter a fresh terminal instruction:

```text
Continue setup for Iron_farm_3-4kh-from-abfielder.litematic at (-62,72,148).
```

The request selects the existing project. Supported setup batches run locally
without an AI request per cell. The `setup_schematic` tool also accepts
`projectId`, `phase` (`all`, `fluids`, `entities`, `configuration`, `verify`) and `maxActions` (1–8).
Default: four item actions per batch. It currently requires creative mode.

## Books, brewing and crop maturity

`setup_schematic({projectId,phase:"configuration",maxActions:8})` handles only saved lectern occupancy, brewing bottle slots and crop maturity. It does not spawn mobs or place fluids. `all` includes these adapters; `verify` rechecks their observations without item actions. Configuration checks each target's source geometry, supports, world and protection. It does not certify unrelated whole-house geometry.

Requirements are derived idempotently into `setupManifest`, including old saves that lack growth entries. Original block coordinates, properties, raw states and source metadata are retained. Crops must remain the correct species on valid substrate and reach at least the saved maturity; exact observed ages remain recorded. Creative uses bounded bone-meal actions, except nether wart, which requires natural growth. A missing source crop can be replanted on its verified source soil; only authorized natural cover in that exact crop cell may be removed. Unacknowledged actions stop rapid retries. Earlier cells are re-read at batch end so harvesting/weather cannot leave a stale success.

Blank writable books are used only when the source requires `has_book=true` but provides no Book payload. Brewing slots use plain glass bottles only when occupancy is specified without saved item contents. These adaptations are recorded in `contentPolicy`; no missing source text or potion contents are invented. Existing unwanted items are preserved as conflicts. Nonempty/custom source book or brewing payloads remain unsupported until an exact item adapter exists.

Interactions use visible native click targets. Crops have selection targets despite empty collision shapes, with occlusion and reach checks. Brewing uses its native window and exact empty destination slots; no fuel or ingredients are added. Missing window acknowledgements and cancellation are bounded. Verified entries are rechecked after restart, not trusted merely because their status was saved.

Interior configuration can open a bounded hatch through exact, permitted plain source cells. Those cells are saved before breaking and restored using the complete source access geometry. A failed virtual-door route is re-surveyed against actual closed-door collisions before selecting a hatch. Furniture, source book contents, foreign builds and permanent fixture supports remain protected.

For a saved staged project whose structural blocks still match the live world,
ordinary continuation also routes directly to setup. A structural recheck
returns the setup handoff without running site excavation checks against the
farm's existing water/lava. Damaged/unloaded geometry still takes the normal
construction validation path. This does not certify the farm as functional.

Water and lava are placed using bucket interactions only at saved source cells.
Bubble-column positions receive water and must become the expected bubble state.
Flowing cells are observed, not individually placed. The worker waits for flow
settling and reports unmatched positions; it never certifies a fluid from the
bucket action alone. In this iron farm the source data has 140 water sources,
one lava source and four bubble positions. Exact live results remain server
dependent.

Bucket actions wait for server movement/rotation before use and allow four
seconds for a source update (six for bubble conversion). An unconfirmed cell
gets at most three re-aimed interactions, with a fresh state check before each
one. Confirmed sources are skipped. A persistent failure reports the expected
and observed state and preserves all saved progress.

Open basins use an overhead flight approach when the first reach attempt fails;
air, water and bubble columns are never treated as roofs. Travel time scales
with distance. If a working batch reaches its time budget, it checkpoints and
continues locally rather than failing access or starting the build again.

Setup also checks the bot's current body clearance before starting. Reconnecting
inside a campfire/bed/slab can require a small supported upward step or a saved
temporary stone/glass opening; the shared enclosure recovery handles this and
records openings before breaking. Creative flight allows lava fluid, which has
no solid collision, so a fire-immune creative bot can leave the kill chamber.
Survival lava avoidance and solid-block collision checks remain enforced.
An inaccessible entity pod is deferred with its coordinates and navigation
error while other pods continue; it is not silently marked complete.

Before entity placement, sources, lava and bubble columns must match exactly,
and every planned flowing-water cell must actually contain water. An exact
flow-level mismatch remains pending with its current observation; it does not
prevent the independent mob-placement stage. This does not certify stream
direction, collection performance or farm function. Missing water triggers at
most two persisted local visits to allow nearby fluid ticks to settle, then
pauses with the actual missing/wrong cell. Buckets are never poured into each
flow cell to silence verification errors.

When these placement prerequisites pass, villager and zombie eggs are used at saved positions.
A spawn must produce one newly observed UUID near the target; unrelated nearby
mobs are not adopted. Eggs use native item-on-block interaction without waiting
for a block update. The entity listener is installed before item use, and a
UUID observed near the spawn point is retained when the villager walks around
its pod. Confirmed/reconciled mobs must remain within four blocks of the saved
position. The pre-action entity identities are written to SQLite
before using an egg. An uncertain spawn stops for inspection rather than using
another egg. On resume, one new UUID in that pod can reconcile a saved uncertain
attempt; multiple candidates or a UUID already assigned elsewhere are rejected.
A recorded entity that disappears is not automatically replaced. Unfinished
placements run first. The bot then visits the saved pod and waits for entity
packets, in batches of at most two inspections. Moved mobs, unsuccessful visits
and inaccessible pods remain pending with their UUIDs and observations; they
do not abort unrelated setup. Visits are bounded per task, and the final
handoff lists recorded mobs requiring review. Absence from the entity list does
not prove that the mob died. When roof access is necessary, only matching saved stone/glass cells
above the target are opened. Those openings are persisted before breaking and
restored with the existing blueprint engine, including on later setup resume.

Spawn eggs do not apply arbitrary saved NBT. Custom names, persistence flags,
attributes, villager brain data and other entity configuration remain separate
pending entries, as do existing block-entity inventories/text. In particular,
check the zombies' naming/persistence before leaving the farm unattended.
Positioned mobs and matching fluid states do not prove iron-golem production.
The bot continues to report `functionalVerified:false` and pauses for the
remaining configuration/functional verification instead of rebuilding.

Setup respects world/server/player scope, existing structure verification,
foreign protection, cancellation and the global emergency stop. It does not
send server commands, require operator access, load another executor, or run
source NBT as code.
